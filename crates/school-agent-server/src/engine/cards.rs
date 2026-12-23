//! Ce que fait chaque carte quand elle s'exécute. Appelé depuis les activités Temporal.
//!
//! Seules les cartes de logique sont intégrées. Tout ce qui lit ou écrit à l'extérieur passe
//! par les services connectés (cartes source_*).

use std::collections::BTreeMap;

use school_agent_core::CardInstance;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sqlx::PgPool;
use uuid::Uuid;

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct CardOutcome {
    pub ok: bool,
    pub message: String,
    /// Sorties par port.
    pub outputs: BTreeMap<String, Value>,
    /// Incident signalé par une carte de vérification.
    pub incident: Option<String>,
}

impl CardOutcome {
    pub(super) fn ok(message: impl Into<String>, port: &str, value: Value) -> Self {
        Self { ok: true, message: message.into(), outputs: BTreeMap::from([(port.to_string(), value)]), incident: None }
    }
    pub fn error(message: impl Into<String>) -> Self {
        Self { ok: false, message: message.into(), ..Default::default() }
    }
}

fn cfg<'a>(card: &'a CardInstance, key: &str, default: &'a str) -> &'a str {
    card.config.get(key).and_then(Value::as_str).unwrap_or(default)
}

pub async fn run(db: &PgPool, project: Uuid, card: &CardInstance, input: Value) -> anyhow::Result<CardOutcome> {
    Ok(match card.kind.as_str() {
        "source_event"|"source_resource"|"source_action"|"source_write"=>{
            let value=crate::environments::palette::execute(db,project,card,input).await?;
            CardOutcome::ok("Données traitées","out",value)
        }
        kind if super::bot::is_bot_card(kind) => super::bot::run(project, card).await?,
        "manual" | "webhook" | "schedule" => CardOutcome::ok("Déclenché", "out", input),
        "map_fields" => match super::dynamic::project(&input,cfg(card,"mapping","")) {
            Ok(v)=>CardOutcome::ok("Champs transmis","out",v),
            Err(e)=>CardOutcome::error(e)
        },
        "condition" => condition(card, &input),
        "verify" => verify(card, &input),
        "bounds" => CardOutcome::ok("Transmis", "out", input),
        other => CardOutcome::error(format!("Carte « {other} » retirée de School Agent : remplacez-la par une carte de service")),
    })
}

fn as_items(v: &Value) -> Vec<Value> {
    match v {
        Value::Array(a) => a.clone(),
        Value::Null => vec![],
        other => vec![other.clone()],
    }
}

// ---------------------------------------------------------------- condition

/// Une comparaison, ou plusieurs reliées par `and` comme dans les stratégies. Un « and »
/// à l'intérieur d'un texte comparé n'en sépare pas deux.
pub fn eval_rule(rule: &str, input: &Value) -> Result<bool, String> {
    let parts: Vec<&str> = rule.split(" and ").collect();
    if parts.iter().any(|p| !p.contains(['=', '<', '>'])) { return compare(rule, input); }
    // Toutes sont lues, pour qu'une faute se voie même quand la première est fausse.
    parts.into_iter().try_fold(true, |all, part| Ok(compare(part, input)? && all))
}

/// Comparaison sans interpréter le contenu des champs comme du code.
fn compare(rule: &str, input: &Value) -> Result<bool, String> {
    let pos = rule.find(['=', '!', '<', '>']).ok_or("Comparateur absent")?;
    let (left, rest) = rule.split_at(pos);
    let op = ["==", "!=", ">=", "<=", ">", "<"].into_iter()
        .find(|op| rest.starts_with(op)).ok_or("Comparateur inconnu")?;
    // Le bot ne liste que ce qu'il porte : un objet absent de son inventaire en compte 0.
    let zero = json!(0);
    let read = |key: &str| -> Result<Value, String> {
        if key == "input" { return Ok(input.clone()); }
        let path = key.strip_prefix("input.").unwrap_or(key);
        if let Some(v) = super::dynamic::at(input, path) { return Ok(v.clone()); }
        let item = path.strip_prefix("inventory.").filter(|i| !i.contains('.'));
        if item.is_some() && input.get("inventory").is_some_and(Value::is_object) { return Ok(zero.clone()); }
        Err(format!("Champ absent : {key}"))
    };
    let cur = read(left.trim())?;
    let right = rest[op.len()..].trim();
    if right.is_empty() { return Err("Valeur de comparaison absente".into()); }
    let expected = if right.starts_with("input.") { read(right)? } else {
        serde_json::from_str(right).unwrap_or_else(|_| json!(right))
    };
    if op == "==" { return Ok(cur == expected); }
    if op == "!=" { return Ok(cur != expected); }
    let number = |v:&Value| v.as_f64().or_else(||v.as_str()?.parse::<f64>().ok())
        .filter(|n| n.is_finite()).ok_or("Deux nombres sont attendus");
    let (a,b) = (number(&cur)?,number(&expected)?);
    Ok(match op { ">" => a>b, "<" => a<b, ">=" => a>=b, _ => a<=b })
}

fn condition(card: &CardInstance, input: &Value) -> CardOutcome {
    let rule = cfg(card, "rule", "");
    match eval_rule(rule, input) {
        Ok(true) => CardOutcome::ok("Oui", "yes", input.clone()),
        Ok(false) => CardOutcome::ok("Non", "no", input.clone()),
        Err(e) => CardOutcome::error(e),
    }
}

// ---------------------------------------------------------------- vérification

fn verify(card: &CardInstance, input: &Value) -> CardOutcome {
    let items = as_items(input);
    let total = items.len().max(1);
    let errors = items.iter().filter(|i| i.get("ok") == Some(&Value::Bool(false))).count();
    let max = card.config.get("max_error_pct").and_then(Value::as_f64).unwrap_or(0.0);
    let pct = errors as f64 * 100.0 / total as f64;
    let incident = (pct > max).then(|| format!("Taux d'erreur {pct:.0} % au-dessus du seuil de {max:.0} %"));
    let report = json!({ "processed": items.len(), "errors": errors, "incident": incident });
    CardOutcome {
        ok: true,
        message: incident.clone().unwrap_or_else(|| format!("Séquence saine : {} élément(s), {} erreur(s)", items.len(), errors)),
        outputs: BTreeMap::from([("out".into(), report)]),
        incident,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rules() {
        let v = json!({ "intent": "remboursement", "n": 3, "deep": { "ok": true } });
        assert!(eval_rule("input.intent == \"remboursement\"", &v).unwrap());
        assert!(!eval_rule("input.intent != \"remboursement\"", &v).unwrap());
        assert!(eval_rule("input.n == 3", &v).unwrap());
        assert!(eval_rule("input.deep.ok == true", &v).unwrap());
        assert!(eval_rule("input.n >= 3", &v).unwrap());
        assert!(eval_rule("input.n < input.limit", &json!({"n":"2","limit":5})).unwrap());
        assert!(eval_rule("input.missing != 4", &v).is_err());
        assert!(eval_rule("nimporte quoi", &v).is_err());
        assert!(eval_rule("input.n >= 3 and input.deep.ok == true", &v).unwrap());
        assert!(!eval_rule("input.n >= 3 and input.n < 3", &v).unwrap());
        assert!(eval_rule("input.n > 9 and input.missing == 1", &v).is_err());
        assert!(eval_rule("input.t == salt and pepper", &json!({ "t": "salt and pepper" })).unwrap());
    }

    #[test]
    fn verify_checks_error_rate() {
        let card = CardInstance { id: "v".into(), kind: "verify".into(), label: "v".into(), x: 0.0, y: 0.0, zone_id: None, config: Default::default() };
        assert!(verify(&card, &json!([{ "ok": true }])).incident.is_none());
        assert!(verify(&card, &json!([{ "ok": true }, { "ok": false }])).incident.unwrap().contains("50"));
    }
}
