//! Traces d'exécution renvoyées sur le canevas : on les écrit dans le document Yjs du
//! projet (maps `live` et `runs`), donc tous les onglets ouverts les voient en direct.

use serde_json::{json, Value};
use uuid::Uuid;
use yrs::{Any, Map, Transact};

use crate::rooms::Rooms;

pub fn now_ms() -> f64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as f64)
        .unwrap_or(0.0)
}

/// Écrit plusieurs entrées `(map, clé, valeur)` dans une seule transaction Yjs.
pub async fn write(
    rooms: &Rooms,
    project: Uuid,
    entries: Vec<(&'static str, String, Value)>,
) -> anyhow::Result<()> {
    let room = rooms.get(project).await?;
    room.with_doc(|doc| {
        // Les maps racine sont prises AVANT la transaction d'écriture.
        let maps: Vec<_> = entries
            .iter()
            .map(|(m, _, _)| doc.get_or_insert_map(*m))
            .collect();
        let mut txn = doc.transact_mut();
        for ((_, key, value), map) in entries.iter().zip(maps) {
            let any = Any::from_json(&value.to_string()).unwrap_or(Any::Null);
            map.insert(&mut txn, key.as_str(), any);
        }
    });
    Ok(())
}

/// Aperçu court d'une valeur, pour l'afficher sur un fil ou une carte.
pub fn sample(v: &Value) -> Value {
    match v {
        Value::Array(items) => json!({ "count": items.len(), "first": items.first().map(trim) }),
        other => trim(other),
    }
}

fn trim(v: &Value) -> Value {
    let s = v.to_string();
    if s.len() <= 400 {
        return v.clone();
    }
    // Un objet garde tous ses champs courts (identifiants, comptes) ; les longs sont abrégés.
    if let Value::Object(map) = v {
        let short: serde_json::Map<String, Value> = map
            .iter()
            .take(30)
            .map(|(k, v)| (k.clone(), cut(v, 120)))
            .collect();
        let short = Value::Object(short);
        if short.to_string().len() <= 1500 {
            return short;
        }
    }
    cut(v, 400)
}

fn cut(v: &Value, max: usize) -> Value {
    let s = match v {
        Value::String(s) => s.clone(),
        other => other.to_string(),
    };
    if s.chars().count() <= max {
        v.clone()
    } else {
        Value::String(format!("{}…", s.chars().take(max).collect::<String>()))
    }
}

pub fn card_entry(
    card: &str,
    run: &str,
    status: &str,
    message: &str,
    out: Option<&Value>,
) -> (&'static str, String, Value) {
    (
        "live",
        format!("card:{card}"),
        json!({ "status": status, "message": message, "runId": run, "at": now_ms(), "sample": out.map(sample) }),
    )
}

/// Noms uniquement, y compris si l'aperçu du contenu est tronqué.
fn field_paths(data: &Value) -> Vec<String> {
    fn visit(data: &Value, path: &str, depth: usize, out: &mut Vec<String>) {
        if depth >= 7 || out.len() >= 80 {
            return;
        }
        let mut add = |key: &str, v: &Value| {
            if key.is_empty() || key.contains(['.', '{', '}']) || key.len() > 96 || out.len() >= 80
            {
                return;
            }
            let key = if path.is_empty() {
                key.to_string()
            } else {
                format!("{path}.{key}")
            };
            out.push(key.clone());
            visit(v, &key, depth + 1, out);
        };
        match data {
            Value::Object(m) => {
                for (k, v) in m.iter().take(80) {
                    add(k, v);
                }
            }
            Value::Array(a) => {
                for (i, v) in a.iter().take(3).enumerate() {
                    add(&i.to_string(), v);
                }
            }
            _ => {}
        }
    }
    let mut fields = Vec::new();
    visit(data, "", 0, &mut fields);
    fields
}

pub fn wire_entry(
    wire: &str,
    run: &str,
    value: &Value,
    count: u64,
) -> (&'static str, String, Value) {
    let items = match value {
        Value::Array(a) => a.len(),
        _ => 1,
    };
    (
        "live",
        format!("wire:{wire}"),
        json!({ "runId": run, "at": now_ms(), "items": items, "count": count, "sample": sample(value), "fields": field_paths(value) }),
    )
}
