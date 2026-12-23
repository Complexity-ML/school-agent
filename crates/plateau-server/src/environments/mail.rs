//! Envoi d'emails par un serveur SMTP (celui de votre messagerie ou d'un service d'envoi).
//! Adresse enregistrée sans mot de passe : smtp://utilisateur@hôte:port?from=…&tls=…
use anyhow::{bail, ensure, Context, Result};
use lettre::{
    message::{header::ContentType, Mailbox},
    transport::smtp::authentication::Credentials,
    AsyncSmtpTransport, AsyncTransport, Message, Tokio1Executor,
};
use serde_json::{json, Map, Value};

pub fn address(host: &str, port: Option<u16>, user: &str, from: &str, tls: &str) -> Result<String> {
    let host = host.trim();
    ensure!(!host.is_empty() && !host.contains(['/', '@', '?', '#', ' ']), "Serveur invalide");
    from.parse::<Mailbox>().context("Adresse d'expédition invalide")?;
    ensure!(
        matches!(tls, "starttls" | "tls") || (tls == "none" && super::discovery::private_allowed()),
        "Sécurité inconnue"
    );
    let mut url = reqwest::Url::parse(&format!("smtp://{host}")).context("Serveur invalide")?;
    url.set_port(Some(port.unwrap_or(if tls == "tls" { 465 } else { 587 })))
        .map_err(|_| anyhow::anyhow!("Port invalide"))?;
    url.set_username(user.trim()).map_err(|_| anyhow::anyhow!("Utilisateur invalide"))?;
    url.query_pairs_mut().append_pair("from", from.trim()).append_pair("tls", tls);
    Ok(url.to_string())
}

struct Target {
    transport: AsyncSmtpTransport<Tokio1Executor>,
    from: Mailbox,
}

fn target(url: &str, password: &str) -> Result<Target> {
    let u = reqwest::Url::parse(url).context("Adresse SMTP invalide")?;
    let host = u.host_str().context("Serveur manquant")?.to_string();
    ensure!(
        !super::discovery::private_host(&host) || super::discovery::private_allowed(),
        "Adresse interne refusée"
    );
    let query: std::collections::HashMap<_, _> = u.query_pairs().into_owned().collect();
    let from: Mailbox = query.get("from").context("Expéditeur manquant")?.parse()?;
    let builder = match query.get("tls").map(String::as_str) {
        Some("tls") => AsyncSmtpTransport::<Tokio1Executor>::relay(&host)?,
        // Sans TLS seulement pour un serveur local autorisé (tests, auto-hébergement).
        Some("none") if super::discovery::private_allowed() => AsyncSmtpTransport::<Tokio1Executor>::builder_dangerous(&host),
        _ => AsyncSmtpTransport::<Tokio1Executor>::starttls_relay(&host)?,
    };
    let mut builder = builder.port(u.port().context("Port manquant")?).timeout(Some(std::time::Duration::from_secs(20)));
    let user = super::database::percent_decode(u.username());
    if !user.is_empty() {
        builder = builder.credentials(Credentials::new(user, password.to_string()));
    }
    Ok(Target { transport: builder.build(), from })
}

pub async fn discover(url: &str, password: &str) -> Result<Vec<Value>> {
    let t = target(url, password)?;
    let ok = t.transport.test_connection().await.map_err(|e| anyhow::anyhow!("connexion au serveur d'envoi impossible : {e}"))?;
    ensure!(ok, "Le serveur d'envoi ne répond pas");
    Ok(vec![json!({
        "id": "mail:send", "kind": "action", "name": "Envoyer un email", "access": "write",
        "description": format!("Envoie un email depuis {}.", t.from),
        "fields": ["a", "objet", "message", "copie", "repondre_a"],
    })])
}

fn text(args: &Map<String, Value>, key: &str) -> Option<String> {
    match args.get(key)? {
        Value::Null => None,
        Value::String(s) => Some(s.clone()).filter(|s| !s.trim().is_empty()),
        other => Some(other.to_string()),
    }
}

/// Un ou plusieurs destinataires : texte séparé par des virgules, ou liste.
fn recipients(args: &Map<String, Value>, key: &str) -> Result<Vec<Mailbox>> {
    let list: Vec<String> = match args.get(key) {
        Some(Value::Array(a)) => a.iter().filter_map(|v| v.as_str().map(str::to_owned)).collect(),
        _ => text(args, key).map(|s| s.split([',', ';']).map(str::to_owned).collect()).unwrap_or_default(),
    };
    list.iter()
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .map(|s| s.parse::<Mailbox>().with_context(|| format!("Adresse invalide : {s}")))
        .collect()
}

pub async fn call(url: &str, password: &str, id: &str, args: Map<String, Value>) -> Result<Value> {
    if id != "mail:send" {
        bail!("Opération d'email inconnue");
    }
    let t = target(url, password)?;
    let to = recipients(&args, "a")?;
    ensure!(!to.is_empty(), "Champ « a » requis : le destinataire");
    ensure!(to.len() <= 50, "50 destinataires au plus");
    let mut message = Message::builder().from(t.from.clone()).subject(text(&args, "objet").unwrap_or_default());
    for m in &to {
        message = message.to(m.clone());
    }
    for m in recipients(&args, "copie")? {
        message = message.cc(m);
    }
    if let Some(reply) = recipients(&args, "repondre_a")?.into_iter().next() {
        message = message.reply_to(reply);
    }
    let body = text(&args, "message").unwrap_or_default();
    let email = message.header(ContentType::TEXT_PLAIN).body(body)?;
    let sent = t.transport.send(email).await.map_err(|e| anyhow::anyhow!("envoi refusé : {e}"))?;
    Ok(json!({ "envoyé": true, "destinataires": to.iter().map(|m| m.email.to_string()).collect::<Vec<_>>(), "réponse": sent.message().collect::<Vec<_>>().join(" ") }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn address_keeps_secrets_out() {
        let a = address("smtp.exemple.fr", None, "moi@exemple.fr", "Boutique <ventes@exemple.fr>", "starttls").unwrap();
        assert!(a.starts_with("smtp://moi%40exemple.fr@smtp.exemple.fr:587?from="));
        assert!(address("smtp.exemple.fr", None, "x", "pas une adresse", "starttls").is_err());
    }

    #[test]
    fn several_recipients() {
        let args: Map<String, Value> = serde_json::from_value(json!({"a": "a@x.fr, b@x.fr", "copie": ["c@x.fr"]})).unwrap();
        assert_eq!(recipients(&args, "a").unwrap().len(), 2);
        assert_eq!(recipients(&args, "copie").unwrap().len(), 1);
        assert!(recipients(&serde_json::from_value(json!({"a": "n'importe"})).unwrap(), "a").is_err());
    }
}
