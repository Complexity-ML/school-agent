use crate::{auth::sha256_hex, snapshot};
use school_agent_core::{Canvas, CardFamily, PortType};
use schemars::JsonSchema;
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashSet};
use yrs::{Any, Doc, Map, Transact};

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Edit {
    pub project_id: String,
    /// Version retournée par get_project ou create_project.
    pub revision: String,
    /// true pour vérifier sans modifier le canevas.
    pub dry_run: bool,
    /// Un changement par élément. Les références sont vérifiées après le lot entier.
    pub changes: Vec<Change>,
}
#[derive(Deserialize, JsonSchema)]
#[serde(rename_all = "lowercase")]
enum Collection {
    Cards,
    Zones,
    Wires,
}
#[derive(Deserialize, JsonSchema)]
#[serde(rename_all = "lowercase")]
enum Action {
    Add,
    Update,
    Remove,
}
#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Change {
    collection: Collection,
    action: Action,
    id: String,
    /// Propriétés du canevas en camelCase. Sur update, seules ces propriétés changent. config est fusionné par clé.
    #[serde(default)]
    fields: BTreeMap<String, Value>,
}
type Rows = BTreeMap<String, Value>;
const KEYS: [&str; 3] = ["cards", "zones", "wires"];
fn read(doc: &Doc) -> [Rows; 3] {
    KEYS.map(|name| snapshot::map_json(doc, name).into_iter().collect())
}
fn hash(rows: &[Rows; 3]) -> String {
    sha256_hex(&json!(rows).to_string())
}
pub fn revision(doc: &Doc) -> String {
    hash(&read(doc))
}
fn validate(rows: &[Rows; 3], beta: bool) -> Result<(), String> {
    let [cards, zones, wires] = rows;
    let c: Canvas = serde_json::from_value(json!({
        "cards":cards.values().collect::<Vec<_>>(),
        "zones":zones.values().collect::<Vec<_>>(),
        "wires":wires.values().collect::<Vec<_>>()
    }))
    .map_err(|e| format!("Canevas invalide : {e}"))?;
    let catalog = school_agent_core::catalog();
    let mut kinds = BTreeMap::new();
    let mut edges = BTreeMap::new();
    let mut degrees = BTreeMap::new();
    for card in &c.cards {
        let kind = catalog
            .iter()
            .find(|k| k.id == card.kind)
            .ok_or_else(|| format!("Type inconnu : {}", card.kind))?;
        if kind.beta && !beta {
            return Err("Carte bêta non activée".into());
        }
        if card.label.trim().is_empty()
            || zones.contains_key(&card.id)
            || card
                .zone_id
                .as_ref()
                .is_some_and(|id| !zones.contains_key(id))
        {
            return Err(format!("Carte ou zone invalide : {}", card.id));
        }
        kinds.insert(&card.id, kind);
        edges.insert(&card.id, Vec::new());
        degrees.insert(&card.id, 0usize);
    }
    let mut pairs = HashSet::new();
    for w in &c.wires {
        let a = kinds
            .get(&w.source)
            .and_then(|k| k.outputs.iter().find(|p| p.id == w.source_port));
        let b = kinds
            .get(&w.target)
            .and_then(|k| k.inputs.iter().find(|p| p.id == w.target_port));
        let (Some(a), Some(b)) = (a, b) else {
            return Err(format!("Carte ou port introuvable : {}", w.id));
        };
        if a.port_type != b.port_type
            || !pairs.insert((&w.source, &w.source_port, &w.target, &w.target_port))
        {
            return Err(format!("Fil incompatible ou en double : {}", w.id));
        }
        edges.get_mut(&w.source).unwrap().push(&w.target);
        *degrees.get_mut(&w.target).unwrap() += 1;
    }
    for z in &c.zones {
        if z.width <= 0.0 || z.height <= 0.0 || z.label.trim().is_empty() {
            return Err(format!("Zone invalide : {}", z.id));
        }
        let source = z.listen_to.as_deref().unwrap_or("");
        let entry = z.entry_card.as_deref().unwrap_or("");
        if source.is_empty() && entry.is_empty() {
            continue;
        }
        if !c
            .cards
            .iter()
            .any(|a| a.id == source && kinds[&a.id].family == CardFamily::Trigger)
            || !c.cards.iter().any(|a| {
                a.id == entry
                    && a.zone_id.as_ref() == Some(&z.id)
                    && kinds[&a.id]
                        .inputs
                        .iter()
                        .any(|p| p.port_type == PortType::Event)
            })
            || c.wires.iter().any(|w| w.target == entry)
        {
            return Err(format!("Abonnement de zone invalide : {}", z.id));
        }
    }
    let mut ready: Vec<_> = degrees
        .iter()
        .filter(|(_, n)| **n == 0)
        .map(|(id, _)| *id)
        .collect();
    let mut count = 0;
    while let Some(id) = ready.pop() {
        count += 1;
        for target in &edges[id] {
            let n = degrees.get_mut(target).unwrap();
            *n -= 1;
            if *n == 0 {
                ready.push(*target)
            }
        }
    }
    if count != cards.len() {
        return Err("Cycle de fils interdit".into());
    }
    Ok(())
}

pub fn apply(
    doc: &Doc,
    edit: Edit,
    beta: bool,
    can_bounds: bool,
    palette: &Value,
) -> Result<Value, String> {
    let mut rows = read(doc);
    if hash(&rows) != edit.revision {
        return Err("Le canevas a changé. Relisez get_project avant de réessayer.".into());
    }
    if edit.changes.is_empty() || edit.changes.len() > 250 {
        return Err("Entre 1 et 250 changements par lot".into());
    }
    let mut touched = HashSet::new();
    let mut writes = Vec::new();
    for change in edit.changes {
        let Change {
            collection,
            action,
            id,
            fields,
        } = change;
        let (idx,allowed)=match collection{
   Collection::Cards=>(0,"kind label x y zoneId config"),
   Collection::Zones=>(1,"label x y width height color paused listenTo entryCard eventRule monthlyAlert"),
   Collection::Wires=>(2,"source sourcePort target targetPort"),
  };
        if id.trim().is_empty() || id.len() > 160 || !touched.insert((idx, id.clone())) {
            return Err(format!("Identifiant invalide ou répété : {id}"));
        }
        let protected = |r: &Value| {
            matches!(
                r["kind"].as_str(),
                Some("bounds" | "verify")
            )
        };
        if !can_bounds && idx == 2 {
            for key in ["source", "target"] {
                for endpoint in [rows[idx].get(&id).and_then(|w| w.get(key)), fields.get(key)]
                    .into_iter()
                    .flatten()
                {
                    if endpoint
                        .as_str()
                        .and_then(|k| rows[0].get(k))
                        .is_some_and(protected)
                    {
                        return Err("Délégation Bornes requise".into());
                    }
                }
            }
        }
        let map = &mut rows[idx];
        let was_protected = idx == 0 && map.get(&id).is_some_and(protected);
        let old_kind = map.get(&id).map(|row| row["kind"].clone());
        let value = match action {
            Action::Remove => {
                if !fields.is_empty() || map.remove(&id).is_none() {
                    return Err(format!("Suppression invalide : {id}"));
                }
                None
            }
            Action::Add | Action::Update => {
                if matches!(action, Action::Add) == map.contains_key(&id) {
                    return Err(format!("Élément déjà présent ou absent : {id}"));
                }
                let row = map.entry(id.clone()).or_insert_with(|| json!({"id":id}));
                if !row.is_object()
                    || row["id"] != id
                    || (idx == 0 && !row["config"].is_null() && !row["config"].is_object())
                {
                    return Err(format!("Élément invalide : {id}"));
                }
                for (key, value) in fields {
                    if !allowed.split_whitespace().any(|k| k == key) {
                        return Err(format!("Propriété inconnue : {key}"));
                    }
                    if key == "config" {
                        let Some(config) = value.as_object() else {
                            return Err("config doit être un objet".into());
                        };
                        for (k, v) in config {
                            row["config"][k] = v.clone();
                        }
                    } else {
                        row[key] = value;
                    }
                }
                if idx == 0 && matches!(action, Action::Add) {
                    let kind = school_agent_core::catalog::find(row["kind"].as_str().unwrap_or(""))
                        .ok_or("Type de carte inconnu")?;
                    for field in kind.config {
                        if row["config"].get(&field.key).is_none() {
                            row["config"][field.key] = field.default;
                        }
                    }
                }
                Some(Any::from_json(&row.to_string()).map_err(|e| e.to_string())?)
            }
        };
        if !can_bounds && (was_protected || (idx == 0 && map.get(&id).is_some_and(protected))) {
            return Err("Délégation Bornes requise".into());
        }
        if idx == 0 {
            if let Some(row) = map.get(&id) {
                let kind = &row["kind"];
                if kind.as_str().is_some_and(|k| k.starts_with("source_")) {
                    if !palette["sources"]
                        .as_array()
                        .into_iter()
                        .flatten()
                        .flat_map(|s| s["cards"].as_array().into_iter().flatten())
                        .any(|a| {
                            a["kind"] == *kind
                                && a["config"]["environmentId"] == row["config"]["environmentId"]
                                && a["config"]["capabilityId"] == row["config"]["capabilityId"]
                        })
                    {
                        return Err("Source absente ou non autorisée".into());
                    }
                } else if old_kind.as_ref() != Some(kind)
                    && !palette["builtins"]
                        .as_array()
                        .is_some_and(|a| a.contains(kind))
                {
                    return Err("Carte indisponible dans la palette de ce projet".into());
                }
            }
        }
        writes.push((idx, id, value));
    }
    validate(&rows, beta)?;
    if !edit.dry_run {
        let maps = KEYS.map(|key| doc.get_or_insert_map(key));
        let mut txn = doc.transact_mut();
        for (idx, id, value) in writes {
            match value {
                Some(v) => {
                    maps[idx].insert(&mut txn, id.as_str(), v);
                }
                None => {
                    maps[idx].remove(&mut txn, &id);
                }
            }
        }
    }
    Ok(
        json!({"applied":!edit.dry_run,"revision":revision(doc),"changes":touched.len(),"cards":rows[0].len(),"zones":rows[1].len(),"wires":rows[2].len()}),
    )
}
