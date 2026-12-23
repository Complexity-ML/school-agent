use crate::{auth::sha256_hex, snapshot};
use school_agent_core::{wires::TOOLS_PORT, Canvas, CardFamily, PortType};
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
#[derive(Clone, Copy, Deserialize, JsonSchema)]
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
            || c.wires.iter().any(|w| w.target == entry && w.target_port != TOOLS_PORT)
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

/// Ajoute des cartes au bout de la chaîne du canevas, reliées dans l'ordre : après la carte
/// sans fil sortant la plus à droite, ou après un Départ manuel posé si le canevas est vide.
/// Passe par `apply` : mêmes vérifications que toute modification du canevas.
/// Pâles et distinctes : une couleur par zone de thème, dans l'ordre de création.
const THEME_COLORS: [&str; 6] = ["#EAF0FB", "#E7F4EF", "#F1ECFB", "#FBF1E6", "#FBEAEA", "#F1EFE8"];
/// Gabarit d'une carte et marges d'une zone (comme « Organiser en zones » côté web).
const CARD_W: f64 = 210.0;
const STEP: f64 = 260.0;
const PAD: f64 = 24.0;
const HEADER: f64 = 78.0;
const ZONE_H: f64 = 260.0;

/// Ajoute une chaîne de cartes reliées dans la zone du thème `theme` (son libellé, sans
/// tenir compte de la casse). La zone est créée sous le canevas avec un départ manuel si
/// elle n'existe pas ; sinon la chaîne continue après sa dernière carte et la zone s'élargit.
pub fn append_chain(doc: &Doc, beta: bool, palette: &Value, theme: &str, cards: Vec<(String, serde_json::Map<String, Value>)>) -> Result<Value, String> {
    let theme = theme.trim();
    if theme.is_empty() {
        return Err("Thème vide".into());
    }
    let [existing, zones, wires] = &read(doc);
    let new_id = |prefix: &str| format!("{prefix}{}", uuid::Uuid::new_v4().simple());
    let num = |v: &Value, k: &str| v[k].as_f64().unwrap_or(0.0);
    let mut changes = Vec::new();
    let add = |changes: &mut Vec<Change>, collection, id: &str, fields: BTreeMap<String, Value>| {
        changes.push(Change { collection, action: Action::Add, id: id.to_string(), fields });
    };

    let mut created = None; // index of the new zone's Add, to set its final width
    let zone = zones.values().find(|z| z["label"].as_str().is_some_and(|l| l.trim().eq_ignore_ascii_case(theme)));
    let (zone_id, zone_x, mut prev, mut x, y) = match zone {
        Some(z) => {
            let zone_id = z["id"].as_str().unwrap_or_default().to_string();
            let has_out: HashSet<&str> = wires.values().filter_map(|w| w["source"].as_str()).collect();
            let tail = existing
                .values()
                .filter(|c| c["zoneId"].as_str() == Some(zone_id.as_str()) && !has_out.contains(c["id"].as_str().unwrap_or("")))
                .max_by(|a, b| num(a, "x").total_cmp(&num(b, "x")))
                .ok_or("La zone du thème n'a pas de carte où continuer")?;
            (zone_id, num(z, "x"), tail["id"].as_str().unwrap_or_default().to_string(), num(tail, "x"), num(tail, "y"))
        }
        None => {
            // Sous tout le reste du canevas, pour ne rien recouvrir.
            let bottom = zones
                .values()
                .map(|z| num(z, "y") + num(z, "height"))
                .chain(existing.values().map(|c| num(c, "y") + 110.0))
                .fold(None, |m: Option<f64>, v| Some(m.map_or(v, |m| m.max(v))));
            let (x, y) = (0.0, bottom.map_or(0.0, |b| b + 80.0 + HEADER));
            let (zone_id, start) = (new_id("z"), new_id("c"));
            let color = THEME_COLORS[zones.len() % THEME_COLORS.len()];
            created = Some(changes.len());
            add(&mut changes, Collection::Zones, &zone_id, BTreeMap::from([
                ("label".into(), json!(theme)), ("color".into(), json!(color)),
                ("x".into(), json!(x - PAD)), ("y".into(), json!(y - HEADER)), ("width".into(), json!(CARD_W + 2.0 * PAD)), ("height".into(), json!(ZONE_H)),
            ]));
            add(&mut changes, Collection::Cards, &start, BTreeMap::from([
                ("kind".into(), json!("manual")), ("label".into(), json!("Départ manuel")), ("x".into(), json!(x)), ("y".into(), json!(y)), ("zoneId".into(), json!(zone_id)),
            ]));
            (zone_id, x - PAD, start, x, y)
        }
    };
    for (kind, config) in cards {
        let label = school_agent_core::catalog::find(&kind).map(|k| k.label).ok_or("Type de carte inconnu")?;
        let card = new_id("c");
        x += STEP;
        add(&mut changes, Collection::Cards, &card, BTreeMap::from([
            ("kind".into(), json!(kind)), ("label".into(), json!(label)), ("x".into(), json!(x)), ("y".into(), json!(y)),
            ("zoneId".into(), json!(zone_id)), ("config".into(), Value::Object(config)),
        ]));
        add(&mut changes, Collection::Wires, &new_id("w"), BTreeMap::from([
            ("source".into(), json!(prev)), ("sourcePort".into(), json!("out")), ("target".into(), json!(card)), ("targetPort".into(), json!("in")),
        ]));
        prev = card;
    }
    // La zone s'élargit jusqu'à sa dernière carte.
    let width = json!(x + CARD_W + PAD - zone_x);
    match created {
        Some(i) => {
            changes[i].fields.insert("width".into(), width);
        }
        None => changes.push(Change { collection: Collection::Zones, action: Action::Update, id: zone_id.clone(), fields: BTreeMap::from([("width".into(), width)]) }),
    }
    let mut result = apply(doc, Edit { project_id: String::new(), revision: revision(doc), dry_run: false, changes }, beta, false, palette)?;
    result["zone"] = json!(zone_id);
    Ok(result)
}

/// Hauteur d'une ligne de cartes dans une zone.
const ROW: f64 = 160.0;
const GAP: f64 = 100.0;
const CARD_H: f64 = 110.0;
/// Écart minimal entre deux zones.
const ROOM: f64 = 40.0;

#[derive(Clone, Copy)]
struct Area {
    x: f64,
    y: f64,
    w: f64,
    h: f64,
}

impl Area {
    fn hits(&self, o: &Area) -> bool {
        self.x < o.x + o.w + ROOM && o.x < self.x + self.w + ROOM && self.y < o.y + o.h + ROOM && o.y < self.y + self.h + ROOM
    }
    fn middle(&self) -> (f64, f64) {
        (self.x + self.w / 2.0, self.y + self.h / 2.0)
    }
}

/// Fait de la place autour de `anchor`, qui ne bouge pas : ce qui le touche s'écarte, du côté où il
/// est, et pousse à son tour ses voisins. Même règle dans l'éditeur : web/src/zones.ts, `makeRoom`.
fn make_room(anchor: Area, others: &BTreeMap<String, Area>) -> Vec<(String, (f64, f64))> {
    let (cx, cy) = anchor.middle();
    let away = |a: &Area| (a.middle().0 - cx).hypot(a.middle().1 - cy);
    let mut order: Vec<_> = others.iter().collect();
    order.sort_by(|a, b| away(a.1).total_cmp(&away(b.1)));
    let mut settled = vec![anchor];
    let mut moves = Vec::new();
    for (id, from) in order {
        let (right, below) = (from.middle().0 >= cx, from.middle().1 >= cy);
        let mut at = *from;
        while let Some(s) = settled.iter().find(|s| s.hits(&at)) {
            let dx = if right { s.x + s.w + ROOM - at.x } else { s.x - ROOM - at.w - at.x };
            let dy = if below { s.y + s.h + ROOM - at.y } else { s.y - ROOM - at.h - at.y };
            if dx.abs() <= dy.abs() { at.x += dx } else { at.y += dy }
        }
        settled.push(at);
        if (at.x, at.y) != (from.x, from.y) {
            moves.push((id.clone(), (at.x - from.x, at.y - from.y)));
        }
    }
    moves
}

/// Une zone où l'on pose des lignes de cartes, de haut en bas. Une nouvelle zone se place à droite
/// des autres : le flux se lit de gauche à droite.
struct Frame {
    id: String,
    x: f64,
    top: f64,
    width: f64,
    /// Bas de la zone avant l'ajout ; None pour une nouvelle zone.
    old_bottom: Option<f64>,
    next_row: f64,
    label: String,
}

impl Frame {
    fn existing(zone: &Value, cards: &Rows) -> Self {
        let num = |v: &Value, k: &str| v[k].as_f64().unwrap_or(0.0);
        let top = num(zone, "y");
        let lowest = cards.values().filter(|c| c["zoneId"] == zone["id"]).map(|c| num(c, "y")).fold(None, |m: Option<f64>, y| Some(m.map_or(y, |m| m.max(y))));
        Self {
            id: zone["id"].as_str().unwrap_or_default().into(),
            x: num(zone, "x"),
            top,
            width: num(zone, "width"),
            old_bottom: Some(top + num(zone, "height")),
            next_row: lowest.map_or(top + HEADER, |y| y + ROW),
            label: zone["label"].as_str().unwrap_or_default().into(),
        }
    }

    fn new(label: &str, x: f64, top: f64) -> Self {
        Self { id: format!("z{}", uuid::Uuid::new_v4().simple()), x, top, width: 0.0, old_bottom: None, next_row: top + HEADER, label: label.into() }
    }

    /// Réserve une ligne de `count` cartes et renvoie leurs positions.
    fn row(&mut self, count: usize) -> Vec<(f64, f64)> {
        let y = self.next_row;
        self.next_row += ROW;
        self.width = self.width.max(STEP * (count.max(1) - 1) as f64 + CARD_W + 2.0 * PAD);
        (0..count).map(|i| (self.x + PAD + STEP * i as f64, y)).collect()
    }

    fn bottom(&self) -> f64 {
        self.old_bottom.unwrap_or(0.0).max(self.next_row + PAD)
    }
}

/// Où poser un objectif : dans la zone de son thème, dans une zone donnée, ou dans une nouvelle zone
/// dont le coin est à cet endroit (l'objectif est lâché dans le vide).
#[derive(Clone, Copy)]
pub enum Place<'a> {
    Theme,
    Zone(&'a str),
    At(f64, f64),
}

/// Pose un objectif Minecraft prédéfini (school_agent_core::objectives) : une ligne « Condition
/// pas encore atteint ? » puis ses actions, à la place `place`. Il se branche à la suite du dernier objectif : sortie « non » de
/// sa Condition et fin de ses actions. Sans déclencheur sur le canevas, le cycle est d'abord créé :
/// Horaire chaque minute puis Observer, pour un plan qui tourne sans fin.
pub fn add_objective(doc: &Doc, beta: bool, palette: &Value, objective: &str, place: Place) -> Result<Value, String> {
    let o = school_agent_core::objectives::find(objective).ok_or("Objectif inconnu")?;
    let [cards, zones, wires] = &read(doc);
    let num = |v: &Value, k: &str| v[k].as_f64().unwrap_or(0.0);
    let new_id = |prefix: &str| format!("{prefix}{}", uuid::Uuid::new_v4().simple());
    let label = |kind: &str| school_agent_core::catalog::find(kind).map(|k| k.label).ok_or("Type de carte inconnu");
    let is_trigger = |c: &Value| school_agent_core::catalog::find(c["kind"].as_str().unwrap_or("")).is_some_and(|k| k.family == school_agent_core::CardFamily::Trigger);
    let mut changes = Vec::new();

    // Objectif prioritaire (une stratégie) : il s'insère juste après la tête du cycle, la carte que le
    // déclencheur lance. Les fils qui partaient de cette tête repartent de l'objectif.
    let head = o.first.then(|| wires.values().find(|w| cards.get(w["source"].as_str().unwrap_or("")).is_some_and(&is_trigger))).flatten().and_then(|w| w["target"].as_str()).map(|start| {
        // Après les stratégies déjà posées : la première posée reste la première à s'appliquer.
        let mut head = start.to_string();
        let mut seen = HashSet::from([head.clone()]);
        while let Some(next) = wires.values().filter(|w| w["source"] == json!(head)).filter_map(|w| w["target"].as_str()).find(|t| cards.get(*t).is_some_and(|c| c["kind"] == "mc_strategy")) {
            if !seen.insert(next.to_string()) {
                break;
            }
            head = next.to_string();
        }
        head
    });
    let mut detached: Vec<(String, String)> = Vec::new();
    if let Some(head) = &head {
        for (id, w) in wires.iter().filter(|(_, w)| w["source"] == json!(head) && w["sourcePort"] == "out") {
            changes.push(Change { collection: Collection::Wires, action: Action::Remove, id: id.clone(), fields: BTreeMap::new() });
            detached.push((w["target"].as_str().unwrap_or("").to_string(), w["targetPort"].as_str().unwrap_or("in").to_string()));
        }
    }

    // Zones où écrire : celle du cycle (s'il faut le créer), puis celle de l'objectif.
    let right = zones.values().map(|z| num(z, "x") + num(z, "width")).chain(cards.values().map(|c| num(c, "x") + CARD_W)).reduce(f64::max);
    let top = zones.values().map(|z| num(z, "y")).reduce(f64::min).unwrap_or(-HEADER);
    let by_label = |label: &str| zones.values().find(|z| z["label"].as_str() == Some(label));
    let mut frames: Vec<Frame> = Vec::new();
    let frame_for = |frames: &mut Vec<Frame>, label: &str, chosen: Option<&Value>| -> usize {
        let known = chosen.and_then(|z| z["id"].as_str());
        if let Some(i) = frames.iter().position(|f| known.map_or(f.label == label, |id| f.id == id)) {
            return i;
        }
        let edge = frames.iter().map(|f| f.x + f.width).chain(right).reduce(f64::max);
        frames.push(match chosen.or_else(|| by_label(label)) {
            Some(z) => Frame::existing(z, cards),
            None => Frame::new(label, edge.map_or(-PAD, |r| r + GAP), top),
        });
        frames.len() - 1
    };
    let chosen = match place {
        Place::Zone(id) => Some(zones.get(id).ok_or("Zone inconnue")?),
        Place::Theme | Place::At(..) => None,
    };
    if let Place::At(x, y) = place {
        // Le thème nomme la zone ; s'il en existe déjà une, l'objectif (« Outil : pioche… » donne « Outil »).
        let name = if by_label(o.theme).is_some() { o.label.split(" :").next().unwrap_or(o.label) } else { o.theme };
        frames.push(Frame::new(name, x, y));
    }
    // L'élève a choisi l'endroit : le cycle, s'il faut le créer, va au même endroit que l'objectif.
    let here = matches!(place, Place::At(..)).then_some(0);

    let mut add = |collection, id: &str, fields: BTreeMap<String, Value>| changes.push(Change { collection, action: Action::Add, id: id.to_string(), fields });
    let card = |kind: &str, label: &str, at: (f64, f64), zone: &str, config: Value| {
        BTreeMap::from([
            ("kind".into(), json!(kind)), ("label".into(), json!(label)), ("x".into(), json!(at.0)), ("y".into(), json!(at.1)), ("zoneId".into(), json!(zone)), ("config".into(), config),
        ])
    };
    let wire = |from: &(String, String), to: &str, port: &str| -> BTreeMap<String, Value> {
        BTreeMap::from([("source".into(), json!(from.0)), ("sourcePort".into(), json!(from.1)), ("target".into(), json!(to)), ("targetPort".into(), json!(port))])
    };

    // Sorties à relier au nouvel objectif.
    let previous: Vec<(String, String)> = if let Some(head) = &head {
        vec![(head.clone(), "out".to_string())]
    } else if !cards.values().any(is_trigger) {
        let i = here.unwrap_or_else(|| frame_for(&mut frames, school_agent_core::objectives::SAFETY, chosen));
        let at = frames[i].row(2);
        let (tick, look) = (new_id("c"), new_id("c"));
        add(Collection::Cards, &tick, card("schedule", &label("schedule")?, at[0], &frames[i].id, json!({ "frequence": "continu", "fuseau": "Europe/Paris" })));
        add(Collection::Cards, &look, card("mc_look_around", &label("mc_look_around")?, at[1], &frames[i].id, json!({})));
        add(Collection::Wires, &new_id("w"), wire(&(tick, "out".into()), &look, "in"));
        vec![(look, "out".into())]
    } else {
        chain_end(cards, wires, is_trigger)
    };

    let i = here.unwrap_or_else(|| frame_for(&mut frames, o.theme, chosen));
    let asks = !o.rule.is_empty();
    let at = frames[i].row(o.steps.len() + usize::from(asks));
    let zone = frames[i].id.clone();
    let mut last = previous;
    let mut done: Option<(String, String)> = None; // objectif déjà atteint : la suite du cycle
    let mut places = at.into_iter();
    if asks {
        let cond = new_id("c");
        add(Collection::Cards, &cond, card("condition", o.label, places.next().ok_or("Place absente")?, &zone, if o.grow.1 > 0 { json!({ "rule": o.rule, "grow": o.grow.0, "max": o.grow.1 }) } else { json!({ "rule": o.rule }) }));
        for from in &last {
            add(Collection::Wires, &new_id("w"), wire(from, &cond, "in"));
        }
        last = vec![(cond.clone(), "yes".into())];
        done = Some((cond, "no".into()));
    }
    let name = |kind: &str, config: &Value| school_agent_core::objectives::step_label(kind, config).map_or_else(|| label(kind).map(|l| l.to_string()), |l| Ok(l.to_string()));
    for ((kind, config), at) in o.steps.iter().zip(places) {
        let id = new_id("c");
        add(Collection::Cards, &id, card(kind, &name(kind, config)?, at, &zone, config.clone()));
        for from in &last {
            add(Collection::Wires, &new_id("w"), wire(from, &id, "in"));
        }
        last = vec![(id, "out".into())];
    }
    // Les outils de l'agent, sous lui.
    if let (false, Some((agent, _))) = (o.tools.is_empty(), last.first().cloned()) {
        for ((kind, config), at) in o.tools.iter().zip(frames[i].row(o.tools.len())) {
            let id = new_id("c");
            add(Collection::Cards, &id, card(kind, &name(kind, config)?, at, &zone, config.clone()));
            add(Collection::Wires, &new_id("w"), wire(&(id, "tool".into()), &agent, school_agent_core::wires::TOOLS_PORT));
        }
    }
    // Après l'objectif prioritaire, atteint ou non, le cycle reprend où il allait.
    for (target, port) in &detached {
        for from in done.iter().chain(&last) {
            add(Collection::Wires, &new_id("w"), wire(from, target, port));
        }
    }

    let mut resized = Vec::new();
    for f in &frames {
        let (width, height) = (json!(f.width), json!(f.bottom() - f.top));
        if f.old_bottom.is_none() {
            add(Collection::Zones, &f.id, BTreeMap::from([
                ("label".into(), json!(f.label)), ("color".into(), json!(THEME_COLORS[(zones.len() + frames.iter().position(|g| g.id == f.id).unwrap_or(0)) % THEME_COLORS.len()])),
                ("x".into(), json!(f.x)), ("y".into(), json!(f.top)), ("width".into(), width), ("height".into(), height),
            ]));
            continue;
        }
        resized.push(Change { collection: Collection::Zones, action: Action::Update, id: f.id.clone(), fields: BTreeMap::from([("width".into(), width), ("height".into(), height)]) });
    }
    // Ce qui gêne les zones écrites s'écarte, avec ses cartes. Le cadre choisi par l'élève passe en premier.
    let mut boxes: BTreeMap<String, Area> = zones.values().map(|z| (z, num(z, "width"), num(z, "height")))
        .chain(cards.values().filter(|c| c["zoneId"].as_str().unwrap_or("").is_empty()).map(|c| (c, CARD_W, CARD_H)))
        .map(|(v, w, h)| (v["id"].as_str().unwrap_or_default().to_string(), Area { x: num(v, "x"), y: num(v, "y"), w, h }))
        .filter(|(id, _)| frames.iter().all(|f| f.id != *id))
        .collect();
    let mut shifted: BTreeMap<String, (f64, f64)> = BTreeMap::new();
    for f in &frames {
        for (id, (dx, dy)) in make_room(Area { x: f.x, y: f.top, w: f.width, h: f.bottom() - f.top }, &boxes) {
            let (b, s) = (boxes.get_mut(&id).expect("boîte connue"), shifted.entry(id).or_default());
            (b.x, b.y) = (b.x + dx, b.y + dy);
            (s.0, s.1) = (s.0 + dx, s.1 + dy);
        }
    }
    for (rows, collection) in [(zones, Collection::Zones), (cards, Collection::Cards)] {
        for (id, v) in rows {
            let owner = v["zoneId"].as_str().filter(|z| !z.is_empty()).unwrap_or(id);
            let Some((dx, dy)) = shifted.get(owner) else { continue };
            resized.push(Change { collection, action: Action::Update, id: id.clone(), fields: BTreeMap::from([("x".into(), json!(num(v, "x") + dx)), ("y".into(), json!(num(v, "y") + dy))]) });
        }
    }
    changes.append(&mut resized);
    let mut result = apply(doc, Edit { project_id: String::new(), revision: revision(doc), dry_run: false, changes }, beta, false, palette)?;
    result["zone"] = json!(zone);
    Ok(result)
}

/// Fin du cycle, où brancher la suite : la Condition la plus éloignée du déclencheur dont la sortie
/// « non » est libre, avec les sorties libres de ses actions ; sans Condition, la dernière carte.
fn chain_end(cards: &Rows, wires: &Rows, is_trigger: impl Fn(&Value) -> bool) -> Vec<(String, String)> {
    let text = |v: &Value, k: &str| v[k].as_str().unwrap_or_default().to_string();
    let walk = |start: Vec<String>, from_port: Option<&str>| {
        let mut depth: BTreeMap<String, usize> = start.iter().map(|id| (id.clone(), 0)).collect();
        let mut queue: std::collections::VecDeque<String> = start.clone().into();
        while let Some(id) = queue.pop_front() {
            for w in wires.values().filter(|w| w["source"] == json!(id) && w["targetPort"] != school_agent_core::wires::TOOLS_PORT) {
                if from_port.is_some_and(|p| start.contains(&id) && w["sourcePort"] != p) {
                    continue;
                }
                let target = text(w, "target");
                if !depth.contains_key(&target) {
                    depth.insert(target.clone(), depth[&id] + 1);
                    queue.push_back(target);
                }
            }
        }
        depth
    };
    let used: HashSet<(String, String)> = wires.values().map(|w| (text(w, "source"), text(w, "sourcePort"))).collect();
    let open = |id: &str| -> Vec<(String, String)> {
        let kind = cards.get(id).map(|c| text(c, "kind")).unwrap_or_default();
        let outputs = school_agent_core::catalog::find(&kind).map(|k| k.outputs).unwrap_or_default();
        let ports = outputs.into_iter().filter(|p| p.port_type != PortType::Tool && !(kind == "condition" && p.id == "yes"));
        ports.map(|p| (id.to_string(), p.id)).filter(|p| !used.contains(p)).collect()
    };
    let depth = walk(cards.values().filter(|c| is_trigger(c)).map(|c| text(c, "id")).collect(), None);
    let furthest = |conditions: bool| depth.iter().filter(|(id, _)| !open(id).is_empty() && (!conditions || cards.get(*id).is_some_and(|c| c["kind"] == "condition"))).max_by_key(|(_, d)| **d).map(|(id, _)| id.clone());
    match furthest(true) {
        Some(cond) => walk(vec![cond], Some("yes")).keys().flat_map(|id| open(id)).collect(),
        None => furthest(false).map(|id| open(&id)).unwrap_or_default(),
    }
}

#[cfg(test)]
mod objective_tests {
    use super::*;

    fn palette() -> Value {
        json!({ "sources": [], "builtins": crate::environments::palette::builtins(false) })
    }

    #[test]
    fn the_first_objective_brings_its_cycle_and_the_next_ones_follow() {
        let doc = Doc::new();
        add_objective(&doc, false, &palette(), "wood", Place::Theme).unwrap();
        let [cards, zones, wires] = read(&doc);
        assert_eq!(zones.len(), 2, "départ + bois");
        assert!(cards.values().any(|c| c["kind"] == "schedule" && c["config"]["frequence"] == "continu"));
        let cond = cards.values().find(|c| c["kind"] == "condition").unwrap();
        assert_eq!(cond["config"]["rule"], "input.inventory.log < 8");
        let look = cards.values().find(|c| c["kind"] == "mc_look_around").unwrap();
        assert!(wires.values().any(|w| w["source"] == look["id"] && w["target"] == cond["id"]));

        add_objective(&doc, false, &palette(), "planks", Place::Theme).unwrap();
        let [cards, zones, wires] = read(&doc);
        assert_eq!(zones.len(), 2, "les planches rejoignent la zone Bois");
        let planks = cards.values().find(|c| c["config"]["rule"] == "input.inventory.planks < 8").unwrap();
        let dig = cards.values().find(|c| c["kind"] == "mc_dig_block").unwrap();
        let into = |source: &Value, port: &str| wires.values().any(|w| w["source"] == source["id"] && w["sourcePort"] == port && w["target"] == planks["id"]);
        assert!(into(cond, "no"), "objectif atteint : on passe au suivant");
        assert!(into(dig, "out"), "objectif rempli : on passe au suivant");
        assert_eq!(cards.values().filter(|c| c["kind"] == "schedule").count(), 1, "un seul cycle");
    }

    #[test]
    fn strategies_go_first_in_the_order_they_were_added() {
        let doc = Doc::new();
        for o in ["wood", "creeper", "zombies"] {
            add_objective(&doc, false, &palette(), o, Place::Theme).unwrap();
        }
        let [cards, zones, wires] = read(&doc);
        let look = cards.values().find(|c| c["kind"] == "mc_look_around").unwrap();
        let wood = cards.values().find(|c| c["config"]["rule"] == "input.inventory.log < 8").unwrap();
        let strategy = |label: &str| cards.values().find(|c| c["label"] == label).unwrap();
        let (creeper, zombies) = (strategy("Creeper : prendre ses distances"), strategy("Horde de zombies : pilier"));
        let wired = |a: &Value, port: &str, b: &Value| wires.values().any(|w| w["source"] == a["id"] && w["sourcePort"] == port && w["target"] == b["id"]);
        assert!(wired(look, "out", creeper) && wired(creeper, "out", zombies) && wired(zombies, "out", wood), "observer, stratégies, puis le bois");
        assert!(!wired(look, "out", wood) && !wired(creeper, "out", wood), "un seul chemin");
        assert!(zones.values().any(|z| z["label"] == "Stratégie"));

        // Un objectif ordinaire ajouté ensuite se branche toujours à la fin.
        add_objective(&doc, false, &palette(), "planks", Place::Theme).unwrap();
        let [cards, _, wires] = read(&doc);
        let planks = cards.values().find(|c| c["config"]["rule"] == "input.inventory.planks < 8").unwrap();
        assert!(wires.values().any(|w| w["source"] == wood["id"] && w["sourcePort"] == "no" && w["target"] == planks["id"]));
    }

    #[test]
    fn the_whole_defense_comes_in_one_go_and_the_plan_continues_after_it() {
        let doc = Doc::new();
        for o in ["defense", "wood"] {
            add_objective(&doc, false, &palette(), o, Place::Theme).unwrap();
        }
        let [cards, _, wires] = read(&doc);
        assert_eq!(cards.values().filter(|c| c["kind"] == "mc_strategy").count(), 8);
        let last = cards.values().find(|c| c["label"] == "Nuit loin de la maison : rentrer").unwrap();
        let wood = cards.values().find(|c| c["kind"] == "condition").unwrap();
        assert!(wires.values().any(|w| w["source"] == last["id"] && w["target"] == wood["id"]));
        assert!(crate::snapshot::ping(&crate::snapshot::canvas(&doc)).ok, "tout le plan répond");
    }

    #[test]
    fn the_strategist_gets_its_tools() {
        let doc = Doc::new();
        add_objective(&doc, false, &palette(), "strategist", Place::Theme).unwrap();
        let [cards, _, wires] = read(&doc);
        let agent = cards.values().find(|c| c["kind"] == "agent_goal").unwrap();
        let tools: HashSet<&str> = wires.values().filter(|w| w["target"] == agent["id"] && w["targetPort"] == school_agent_core::wires::TOOLS_PORT).map(|w| cards[w["source"].as_str().unwrap()]["kind"].as_str().unwrap()).collect();
        assert_eq!(tools, HashSet::from(["mc_fights", "mc_wiki", "mc_strategy"]));
    }

    #[test]
    fn a_whole_plan_reads_left_to_right_without_overlap() {
        let doc = Doc::new();
        for o in ["wood", "planks", "wooden_pickaxe", "stone", "home", "eat", "zombies"] {
            add_objective(&doc, false, &palette(), o, Place::Theme).unwrap();
        }
        let [cards, zones, _] = read(&doc);
        let n = |v: &Value, k: &str| v[k].as_f64().unwrap();
        let mut left_to_right: Vec<&Value> = zones.values().collect();
        left_to_right.sort_by(|a, b| n(a, "x").total_cmp(&n(b, "x")));
        assert_eq!(left_to_right.iter().map(|z| z["label"].as_str().unwrap()).collect::<Vec<_>>(), ["Départ et sécurité", "Bois", "Outils", "Maison", "Stratégie"]);
        assert!(left_to_right.windows(2).all(|z| n(z[0], "x") + n(z[0], "width") < n(z[1], "x")), "pas de chevauchement");
        for c in cards.values() {
            let z = zones.get(c["zoneId"].as_str().unwrap()).unwrap();
            assert!(n(c, "x") >= n(z, "x") && n(c, "x") + CARD_W <= n(z, "x") + n(z, "width") && n(c, "y") + 110.0 <= n(z, "y") + n(z, "height"), "{} sort de sa zone", c["label"]);
        }
        let spots: HashSet<String> = cards.values().map(|c| format!("{} {}", c["x"], c["y"])).collect();
        assert_eq!(spots.len(), cards.len(), "une place par carte");
    }

    #[test]
    fn an_objective_goes_where_the_student_says_and_pushes_down_what_is_below() {
        let doc = Doc::new();
        add_objective(&doc, false, &palette(), "wood", Place::Theme).unwrap();
        let wood = read(&doc)[1].values().find(|z| z["label"] == "Bois").unwrap().clone();
        let below = json!(wood["y"].as_f64().unwrap() + wood["height"].as_f64().unwrap() + 20.0);
        let mine = BTreeMap::from([("label".into(), json!("À moi")), ("x".into(), wood["x"].clone()), ("y".into(), below.clone()), ("width".into(), json!(400.0)), ("height".into(), json!(260.0)), ("color".into(), json!("#EAF0FB"))]);
        apply(&doc, Edit { project_id: String::new(), revision: revision(&doc), dry_run: false, changes: vec![Change { collection: Collection::Zones, action: Action::Add, id: "zmine".into(), fields: mine }] }, false, false, &palette()).unwrap();
        add_objective(&doc, false, &palette(), "home", Place::Zone(wood["id"].as_str().unwrap())).unwrap();
        let [cards, zones, _] = read(&doc);
        assert_eq!(cards.values().find(|c| c["kind"] == "mc_build_home").unwrap()["zoneId"], wood["id"]);
        assert_eq!(zones["zmine"]["y"].as_f64().unwrap(), wood["y"].as_f64().unwrap() + zones[wood["id"].as_str().unwrap()]["height"].as_f64().unwrap() + ROOM);
        assert!(add_objective(&doc, false, &palette(), "home", Place::Zone("nulle part")).is_err());
    }

    #[test]
    fn an_objective_dropped_in_the_void_makes_its_zone_right_there() {
        let doc = Doc::new();
        add_objective(&doc, false, &palette(), "wood", Place::At(700.0, 300.0)).unwrap();
        let [cards, zones, _] = read(&doc);
        assert_eq!(zones.len(), 1, "le cycle et l'objectif dans la même zone");
        let wood = zones.values().next().unwrap().clone();
        assert_eq!((wood["x"].as_f64(), wood["y"].as_f64()), (Some(700.0), Some(300.0)));
        assert!(cards.values().all(|c| c["zoneId"] == wood["id"]));

        add_objective(&doc, false, &palette(), "stone", Place::At(700.0, 1200.0)).unwrap();
        assert_eq!(read(&doc)[1].len(), 2);
    }

    #[test]
    fn a_zone_that_widens_pushes_its_right_neighbour() {
        let doc = Doc::new();
        let zone = |x: f64| BTreeMap::from([("label".into(), json!("Zone")), ("x".into(), json!(x)), ("y".into(), json!(0.0)), ("width".into(), json!(200.0)), ("height".into(), json!(260.0)), ("color".into(), json!("#EAF0FB"))]);
        let add = |id: &str, x: f64| Change { collection: Collection::Zones, action: Action::Add, id: id.into(), fields: zone(x) };
        apply(&doc, Edit { project_id: String::new(), revision: revision(&doc), dry_run: false, changes: vec![add("za", 0.0), add("zb", 240.0)] }, false, false, &palette()).unwrap();
        add_objective(&doc, false, &palette(), "wood", Place::Zone("za")).unwrap();
        let zones = &read(&doc)[1];
        assert_eq!(zones.len(), 2, "aucune zone en plus de celle choisie");
        let area = |id: &str| Area { x: zones[id]["x"].as_f64().unwrap(), y: zones[id]["y"].as_f64().unwrap(), w: zones[id]["width"].as_f64().unwrap(), h: zones[id]["height"].as_f64().unwrap() };
        assert_eq!((area("za").x, area("za").y), (0.0, 0.0), "la zone choisie ne bouge pas");
        assert!(!area("za").hits(&area("zb")), "sa voisine s'est écartée");
    }

    #[test]
    fn unknown_objectives_are_refused() {
        assert!(add_objective(&Doc::new(), false, &palette(), "diamond_armor", Place::Theme).is_err());
    }
}

#[cfg(test)]
mod chain_tests {
    use super::*;

    fn palette() -> Value {
        json!({ "sources": [], "builtins": crate::environments::palette::builtins(false) })
    }

    #[test]
    fn a_theme_gets_its_own_zone_with_a_wired_chain() {
        let doc = Doc::new();
        let dig = serde_json::Map::from_iter([("block".to_string(), json!("oak_log")), ("count".to_string(), json!(3))]);
        append_chain(&doc, false, &palette(), "Couper du bois", vec![("mc_dig_block".into(), dig), ("mc_inventory".into(), Default::default())]).unwrap();
        let [cards, zones, wires] = read(&doc);
        assert_eq!((cards.len(), zones.len(), wires.len()), (3, 1, 2), "départ manuel + 2 cartes, dans une zone");
        let zone = zones.values().next().unwrap();
        assert_eq!(zone["label"], "Couper du bois");
        assert!(cards.values().all(|c| c["zoneId"] == zone["id"]));
        let right = cards.values().map(|c| c["x"].as_f64().unwrap()).fold(0.0, f64::max);
        assert!(zone["x"].as_f64().unwrap() + zone["width"].as_f64().unwrap() >= right + CARD_W, "la zone contient sa dernière carte");
        assert_eq!(cards.values().find(|c| c["kind"] == "mc_dig_block").unwrap()["config"]["block"], "oak_log");
    }

    #[test]
    fn the_same_theme_continues_its_chain_and_a_new_theme_goes_below() {
        let doc = Doc::new();
        append_chain(&doc, false, &palette(), "Outils", vec![("mc_inventory".into(), Default::default())]).unwrap();
        append_chain(&doc, false, &palette(), "outils ", vec![("mc_eat".into(), Default::default())]).unwrap();
        let [cards, zones, wires] = read(&doc);
        assert_eq!((cards.len(), zones.len(), wires.len()), (3, 1, 2), "même zone, la chaîne continue");
        let inventory = cards.values().find(|c| c["kind"] == "mc_inventory").unwrap();
        let eat = cards.values().find(|c| c["kind"] == "mc_eat").unwrap();
        assert!(wires.values().any(|w| w["source"] == inventory["id"] && w["target"] == eat["id"]));

        append_chain(&doc, false, &palette(), "Abri", vec![("mc_look_around".into(), Default::default())]).unwrap();
        let [_, zones, _] = read(&doc);
        let mut zones: Vec<_> = zones.values().collect();
        zones.sort_by(|a, b| a["y"].as_f64().unwrap().total_cmp(&b["y"].as_f64().unwrap()));
        assert_eq!((zones[0]["label"].as_str(), zones[1]["label"].as_str()), (Some("Outils"), Some("Abri")));
        assert!(zones[1]["y"].as_f64().unwrap() >= zones[0]["y"].as_f64().unwrap() + zones[0]["height"].as_f64().unwrap(), "pas de chevauchement");
        assert_ne!(zones[0]["color"], zones[1]["color"]);
    }

    #[test]
    fn refuses_unknown_cards_and_empty_themes() {
        let doc = Doc::new();
        assert!(append_chain(&doc, false, &palette(), "Bois", vec![("mc_teleport".into(), Default::default())]).is_err());
        assert!(append_chain(&doc, false, &palette(), "  ", vec![("mc_eat".into(), Default::default())]).is_err());
    }
}
