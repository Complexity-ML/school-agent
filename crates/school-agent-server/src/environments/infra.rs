//! Infra cloud décrite en code OpenTofu : OVHcloud, AWS ou Scaleway.
//! Adresse enregistrée : tofu://fournisseur?region=…  Secret chiffré : {"cles":{…},"code":"…"}.
//! « Prévoir » calcule les changements sans rien toucher ; « Appliquer » exécute un plan
//! prévu, une seule fois, après validation humaine. L'état est gardé dans Postgres.
use anyhow::{bail, ensure, Context, Result};
use base64::Engine as _;
use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use sqlx::PgPool;
use std::{collections::BTreeMap, path::PathBuf, sync::LazyLock, time::Duration};
use uuid::Uuid;

/// (identifiant, source OpenTofu, préfixe des ressources, clés attendues)
const PROVIDERS: [(&str, &str, &str, &[&str]); 3] = [
    ("ovh", "ovh/ovh", "ovh_", &["application_key", "application_secret", "consumer_key"]),
    ("aws", "hashicorp/aws", "aws_", &["access_key", "secret_key"]),
    ("scaleway", "scaleway/scaleway", "scaleway_", &["access_key", "secret_key", "project_id"]),
];
const MAX_CODE: usize = 65_536;
/// Durée maximale d'une commande OpenTofu (création d'instances comprise).
pub const RUN_LIMIT: Duration = Duration::from_secs(20 * 60);

#[derive(Serialize, Deserialize, Default)]
pub struct Secret {
    #[serde(default)]
    pub cles: BTreeMap<String, String>,
    #[serde(default)]
    pub code: String,
}

fn provider(id: &str) -> Result<&'static (&'static str, &'static str, &'static str, &'static [&'static str])> {
    PROVIDERS.iter().find(|p| p.0 == id).context("Fournisseur inconnu (ovh, aws ou scaleway)")
}

pub fn address(provider_id: &str, region: &str) -> Result<String> {
    provider(provider_id)?;
    let region = region.trim();
    ensure!(region.len() <= 40 && region.chars().all(|c| c.is_ascii_alphanumeric() || c == '-'), "Région invalide");
    let mut url = reqwest::Url::parse(&format!("tofu://{provider_id}")).expect("adresse fixe");
    if !region.is_empty() {
        url.query_pairs_mut().append_pair("region", region);
    }
    Ok(url.to_string())
}

/// Le secret à chiffrer : clés du fournisseur (seules celles attendues) et code de l'infra.
pub fn secret(provider_id: &str, keys: &BTreeMap<String, String>, code: &str) -> Result<String> {
    let p = provider(provider_id)?;
    let mut cles = BTreeMap::new();
    for k in p.3 {
        let v = keys.get(*k).map(|s| s.trim()).unwrap_or_default();
        ensure!(!v.is_empty(), "Clé manquante : {k}");
        cles.insert(k.to_string(), v.to_string());
    }
    check_code(provider_id, code)?;
    Ok(serde_json::to_string(&Secret { cles, code: code.to_string() })?)
}

struct Target {
    id: Uuid,
    provider: &'static str,
    region: String,
    secret: Secret,
}

fn target(source_id: &str, url: &str, token: &str) -> Result<Target> {
    let u = reqwest::Url::parse(url).context("Adresse invalide")?;
    ensure!(u.scheme() == "tofu", "Adresse invalide");
    let p = provider(u.host_str().unwrap_or_default())?;
    let region = u.query_pairs().find(|(k, _)| k == "region").map(|(_, v)| v.into_owned()).unwrap_or_default();
    let secret: Secret = serde_json::from_str(token).context("Clés illisibles")?;
    Ok(Target { id: Uuid::parse_str(source_id).unwrap_or_default(), provider: p.0, region, secret })
}

static BLOCK: LazyLock<Regex> = LazyLock::new(|| Regex::new(r#"(?m)^\s*(resource|data|ephemeral)\s+"([^"]*)""#).unwrap());
static VARIABLE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r#"(?m)^\s*variable\s+"([A-Za-z_][A-Za-z0-9_-]*)""#).unwrap());
static FORBIDDEN_BLOCK: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r#"(?m)^\s*(terraform|provider|module|provisioner|connection|backend)\s*["{]|\bprovisioner\b|provider::"#).unwrap());
static FORBIDDEN_FN: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"\b(file|filebase64|fileexists|fileset|filemd5|filesha1|filesha256|filesha512|filebase64sha256|filebase64sha512|templatefile|templatestring|abspath|pathexpand)\s*\(").unwrap()
});

/// Vérifie le code avant de le confier à OpenTofu : seules les ressources du fournisseur choisi
/// (et terraform_data), aucun accès aux fichiers du serveur, aucune commande, aucun module.
/// Renvoie les variables déclarées, qui deviennent les champs de la carte « Prévoir ».
pub fn check_code(provider_id: &str, code: &str) -> Result<Vec<String>> {
    let p = provider(provider_id)?;
    ensure!(code.len() <= MAX_CODE, "Code trop long (64 Ko maximum)");
    if let Some(m) = FORBIDDEN_BLOCK.find(code) {
        bail!("« {} » est réservé à School Agent ou interdit (fournisseur, état et commandes sont gérés par School Agent)", m.as_str().trim());
    }
    if let Some(m) = FORBIDDEN_FN.find(code) {
        bail!("Fonction interdite : {} (pas d'accès aux fichiers du serveur)", m.as_str().trim_end_matches('(').trim());
    }
    for c in BLOCK.captures_iter(code) {
        let ty = &c[2];
        ensure!(
            ty.starts_with(p.2) || (&c[1] == "resource" && ty == "terraform_data"),
            "Type « {ty} » refusé : seules les ressources {}* sont permises pour ce service",
            p.2
        );
    }
    let mut vars: Vec<String> = VARIABLE.captures_iter(code).map(|c| c[1].to_string()).collect();
    vars.dedup();
    ensure!(!vars.iter().any(|v| v == "plan"), "Le nom de variable « plan » est réservé");
    Ok(vars)
}

fn bin() -> String {
    std::env::var("SCHOOL_AGENT_TOFU_BIN").unwrap_or_else(|_| "tofu".into())
}

/// Chaîne de connexion Postgres pour l'état OpenTofu (même base que School Agent, schéma par service).
fn state_db() -> Result<String> {
    let url = std::env::var("DATABASE_URL").context("DATABASE_URL absent")?;
    Ok(if url.contains("sslmode=") {
        url
    } else if url.contains('?') {
        format!("{url}&sslmode=disable")
    } else {
        format!("{url}?sslmode=disable")
    })
}

struct Work {
    dir: PathBuf,
}
impl Drop for Work {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

impl Target {
    fn env(&self) -> Vec<(String, String)> {
        let k = |name: &str| self.secret.cles.get(name).cloned().unwrap_or_default();
        let r = &self.region;
        let mut env: Vec<(&str, String)> = match self.provider {
            "ovh" => vec![
                ("OVH_ENDPOINT", if r.is_empty() { "ovh-eu".into() } else { r.clone() }),
                ("OVH_APPLICATION_KEY", k("application_key")),
                ("OVH_APPLICATION_SECRET", k("application_secret")),
                ("OVH_CONSUMER_KEY", k("consumer_key")),
            ],
            "aws" => vec![
                ("AWS_REGION", if r.is_empty() { "eu-west-3".into() } else { r.clone() }),
                ("AWS_ACCESS_KEY_ID", k("access_key")),
                ("AWS_SECRET_ACCESS_KEY", k("secret_key")),
            ],
            _ => {
                let region = if r.is_empty() { "fr-par".to_string() } else { r.clone() };
                vec![
                    ("SCW_DEFAULT_ZONE", format!("{region}-1")),
                    ("SCW_DEFAULT_REGION", region),
                    ("SCW_ACCESS_KEY", k("access_key")),
                    ("SCW_SECRET_KEY", k("secret_key")),
                    ("SCW_DEFAULT_PROJECT_ID", k("project_id")),
                ]
            }
        };
        let cache = std::env::var("SCHOOL_AGENT_TOFU_CACHE")
            .unwrap_or_else(|_| std::env::temp_dir().join("school-agent-tofu-plugins").to_string_lossy().into_owned());
        let _ = std::fs::create_dir_all(&cache);
        env.extend([
            ("TF_PLUGIN_CACHE_DIR", cache),
            ("TF_IN_AUTOMATION", "1".into()),
            ("TF_INPUT", "0".into()),
            ("CHECKPOINT_DISABLE", "1".into()),
            ("PATH", std::env::var("PATH").unwrap_or_default()),
        ]);
        for proxy in ["HTTPS_PROXY", "https_proxy", "SSL_CERT_FILE", "NO_PROXY", "no_proxy"] {
            if let Ok(v) = std::env::var(proxy) {
                env.push((proxy, v));
            }
        }
        env.into_iter().map(|(a, b)| (a.to_string(), b)).collect()
    }

    /// Dossier de travail : code de l'infra + réglages écrits par School Agent (état dans Postgres).
    fn workdir(&self, code: &str) -> Result<Work> {
        let p = provider(self.provider)?;
        let dir = std::env::temp_dir().join(format!("school-agent-infra-{}", Uuid::new_v4()));
        std::fs::create_dir_all(&dir)?;
        let work = Work { dir };
        let needs = BLOCK.captures_iter(code).any(|c| c[2].starts_with(p.2));
        let required = if needs { format!("  required_providers {{\n    {} = {{ source = \"{}\" }}\n  }}\n", self.provider, p.1) } else { String::new() };
        let schema = format!("tofu_{}", self.id.simple());
        std::fs::write(work.dir.join("school-agent.tf"), format!("terraform {{\n  backend \"pg\" {{\n    schema_name = \"{schema}\"\n  }}\n{required}}}\n"))?;
        std::fs::write(work.dir.join("main.tf"), code)?;
        Ok(work)
    }

    async fn run(&self, work: &Work, args: &[&str]) -> Result<String> {
        let mut cmd = tokio::process::Command::new(bin());
        cmd.args(args)
            .current_dir(&work.dir)
            .env_clear()
            .envs(self.env())
            .env("HOME", &work.dir)
            .env("PG_CONN_STR", state_db()?)
            .kill_on_drop(true);
        let out = tokio::time::timeout(RUN_LIMIT, cmd.output())
            .await
            .context("OpenTofu n'a pas fini à temps (20 min)")?
            .context("OpenTofu absent du serveur")?;
        let text = |b: &[u8]| String::from_utf8_lossy(b).into_owned();
        if !out.status.success() {
            let err = text(&out.stderr);
            let err = if err.trim().is_empty() { text(&out.stdout) } else { err };
            bail!("{}", tail(&clean(&err), 2000));
        }
        Ok(text(&out.stdout))
    }

    async fn init(&self, work: &Work, readonly: bool) -> Result<()> {
        let mut args = vec!["init", "-input=false", "-no-color"];
        if readonly {
            args.push("-lockfile=readonly");
        }
        self.run(work, &args).await.map(|_| ())
    }
}

fn clean(text: &str) -> String {
    text.lines()
        .map(|l| l.trim_start_matches(['│', '╷', '╵', ' ']).trim_end())
        .filter(|l| !l.is_empty())
        .collect::<Vec<_>>()
        .join("\n")
}
fn tail(text: &str, max: usize) -> String {
    if text.len() <= max {
        return text.to_string();
    }
    let mut start = text.len() - max;
    while !text.is_char_boundary(start) {
        start += 1;
    }
    format!("…{}", &text[start..])
}

pub async fn discover(source_id: &str, url: &str, token: &str) -> Result<Vec<Value>> {
    let t = target(source_id, url, token)?;
    let vars = check_code(t.provider, &t.secret.code)?;
    let version = tokio::process::Command::new(bin()).arg("version").output().await.context("OpenTofu absent du serveur")?;
    ensure!(version.status.success(), "OpenTofu ne démarre pas");
    // Vérifie le code (syntaxe, types) avec le fournisseur, sans toucher au cloud ni à l'état.
    let work = t.workdir(&t.secret.code)?;
    t.run(&work, &["init", "-backend=false", "-input=false", "-no-color"]).await.context("préparation du code impossible")?;
    t.run(&work, &["validate", "-no-color"]).await.context("code invalide")?;
    Ok(vec![
        json!({"id":"infra:plan","kind":"action","access":"read","name":"Prévoir les changements d’infra",
            "description":"Calcule ce qui serait créé, modifié ou supprimé, sans rien toucher.","fields":vars}),
        json!({"id":"infra:apply","kind":"action","access":"write","name":"Appliquer les changements prévus",
            "description":"Exécute un plan prévu, une seule fois, dans les 24 h.","fields":["plan"]}),
        json!({"id":"infra:destroy","kind":"action","access":"read","name":"Prévoir la suppression de toute l’infra",
            "description":"Calcule la suppression de tout ce que ce service a créé. À appliquer ensuite.","fields":vars}),
        json!({"id":"infra:state","kind":"action","access":"read","name":"Voir l’infra en place",
            "description":"Liste les ressources créées par ce service et leurs sorties.","fields":[]}),
    ])
}

fn outputs(raw: &str) -> Value {
    let all: Map<String, Value> = serde_json::from_str(raw).unwrap_or_default();
    all.into_iter()
        .map(|(k, v)| {
            let shown = if v["sensitive"].as_bool() == Some(true) { json!("(masqué)") } else { v["value"].clone() };
            (k, shown)
        })
        .collect::<Map<_, _>>()
        .into()
}

#[derive(Serialize, Deserialize)]
struct Saved {
    files: BTreeMap<String, String>,
}
const SAVED_FILES: [&str; 4] = ["main.tf", "school-agent.tf", ".terraform.lock.hcl", "plan.bin"];

async fn plan(db: &PgPool, t: &Target, args: Map<String, Value>, destroy: bool) -> Result<Value> {
    let vars = check_code(t.provider, &t.secret.code)?;
    let work = t.workdir(&t.secret.code)?;
    let values: Map<String, Value> = args.into_iter().filter(|(k, _)| vars.contains(k)).collect();
    std::fs::write(work.dir.join("school-agent.auto.tfvars.json"), serde_json::to_vec(&values)?)?;
    t.init(&work, false).await?;
    let mut cmd = vec!["plan", "-input=false", "-no-color", "-lock-timeout=60s", "-out=plan.bin"];
    if destroy {
        cmd.push("-destroy");
    }
    t.run(&work, &cmd).await?;
    let shown: Value = serde_json::from_str(&t.run(&work, &["show", "-json", "plan.bin"]).await?)?;
    let text = t.run(&work, &["show", "-no-color", "plan.bin"]).await?;
    let mut counts = BTreeMap::from([("créer", 0), ("modifier", 0), ("remplacer", 0), ("supprimer", 0)]);
    let mut changes = vec![];
    for rc in shown["resource_changes"].as_array().into_iter().flatten() {
        let acts: Vec<&str> = rc["change"]["actions"].as_array().into_iter().flatten().filter_map(Value::as_str).collect();
        let action = match acts.as_slice() {
            ["create"] => "créer",
            ["update"] => "modifier",
            ["delete"] => "supprimer",
            [_, _] => "remplacer",
            _ => continue,
        };
        *counts.get_mut(action).unwrap() += 1;
        changes.push(json!({"action":action,"ressource":rc["address"]}));
    }
    let mut files = BTreeMap::new();
    for f in SAVED_FILES {
        if let Ok(bytes) = std::fs::read(work.dir.join(f)) {
            files.insert(f.to_string(), base64::engine::general_purpose::STANDARD.encode(bytes));
        }
    }
    ensure!(files.contains_key("plan.bin"), "Plan introuvable");
    let sealed = crate::secrets::seal(&serde_json::to_string(&Saved { files })?)?;
    let id = Uuid::new_v4();
    let summary = json!({
        "plan": id,
        "aucun_changement": changes.is_empty(),
        "a_creer": counts["créer"], "a_modifier": counts["modifier"],
        "a_remplacer": counts["remplacer"], "a_supprimer": counts["supprimer"],
        "changements": changes,
        "detail": tail(&text, 20_000),
        "valable": "24 h, une seule fois",
    });
    sqlx::query("DELETE FROM infra_plans WHERE created_at < now() - interval '7 days'").execute(db).await?;
    sqlx::query("INSERT INTO infra_plans(id,environment_id,sealed,summary) VALUES ($1,$2,$3,$4)")
        .bind(id)
        .bind(t.id)
        .bind(sealed)
        .bind(sqlx::types::Json(&summary))
        .execute(db)
        .await?;
    Ok(summary)
}

async fn apply(db: &PgPool, t: &Target, args: Map<String, Value>) -> Result<Value> {
    let id = args
        .get("plan")
        .and_then(Value::as_str)
        .and_then(|s| Uuid::parse_str(s).ok())
        .context("Plan attendu : branchez la sortie de « Prévoir les changements d’infra »")?;
    // Réservé avant d'appliquer : un plan ne s'exécute qu'une fois, même en cas de reprise.
    let sealed: Vec<u8> = sqlx::query_scalar(
        "UPDATE infra_plans SET applied_at=now() WHERE id=$1 AND environment_id=$2 AND applied_at IS NULL AND created_at > now() - interval '24 hours' RETURNING sealed",
    )
    .bind(id)
    .bind(t.id)
    .fetch_optional(db)
    .await?
    .context("Plan inconnu, déjà appliqué ou de plus de 24 h : prévoyez à nouveau")?;
    let saved: Saved = serde_json::from_str(&crate::secrets::open(&sealed)?)?;
    let work = t.workdir("")?;
    for (name, data) in &saved.files {
        ensure!(SAVED_FILES.contains(&name.as_str()), "Plan invalide");
        std::fs::write(work.dir.join(name), base64::engine::general_purpose::STANDARD.decode(data)?)?;
    }
    t.init(&work, saved.files.contains_key(".terraform.lock.hcl")).await?;
    let log = t.run(&work, &["apply", "-input=false", "-no-color", "-lock-timeout=60s", "plan.bin"]).await?;
    let out = t.run(&work, &["output", "-json"]).await.unwrap_or_default();
    let last = log.lines().rev().find(|l| l.contains("Apply complete") || l.contains("Destroy complete")).unwrap_or("Appliqué");
    Ok(json!({"applique": true, "plan": id, "resultat": last, "sorties": outputs(&out)}))
}

async fn state(t: &Target) -> Result<Value> {
    let work = t.workdir(&t.secret.code)?;
    t.init(&work, false).await?;
    let raw = t.run(&work, &["show", "-json"]).await?;
    let shown: Value = serde_json::from_str(raw.trim()).unwrap_or(Value::Null);
    let mut resources = vec![];
    let mut stack = vec![&shown["values"]["root_module"]];
    while let Some(m) = stack.pop() {
        for r in m["resources"].as_array().into_iter().flatten() {
            resources.push(json!({"ressource": r["address"], "type": r["type"]}));
        }
        stack.extend(m["child_modules"].as_array().into_iter().flatten());
    }
    let out = t.run(&work, &["output", "-json"]).await.unwrap_or_default();
    Ok(json!({"ressources": resources, "total": resources.len(), "sorties": outputs(&out)}))
}

pub async fn call(db: &PgPool, source_id: &str, url: &str, token: &str, op: &str, args: Map<String, Value>) -> Result<Value> {
    let t = target(source_id, url, token)?;
    match op {
        "infra:plan" => plan(db, &t, args, false).await,
        "infra:destroy" => plan(db, &t, args, true).await,
        "infra:apply" => apply(db, &t, args).await,
        "infra:state" => state(&t).await,
        _ => bail!("Opération inconnue"),
    }
}


#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn code_is_fenced() {
        let ok = "variable \"taille\" {}\nresource \"ovh_cloud_project_instance\" \"a\" {}\nresource \"terraform_data\" \"t\" {}\ndata \"ovh_me\" \"me\" {}";
        assert_eq!(check_code("ovh", ok).unwrap(), vec!["taille"]);
        for bad in [
            "resource \"aws_instance\" \"a\" {}",
            "resource \"local_file\" \"a\" {}",
            "data \"external\" \"x\" {}",
            "resource \"terraform_data\" \"a\" {\n  provisioner \"local-exec\" { command = \"id\" }\n}",
            "module \"m\" {\n  source = \"x\"\n}",
            "terraform {\n}",
            "provider \"ovh\" {\n}",
            "output \"o\" { value = file(\"/etc/passwd\") }",
            "output \"o\" { value = templatefile(\"/x\", {}) }",
            "data \"terraform_remote_state\" \"s\" {}",
        ] {
            assert!(check_code("ovh", bad).is_err(), "{bad}");
        }
        assert!(check_code("gcp", "").is_err());
    }
    #[test]
    fn secret_keeps_expected_keys() {
        let keys = BTreeMap::from([("access_key".into(), " a ".into()), ("secret_key".into(), "b".into()), ("x".into(), "y".into())]);
        let s: Secret = serde_json::from_str(&secret("aws", &keys, "").unwrap()).unwrap();
        assert_eq!(s.cles.len(), 2);
        assert_eq!(s.cles["access_key"], "a");
        assert!(secret("scaleway", &keys, "").is_err());
        assert_eq!(address("ovh", "ovh-eu").unwrap(), "tofu://ovh?region=ovh-eu");
        assert!(address("ovh", "a/b").is_err());
    }
}
