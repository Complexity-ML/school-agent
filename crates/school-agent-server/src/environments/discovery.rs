//! Les connecteurs ne décrivent que ce que la source publie. Pas d'appel des outils.
use anyhow::{ensure, Context, Result};
use rmcp::{
    model::ClientConfig,
    transport::{
        streamable_http_client::StreamableHttpClientTransportConfig, StreamableHttpClientTransport,
    },
    ServiceExt,
};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::BTreeSet;

#[derive(Deserialize)]
pub struct Source {
    pub id: String,
    pub name: String,
    pub kind: String,
    #[serde(default)]
    pub url: String,
    #[serde(default)]
    pub token: String,
    /// Adresse de base des opérations OpenAPI (servers[0].url), sinon l'origine du document.
    #[serde(default)]
    pub base: String,
    /// Façon d'envoyer la clé. Vide : jeton « Authorization: Bearer » s'il y a une clé.
    #[serde(default)]
    pub auth: Auth,
}

/// Comment le service attend sa clé.
#[derive(Deserialize, serde::Serialize, Clone, Default, Debug, PartialEq)]
pub struct Auth {
    /// « bearer », « header » (en-tête nommé), « query » (paramètre d'adresse nommé) ou « basic ».
    #[serde(default)]
    pub mode: String,
    /// Nom de l'en-tête ou du paramètre.
    #[serde(default)]
    pub name: String,
}

impl Auth {
    pub fn check(&self) -> Result<()> {
        match self.mode.as_str() {
            "" | "bearer" | "basic" => Ok(()),
            "header" => {
                ensure!(
                    reqwest::header::HeaderName::from_bytes(self.name.as_bytes()).is_ok()
                        && !matches!(self.name.to_ascii_lowercase().as_str(), "host" | "content-length" | "content-type" | "cookie"),
                    "Nom d'en-tête invalide"
                );
                Ok(())
            }
            "query" => {
                ensure!(!self.name.trim().is_empty() && self.name.len() <= 100, "Nom du paramètre requis");
                Ok(())
            }
            _ => anyhow::bail!("Mode d'identification inconnu"),
        }
    }
}

impl Source {
    /// En-tête à envoyer : (nom, valeur), selon le mode d'identification.
    fn header(&self) -> Option<(String, String)> {
        if self.token.is_empty() {
            return None;
        }
        match self.auth.mode.as_str() {
            "query" => None,
            "header" => Some((self.auth.name.clone(), self.token.clone())),
            "basic" => {
                use base64::Engine as _;
                Some(("authorization".into(), format!("Basic {}", base64::engine::general_purpose::STANDARD.encode(&self.token))))
            }
            _ => Some(("authorization".into(), format!("Bearer {}", self.token))),
        }
    }

    /// Adresse avec la clé en paramètre si le service l'attend ainsi.
    fn with_key(&self, mut url: reqwest::Url) -> reqwest::Url {
        if self.auth.mode == "query" && !self.token.is_empty() {
            url.query_pairs_mut().append_pair(&self.auth.name, &self.token);
        }
        url
    }

    fn authorize(&self, req: reqwest::RequestBuilder) -> reqwest::RequestBuilder {
        match self.header() {
            Some((k, v)) => req.header(k, v),
            None => req,
        }
    }

    fn mcp_config(&self) -> Result<StreamableHttpClientTransportConfig> {
        let url = self.with_key(check_url(&self.url)?);
        let mut config = StreamableHttpClientTransportConfig::with_uri(url.to_string());
        match self.header() {
            Some((k, v)) if k == "authorization" && v.starts_with("Bearer ") => {
                config = config.auth_header(v["Bearer ".len()..].to_string());
            }
            Some((k, v)) => {
                config.custom_headers.insert(
                    reqwest::header::HeaderName::from_bytes(k.as_bytes())?,
                    reqwest::header::HeaderValue::from_str(&v).context("Clé invalide pour un en-tête")?,
                );
            }
            None => {}
        }
        Ok(config)
    }
}

/// Lecture (GET, HEAD, outil MCP en lecture seule) ou écriture (tout le reste).
pub fn access_of(item: &Value) -> &'static str {
    if item["access"].as_str() == Some("read") {
        "read"
    } else {
        "write"
    }
}

fn keys(v: &Value) -> Vec<&str> {
    v.as_object()
        .into_iter()
        .flat_map(|m| m.keys())
        .map(String::as_str)
        .collect()
}

fn openapi(doc: &Value) -> Result<Vec<Value>> {
    ensure!(
        doc["openapi"].as_str().is_some_and(|s| s.starts_with("3."))
            && (doc["paths"].is_object()
                || doc["webhooks"].is_object()
                || doc["components"].is_object()),
        "Document OpenAPI 3 JSON attendu"
    );
    let mut items = vec![];
    for name in keys(&doc["components"]["schemas"]) {
        ensure!(items.len() < 2000, "Trop de schémas");
        let schema = &doc["components"]["schemas"][name];
        items.push(json!({"id":format!("schema:{name}"),"kind":"resource","name":name,"fields":keys(&schema["properties"])}));
    }
    for section in ["paths", "webhooks"] {
        for path in keys(&doc[section]) {
            let entry = &doc[section][path];
            for method in [
                "get", "post", "put", "delete", "patch", "head", "options", "trace",
            ] {
                let Some(op) = entry.get(method).filter(|v| v.is_object()) else {
                    continue;
                };
                ensure!(
                    items.len() < 2000 && path.len() <= 900,
                    "Trop de capacités ou chemin trop long"
                );
                let id = format!("{} {path}", method.to_uppercase());
                let name = op["operationId"]
                    .as_str()
                    .or(op["summary"].as_str())
                    .unwrap_or(&id);
                let mut fields = BTreeSet::new();
                for params in [&entry["parameters"], &op["parameters"]] {
                    if let Some(params) = params.as_array() {
                        fields.extend(params.iter().filter_map(|v| v["name"].as_str()));
                    }
                }
                let body = &op["requestBody"]["content"]["application/json"]["schema"];
                fields.extend(keys(&body["properties"]));
                let mut links = BTreeSet::new();
                for schema in std::iter::once(body).chain(
                    keys(&op["responses"])
                        .into_iter()
                        .map(|k| &op["responses"][k]["content"]["application/json"]["schema"]),
                ) {
                    for def in [schema, &schema["items"]] {
                        if let Some(s) = def["$ref"]
                            .as_str()
                            .and_then(|v| v.strip_prefix("#/components/schemas/"))
                        {
                            links.insert(format!("schema:{s}"));
                        }
                    }
                }
                let access = if matches!(method, "get" | "head") {
                    "read"
                } else {
                    "write"
                };
                items.push(json!({"id":format!("{section}:{id}"),"kind":if section=="webhooks" {"event"} else {"action"},"name":name,"description":id,"fields":fields,"related":links,"access":access}));
            }
        }
    }
    Ok(items)
}

fn manifest(doc: &Value) -> Result<Vec<Value>> {
    let array = doc["capabilities"]
        .as_array()
        .context("Le manifeste doit contenir une liste capabilities")?;
    let mut items = vec![];
    ensure!(array.len() <= 2000, "Trop de capacités");
    for item in array {
        let mut cleaned = json!({});
        for key in [
            "id",
            "kind",
            "name",
            "description",
            "state",
            "fields",
            "related",
            "access",
        ] {
            if let Some(v) = item.get(key) {
                if matches!(key, "fields" | "related") {
                    ensure!(
                        v.as_array().is_some_and(|a| a.iter().all(Value::is_string)),
                        "fields et related doivent être des listes de textes"
                    );
                } else {
                    ensure!(v.is_string(), "Propriété du manifeste non textuelle");
                }
                cleaned[key] = v.clone();
            }
        }
        items.push(cleaned);
    }
    Ok(items)
}

fn checked(mut items: Vec<Value>) -> Result<Value> {
    ensure!(
        items.len() <= 2000,
        "Maximum de 2 000 opérations par service"
    );
    let mut ids = BTreeSet::new();
    for item in &items {
        for key in ["id", "kind", "name"] {
            ensure!(
                item[key]
                    .as_str()
                    .is_some_and(|s| !s.trim().is_empty() && s.len() <= 1024),
                "Chaque capacité doit avoir un id, un kind et un name"
            );
        }
        ensure!(
            ids.insert(item["id"].as_str().unwrap()),
            "Identifiants de capacité dupliqués"
        );
    }
    items.sort_by(|a, b| a["id"].as_str().cmp(&b["id"].as_str()));
    ensure!(
        serde_json::to_vec(&items)?.len() <= 1_048_576,
        "Registre trop volumineux"
    );
    Ok(Value::Array(items))
}

pub fn parse(kind: &str, doc: &Value) -> Result<Value> {
    checked(match kind {
        "openapi" => openapi(doc)?,
        "manifest" => manifest(doc)?,
        _ => anyhow::bail!("Format inconnu"),
    })
}

async fn mcp(source: &Source, client: reqwest::Client) -> Result<Value> {
    let config = source.mcp_config()?;
    let transport = StreamableHttpClientTransport::with_client(client, config);
    let peer = ClientConfig::default().serve(transport).await?;
    let info = peer.peer_info().context("Initialisation MCP incomplète")?;
    let mut items = vec![];
    if info.capabilities.tools.is_some() {
        for tool in peer.list_all_tools_with_max_pages(20).await?.items {
            let t = serde_json::to_value(tool)?;
            let access = if t["annotations"]["readOnlyHint"].as_bool() == Some(true) {
                "read"
            } else {
                "write"
            };
            items.push(json!({"id":format!("tool:{}",t["name"].as_str().unwrap_or_default()),"name":t["name"],"kind":"action","description":t["description"],"fields":keys(&t["inputSchema"]["properties"]),"access":access}));
        }
    }
    if info.capabilities.resources.is_some() {
        for r in peer.list_all_resources_with_max_pages(20).await?.items {
            let r = serde_json::to_value(r)?;
            let uri = r["uri"].as_str().unwrap_or_default();
            items.push(json!({"id":format!("resource:{}",crate::auth::sha256_hex(uri)),"kind":"resource","name":r["name"],"description":r["description"]}));
        }
    }
    if info.capabilities.prompts.is_some() {
        for p in peer.list_all_prompts_with_max_pages(20).await?.items {
            let p = serde_json::to_value(p)?;
            items.push(json!({"id":format!("prompt:{}",p["name"].as_str().unwrap_or_default()),"kind":"prompt","name":p["name"],"description":p["description"]}));
        }
    }
    peer.cancel().await?;
    checked(items)
}

pub fn private_allowed() -> bool {
    std::env::var("SCHOOL_AGENT_ALLOW_PRIVATE_SERVICES").is_ok_and(|v| v == "1")
}

/// Hôte du réseau interne du serveur (local, privé, lien local).
pub fn private_host(host: &str) -> bool {
    let host = host.trim_matches(['[', ']']).to_ascii_lowercase();
    host == "localhost"
        || host.ends_with(".localhost")
        || host.ends_with(".internal")
        || host.parse::<std::net::IpAddr>().is_ok_and(|ip| match ip {
            std::net::IpAddr::V4(v) => {
                v.is_private() || v.is_loopback() || v.is_link_local() || v.is_unspecified() || v.is_broadcast()
            }
            std::net::IpAddr::V6(v) => {
                v.is_loopback()
                    || v.is_unspecified()
                    || (v.segments()[0] & 0xfe00) == 0xfc00
                    || (v.segments()[0] & 0xffc0) == 0xfe80
            }
        })
}

/// Les services ajoutés depuis l'interface ne peuvent pas viser le réseau interne du serveur,
/// sauf si l'instance l'autorise explicitement (tests, auto-hébergement).
pub fn check_url(raw: &str) -> Result<reqwest::Url> {
    let url = reqwest::Url::parse(raw).context("Adresse invalide")?;
    let private_ok = private_allowed();
    let private = private_host(url.host_str().unwrap_or_default());
    ensure!(!private || private_ok, "Adresse interne refusée");
    ensure!(
        url.scheme() == "https" || (private_ok && url.scheme() == "http"),
        "HTTPS requis"
    );
    Ok(url)
}

fn client() -> Result<reqwest::Client> {
    Ok(reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(std::time::Duration::from_secs(20))
        .build()?)
}

async fn body(mut res: reqwest::Response, max: usize) -> Result<Vec<u8>> {
    let mut data = Vec::new();
    while let Some(chunk) = res.chunk().await? {
        ensure!(data.len() + chunk.len() <= max, "Réponse trop volumineuse");
        data.extend_from_slice(&chunk);
    }
    Ok(data)
}

/// Découvre les capacités. Pour OpenAPI, renvoie aussi l'adresse de base des opérations.
pub async fn fetch(source: &Source) -> Result<(Value, String)> {
    fetch_full(source).await.map(|(items, base, _)| (items, base))
}

/// Mode d'identification déclaré par le document OpenAPI (securitySchemes), s'il y en a un.
pub fn declared_auth(doc: &Value) -> Option<Auth> {
    let schemes = doc["components"]["securitySchemes"].as_object()?;
    let wanted: Vec<&str> = doc["security"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|r| r.as_object())
        .flat_map(|r| r.keys().map(String::as_str))
        .collect();
    let scheme = wanted
        .iter()
        .find_map(|k| schemes.get(*k))
        .or_else(|| schemes.values().next())?;
    let auth = |mode: &str, name: &str| Some(Auth { mode: mode.into(), name: name.into() });
    match (scheme["type"].as_str()?, scheme["in"].as_str(), scheme["scheme"].as_str()) {
        ("apiKey", Some("header"), _) => auth("header", scheme["name"].as_str()?),
        ("apiKey", Some("query"), _) => auth("query", scheme["name"].as_str()?),
        ("http", _, Some(s)) if s.eq_ignore_ascii_case("basic") => auth("basic", ""),
        ("http", _, _) | ("oauth2", _, _) | ("openIdConnect", _, _) => auth("bearer", ""),
        _ => None,
    }
}

/// Comme `fetch`, avec le mode d'identification déclaré par le document.
pub async fn fetch_full(source: &Source) -> Result<(Value, String, Option<Auth>)> {
    if super::database::is_database(&source.kind) {
        let items = super::database::discover(&source.kind, &source.url, &source.token).await?;
        return Ok((checked(items)?, String::new(), None));
    }
    if source.kind == "smtp" {
        return Ok((checked(super::mail::discover(&source.url, &source.token).await?)?, String::new(), None));
    }
    if source.kind == "s3" {
        return Ok((checked(super::files::discover(&source.url, &source.token).await?)?, String::new(), None));
    }
    if source.kind == "app" {
        let provider = reqwest::Url::parse(&source.url)?.host_str().unwrap_or_default().to_string();
        return Ok((checked(super::apps::operations(&provider).as_array().cloned().unwrap_or_default())?, String::new(), None));
    }
    if source.kind == "cloud" {
        return Ok((checked(super::infra::discover(&source.id, &source.url, &source.token).await?)?, String::new(), None));
    }
    let url = check_url(&source.url)?;
    if source.kind == "mcp" {
        return Ok((mcp(source, client()?).await?, source.url.clone(), None));
    }
    let get = source.authorize(client()?.get(source.with_key(url.clone())));
    let res = get.send().await?.error_for_status()?;
    let doc: Value = serde_json::from_slice(&body(res, 2_097_152).await?)?;
    let base = doc["servers"][0]["url"]
        .as_str()
        .and_then(|s| url.join(s).ok())
        .map(|u| u.to_string())
        .unwrap_or_else(|| {
            format!(
                "{}://{}",
                url.scheme(),
                url.host_str()
                    .map(|h| match url.port() {
                        Some(p) => format!("{h}:{p}"),
                        None => h.to_string(),
                    })
                    .unwrap_or_default()
            )
        });
    Ok((parse(&source.kind, &doc)?, base, declared_auth(&doc)))
}

impl Source {
    /// Appelle une opération : outil MCP, ou requête HTTP décrite par OpenAPI.
    /// Les champs utilisés dans le chemin ({id}) y sont placés, les autres vont en
    /// paramètres d'URL (GET, HEAD, DELETE) ou en corps JSON.
    pub async fn call(&self, id: &str, args: serde_json::Map<String, Value>) -> Result<Value> {
        if super::database::is_database(&self.kind) {
            return super::database::call(&self.kind, &self.url, &self.token, id, args).await;
        }
        if self.kind == "smtp" {
            return super::mail::call(&self.url, &self.token, id, args).await;
        }
        if self.kind == "s3" {
            return super::files::call(&self.url, &self.token, id, args).await;
        }
        ensure!(self.kind != "cloud" && self.kind != "app", "Appel réservé au moteur");
        if self.kind == "mcp" {
            let name = id.strip_prefix("tool:").context("Outil MCP attendu")?;
            let config = self.mcp_config()?;
            let peer = ClientConfig::default()
                .serve(StreamableHttpClientTransport::with_client(
                    client()?,
                    config,
                ))
                .await?;
            let result = peer
                .call_tool(
                    rmcp::model::CallToolRequestParams::new(name.to_string()).with_arguments(args),
                )
                .await?;
            peer.cancel().await?;
            ensure!(
                !result.is_error.unwrap_or(false),
                "L’outil MCP a renvoyé une erreur"
            );
            return Ok(result
                .structured_content
                .unwrap_or_else(|| json!(result.content)));
        }
        let (method, path) = id
            .strip_prefix("paths:")
            .and_then(|r| r.split_once(' '))
            .context("Opération OpenAPI attendue")?;
        ensure!(
            path.starts_with('/') && !path.contains(".."),
            "Chemin invalide"
        );
        let mut rest = args;
        let mut filled = String::new();
        for (i, part) in path.split('/').enumerate() {
            if i > 0 {
                filled.push('/');
            }
            if let Some(name) = part.strip_prefix('{').and_then(|p| p.strip_suffix('}')) {
                let v = rest
                    .remove(name)
                    .with_context(|| format!("Champ « {name} » manquant"))?;
                let text = v
                    .as_str()
                    .map(str::to_string)
                    .unwrap_or_else(|| v.to_string());
                filled.extend(url_escape(&text));
            } else {
                filled.push_str(part);
            }
        }
        let base = if self.base.is_empty() {
            &self.url
        } else {
            &self.base
        };
        let mut url = check_url(&format!("{}{}", base.trim_end_matches('/'), filled))?;
        let method = reqwest::Method::from_bytes(method.as_bytes())?;
        let in_query = matches!(
            method,
            reqwest::Method::GET | reqwest::Method::HEAD | reqwest::Method::DELETE
        );
        if in_query {
            for (k, v) in &rest {
                let text = v
                    .as_str()
                    .map(str::to_string)
                    .unwrap_or_else(|| v.to_string());
                url.query_pairs_mut().append_pair(k, &text);
            }
        }
        let mut req = self.authorize(client()?.request(method, self.with_key(url)));
        if !in_query && !rest.is_empty() {
            req = req.json(&Value::Object(rest));
        }
        let res = req.send().await?;
        let status = res.status();
        let bytes = body(res, 1_048_576).await?;
        let value = serde_json::from_slice(&bytes)
            .unwrap_or_else(|_| Value::String(String::from_utf8_lossy(&bytes).into_owned()));
        ensure!(status.is_success(), "Le service a répondu {status}");
        Ok(value)
    }
}

fn url_escape(s: &str) -> impl Iterator<Item = char> + '_ {
    s.bytes().flat_map(|b| {
        let keep = b.is_ascii_alphanumeric() || b"-_.~".contains(&b);
        let text = if keep {
            (b as char).to_string()
        } else {
            format!("%{b:02X}")
        };
        text.chars().collect::<Vec<_>>()
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn manifest_keeps_unknown_kinds_without_extra_fields() {
        let obj = json!({"id":"data","kind":"legacy","name":"Facturation","state":"ok","fields":["code"],"password":"secret"});
        let items = parse("manifest", &json!({"capabilities":[obj]})).unwrap();
        assert_eq!(items[0]["kind"], "legacy");
        assert!(items[0].get("password").is_none());
        assert!(parse("manifest", &json!({"capabilities":[obj,obj]})).is_err());
        assert!(parse(
            "manifest",
            &json!({"capabilities":[{"id":"a","kind":"x","name":"y","fields":[123]}]})
        )
        .is_err());
    }
    #[test]
    fn openapi_projects_operations_events_and_schemas() {
        let data = json!({"openapi":"3.1.0","components":{"schemas":{"Job":{"properties":{"ref":{"type":"string"}}}}},"paths":{"/jobs/{id}":{"parameters":[{"name":"id"}],"get":{"operationId":"getJob","responses":{"200":{"content":{"application/json":{"schema":{"$ref":"#/components/schemas/Job"}}}}}}}},"webhooks":{"updated":{"post":{"operationId":"updated"}}}});
        let list = parse("openapi", &data).unwrap();
        assert_eq!(list[0]["fields"], json!(["id"]));
        assert_eq!(list[0]["related"], json!(["schema:Job"]));
        assert_eq!(list[1]["fields"], json!(["ref"]));
        assert_eq!(list[2]["kind"], "event");
        assert_eq!(list[0]["access"], "read");
        assert_eq!(list[2]["access"], "write");
        assert!(parse("openapi", &json!({"paths":{}})).is_err());
    }
}
