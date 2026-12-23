//! Stockage de fichiers compatible S3 (AWS, OVH, Scaleway, MinIO…).
//! Adresse enregistrée sans clé secrète : s3://CLÉ_D_ACCÈS@hôte:port/compartiment?region=…&scheme=https
use anyhow::{bail, ensure, Context, Result};
use base64::Engine as _;
use rusty_s3::{actions::ListObjectsV2, Bucket, Credentials, S3Action, UrlStyle};
use serde_json::{json, Map, Value};
use std::time::Duration;

const MAX_BYTES: usize = 5 * 1024 * 1024;
const SIGN: Duration = Duration::from_secs(120);

pub fn address(endpoint: &str, bucket: &str, region: &str, key_id: &str) -> Result<String> {
    let e = reqwest::Url::parse(endpoint.trim()).context("Adresse du stockage invalide (ex. https://s3.gra.io.cloud.ovh.net)")?;
    ensure!(matches!(e.scheme(), "https" | "http"), "Adresse en https attendue");
    let host = e.host_str().context("Adresse du stockage invalide")?;
    let bucket = bucket.trim();
    ensure!(!bucket.is_empty() && !bucket.contains(['/', '?', '#', ' ']), "Nom du compartiment invalide");
    ensure!(!key_id.trim().is_empty(), "Clé d'accès requise");
    let mut url = reqwest::Url::parse(&format!("s3://{host}")).context("Adresse du stockage invalide")?;
    if let Some(p) = e.port() {
        url.set_port(Some(p)).ok();
    }
    url.set_username(key_id.trim()).map_err(|_| anyhow::anyhow!("Clé d'accès invalide"))?;
    url.set_path(bucket);
    url.query_pairs_mut()
        .append_pair("region", if region.trim().is_empty() { "us-east-1" } else { region.trim() })
        .append_pair("scheme", e.scheme());
    Ok(url.to_string())
}

struct Target {
    bucket: Bucket,
    credentials: Credentials,
}

fn target(url: &str, secret: &str) -> Result<Target> {
    let u = reqwest::Url::parse(url).context("Adresse du stockage invalide")?;
    let host = u.host_str().context("Hôte manquant")?;
    let query: std::collections::HashMap<_, _> = u.query_pairs().into_owned().collect();
    let scheme = query.get("scheme").map(String::as_str).unwrap_or("https");
    let endpoint = match u.port() {
        Some(p) => format!("{scheme}://{host}:{p}"),
        None => format!("{scheme}://{host}"),
    };
    // Mêmes règles que les autres services : https, pas de réseau interne sauf autorisation.
    super::discovery::check_url(&endpoint)?;
    let bucket = Bucket::new(
        endpoint.parse()?,
        UrlStyle::Path,
        super::database::percent_decode(u.path().trim_start_matches('/')),
        query.get("region").cloned().unwrap_or_else(|| "us-east-1".into()),
    )?;
    Ok(Target { bucket, credentials: Credentials::new(super::database::percent_decode(u.username()), secret.to_string()) })
}

fn client() -> Result<reqwest::Client> {
    Ok(reqwest::Client::builder().redirect(reqwest::redirect::Policy::none()).timeout(Duration::from_secs(25)).build()?)
}

async fn list(t: &Target, prefix: &str, max: usize) -> Result<Value> {
    let mut action = ListObjectsV2::new(&t.bucket, Some(&t.credentials));
    if !prefix.is_empty() {
        action.with_prefix(prefix.to_string());
    }
    action.with_max_keys(max);
    let res = client()?.get(action.sign(SIGN)).send().await?;
    let status = res.status();
    let body = res.text().await?;
    ensure!(status.is_success(), "Le stockage a répondu {status} : {}", body.chars().take(300).collect::<String>());
    let parsed = ListObjectsV2::parse_response(&body).map_err(|e| anyhow::anyhow!("réponse illisible : {e}"))?;
    Ok(Value::Array(
        parsed
            .contents
            .into_iter()
            .map(|o| json!({ "chemin": o.key, "taille": o.size, "modifié": o.last_modified }))
            .collect(),
    ))
}

pub async fn discover(url: &str, secret: &str) -> Result<Vec<Value>> {
    let t = target(url, secret)?;
    list(&t, "", 1).await.map_err(|e| anyhow::anyhow!("accès au stockage impossible : {e}"))?;
    let name = t.bucket.name().to_string();
    Ok(vec![
        json!({"id": "files:list", "kind": "action", "name": format!("Lister les fichiers de {name}"), "access": "read",
               "description": "Fichiers dont le chemin commence par « prefixe » (1 000 au plus).", "fields": ["prefixe"]}),
        json!({"id": "files:get", "kind": "action", "name": format!("Lire un fichier de {name}"), "access": "read",
               "description": "Contenu du fichier (texte, ou base64 si binaire), 5 Mo au plus.", "fields": ["chemin"]}),
        json!({"id": "files:put", "kind": "action", "name": format!("Déposer un fichier dans {name}"), "access": "write",
               "description": "Crée ou remplace le fichier. « contenu » en texte, ou « contenu_base64 ».", "fields": ["chemin", "contenu", "contenu_base64", "type"]}),
        json!({"id": "files:delete", "kind": "action", "name": format!("Supprimer un fichier de {name}"), "access": "write",
               "description": "Supprime le fichier.", "fields": ["chemin"]}),
    ])
}

fn path(args: &Map<String, Value>) -> Result<String> {
    let p = args.get("chemin").and_then(Value::as_str).unwrap_or_default().trim().trim_start_matches('/');
    ensure!(!p.is_empty() && p.len() <= 1024, "Champ « chemin » requis");
    Ok(p.to_string())
}

pub async fn call(url: &str, secret: &str, id: &str, args: Map<String, Value>) -> Result<Value> {
    let t = target(url, secret)?;
    match id {
        "files:list" => list(&t, args.get("prefixe").and_then(Value::as_str).unwrap_or_default(), 1000).await,
        "files:get" => {
            let p = path(&args)?;
            let res = client()?.get(t.bucket.get_object(Some(&t.credentials), &p).sign(SIGN)).send().await?;
            let status = res.status();
            ensure!(status.is_success(), "Fichier « {p} » : le stockage a répondu {status}");
            let kind = res.headers().get("content-type").and_then(|v| v.to_str().ok()).unwrap_or("").to_string();
            ensure!(res.content_length().unwrap_or(0) as usize <= MAX_BYTES, "Fichier de plus de 5 Mo");
            let bytes = res.bytes().await?;
            ensure!(bytes.len() <= MAX_BYTES, "Fichier de plus de 5 Mo");
            Ok(match String::from_utf8(bytes.to_vec()) {
                Ok(text) => json!({ "chemin": p, "type": kind, "contenu": text }),
                Err(_) => json!({ "chemin": p, "type": kind, "contenu_base64": base64::engine::general_purpose::STANDARD.encode(&bytes) }),
            })
        }
        "files:put" => {
            let p = path(&args)?;
            let bytes = match (args.get("contenu_base64").and_then(Value::as_str), args.get("contenu")) {
                (Some(b), _) => base64::engine::general_purpose::STANDARD.decode(b.trim()).context("contenu_base64 invalide")?,
                (None, Some(Value::String(s))) => s.clone().into_bytes(),
                (None, Some(v)) if !v.is_null() => serde_json::to_vec_pretty(v)?,
                _ => bail!("Champ « contenu » requis"),
            };
            ensure!(bytes.len() <= MAX_BYTES, "Fichier de plus de 5 Mo");
            let kind = args.get("type").and_then(Value::as_str).unwrap_or(if args.get("contenu").is_some_and(|v| !v.is_string()) { "application/json" } else { "text/plain; charset=utf-8" });
            let size = bytes.len();
            let res = client()?
                .put(t.bucket.put_object(Some(&t.credentials), &p).sign(SIGN))
                .header("content-type", kind)
                .body(bytes)
                .send()
                .await?;
            ensure!(res.status().is_success(), "Dépôt de « {p} » : le stockage a répondu {}", res.status());
            Ok(json!({ "chemin": p, "taille": size }))
        }
        "files:delete" => {
            let p = path(&args)?;
            let res = client()?.delete(t.bucket.delete_object(Some(&t.credentials), &p).sign(SIGN)).send().await?;
            ensure!(res.status().is_success(), "Suppression de « {p} » : le stockage a répondu {}", res.status());
            Ok(json!({ "chemin": p, "supprimé": true }))
        }
        _ => bail!("Opération de stockage inconnue"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn address_round_trip() {
        let a = address("https://s3.gra.io.cloud.ovh.net", "factures", "gra", "AKIA123").unwrap();
        assert_eq!(a, "s3://AKIA123@s3.gra.io.cloud.ovh.net/factures?region=gra&scheme=https");
        let t = target(&a, "secret").unwrap();
        assert_eq!(t.bucket.name(), "factures");
        assert!(address("https://s3.exemple.fr", "a/b", "", "k").is_err());
    }
}
