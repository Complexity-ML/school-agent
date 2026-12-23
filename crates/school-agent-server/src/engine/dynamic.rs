//! Résolution déterministe, une seule passe. Une donnée reçue ne devient jamais un modèle.
use school_agent_core::{
    catalog::{self, ConfigFieldKind},
    CardInstance,
};
use serde_json::{json, Value};
use std::collections::BTreeMap;

pub type Outputs = BTreeMap<(String, String), Value>;

struct Context<'a> {
    input: &'a Value,
    event: &'a Value,
    outputs: &'a Outputs,
}

pub fn at<'a>(mut data: &'a Value, path: &str) -> Option<&'a Value> {
    for key in path.split('.') {
        data = if data.is_array() {
            data.get(key.parse::<usize>().ok()?)?
        } else {
            data.get(key)?
        };
    }
    Some(data)
}

impl Context<'_> {
    fn lookup(&self, path: &str) -> Result<&Value, String> {
        let missing = || format!("Champ indisponible : {path}");
        let mut keys = path.trim().splitn(2, '.');
        let (root, tail) = match keys.next() {
            Some("input") => (self.input, keys.next()),
            Some("event") => (self.event, keys.next()),
            Some("cards") => {
                let mut parts = keys.next().ok_or_else(missing)?.splitn(3, '.');
                let id = parts.next().ok_or_else(missing)?;
                let port = parts.next().ok_or_else(missing)?;
                (
                    self.outputs
                        .get(&(id.into(), port.into()))
                        .ok_or_else(missing)?,
                    parts.next(),
                )
            }
            _ => return Err(missing()),
        };
        match tail {
            Some(key) => at(root, key).ok_or_else(missing),
            None => Ok(root),
        }
    }

    fn render(&self, mut text: &str) -> Result<Value, String> {
        let mut result = String::new();
        while let Some((before, rest)) = text.split_once("{{") {
            let (path, after) = rest.split_once("}}").ok_or("Référence incomplète")?;
            let value = self.lookup(path)?;
            if before.is_empty() && after.is_empty() && result.is_empty() {
                return Ok(value.clone());
            }
            result.push_str(before);
            match value {
                Value::String(s) => result.push_str(s),
                v => result.push_str(&v.to_string()),
            }
            if result.len() > 65536 {
                return Err("Texte calculé trop long".into());
            }
            text = after;
        }
        result.push_str(text);
        Ok(json!(result))
    }
}

pub fn resolve(
    card: &CardInstance,
    data: Value,
    event: &Value,
    outputs: &Outputs,
) -> Result<(CardInstance, Value), String> {
    let mut resolved = card.clone();
    let ctx = Context {
        input: &data,
        event,
        outputs,
    };
    if let Some(kind) = catalog::find(&card.kind) {
        for f in kind.config {
            let Some(template) = card
                .config
                .get(&f.key)
                .and_then(Value::as_str)
                .filter(|s| s.contains("{{"))
            else {
                continue;
            };
            // Les permissions, instructions et limites restent sous contrôle humain.
            if !matches!(
                f.key.as_str(),
                "to" | "channel"
                    | "subject"
                    | "body"
                    | "duration"
                    | "route"
                    | "filter"
                    | "gb"
                    | "size"
                    | "notice"
                    | "context"
                    | "player"
                    | "block"
                    | "item"
                    | "message"
                    | "plan"
                    | "order"
                    | "goal"
            ) {
                continue;
            }
            let v = ctx.render(template)?;
            let invalid = || format!("Valeur incorrecte pour {}", f.label);
            let value = match f.kind {
                ConfigFieldKind::Select { options }
                    if !options.iter().any(|o| Some(o.value.as_str()) == v.as_str()) =>
                {
                    return Err(invalid())
                }
                ConfigFieldKind::Number if !v.is_number() => return Err(invalid()),
                ConfigFieldKind::Number => v,
                _ if v.is_string() || v.is_number() => json!(v
                    .as_str()
                    .map(str::to_owned)
                    .unwrap_or_else(|| v.to_string())),
                _ => return Err(invalid()),
            };
            resolved.config.insert(f.key, value);
        }
    }
    let input = match card
        .config
        .get("input_path")
        .and_then(Value::as_str)
        .map(str::trim)
    {
        Some(path) if !path.is_empty() => ctx.lookup(path)?.clone(),
        _ => data,
    };
    Ok((resolved, input))
}

pub fn project(input: &Value, mapping: &str) -> Result<Value, String> {
    if mapping.trim().is_empty() {
        return Ok(input.clone());
    }
    let mut fields = serde_json::Map::new();
    for line in mapping.lines().map(str::trim).filter(|s| !s.is_empty()) {
        let (name, path) = line
            .split_once('=')
            .ok_or("Format attendu : nom = client.nom")?;
        let name = name.trim();
        if name.is_empty() || fields.contains_key(name) {
            return Err("Nom de champ vide ou répété".into());
        }
        fields.insert(
            name.to_owned(),
            at(input, path.trim())
                .ok_or_else(|| format!("Champ absent : {path}"))?
                .clone(),
        );
    }
    Ok(Value::Object(fields))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn catalog_accepts_selected_payloads() {
        for kind in catalog::catalog() {
            assert!(kind.config.iter().any(|f| f.key == "input_path"));
            let card = CardInstance {
                id: "c".into(),
                kind: kind.id,
                label: kind.label,
                x: 0.,
                y: 0.,
                zone_id: None,
                config: BTreeMap::from([("input_path".into(), json!("event.rows.0"))]),
            };
            let (_, input) = resolve(
                &card,
                Value::Null,
                &json!({"rows":[{"qty":5}]}),
                &Outputs::new(),
            )
            .unwrap();
            assert_eq!(input, json!({"qty":5}));
            assert!(resolve(&card, Value::Null, &json!({}), &Outputs::new()).is_err());
        }
    }
    #[test]
    fn typed_and_single_pass() {
        let event = json!({"name":"{{input.secret}}","lines":[{"qty":5}]});
        let outputs = BTreeMap::from([(("a".into(), "yes".into()), json!({"flag":true}))]);
        let ctx = Context {
            input: &event,
            event: &event,
            outputs: &outputs,
        };
        assert_eq!(
            ctx.render("Bonjour {{event.name}}").unwrap(),
            "Bonjour {{input.secret}}"
        );
        assert_eq!(ctx.render("{{cards.a.yes.flag}}").unwrap(), true);
        assert!(ctx.render("{{input.absent}}").is_err());
        assert_eq!(
            project(&event, "count = lines.0.qty").unwrap(),
            json!({"count":5})
        );
    }
}
