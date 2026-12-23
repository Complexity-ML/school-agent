//! Ping du plan : part des déclencheurs, suit les fils, et chaque zone atteinte répond « pong ».
//! Une zone muette donne la carte où ça coupe : l'élève la voit sur le canevas, un agent la lit par
//! le MCP, corrige le fil et relance un ping.

use std::collections::BTreeSet;

use serde::Serialize;
use serde_json::{json, Value};

use crate::canvas::{Canvas, CardInstance};
use crate::wires::TOOLS_PORT;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ZonePong {
    pub zone_id: String,
    pub label: String,
    /// Toutes ses cartes sont atteintes.
    pub pong: bool,
    pub cards: usize,
    pub reached: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Ping {
    pub ok: bool,
    /// Zones dans l'ordre où le ping les atteint ; les muettes à la fin.
    pub zones: Vec<ZonePong>,
    /// Cartes sans aucun fil entrant : c'est là qu'il manque un branchement.
    pub cut: Vec<Value>,
    /// Dernières cartes atteintes, celles après lesquelles le plan s'arrête.
    pub stops_after: Vec<Value>,
    /// Le tout en une phrase ; vide si tout répond.
    pub alert: String,
}

fn named(c: &CardInstance) -> Value {
    json!({ "cardId": c.id, "label": c.label })
}

pub fn ping(canvas: &Canvas, is_trigger: impl Fn(&str) -> bool) -> Ping {
    let card = |id: &str| canvas.cards.iter().find(|c| c.id == id);
    let mut order: Vec<&str> = canvas.cards.iter().filter(|c| is_trigger(&c.kind)).map(|c| c.id.as_str()).collect();
    // Une zone à l'écoute d'un déclencheur démarre par sa carte de réception, sans fil.
    order.extend(canvas.zones.iter().filter(|z| z.listen_to.as_deref().is_some_and(|l| card(l).is_some())).filter_map(|z| z.entry_card.as_deref()));
    let mut seen: BTreeSet<&str> = order.iter().copied().collect();
    let mut next = 0;
    while let Some(&id) = order.get(next) {
        next += 1;
        for w in &canvas.wires {
            // Un outil ne se joue pas : il est atteint quand son agent l'est.
            let to = if w.target_port == TOOLS_PORT { (w.target == id).then_some(w.source.as_str()) } else { (w.source == id).then_some(w.target.as_str()) };
            if let Some(to) = to.filter(|to| card(to).is_some() && seen.insert(to)) {
                order.push(to);
            }
        }
    }
    let rank = |zone: &str| order.iter().position(|id| card(id).is_some_and(|c| c.zone_id.as_deref() == Some(zone))).unwrap_or(usize::MAX);
    let mut zones: Vec<ZonePong> = canvas
        .zones
        .iter()
        .map(|z| {
            let cards: Vec<_> = canvas.cards.iter().filter(|c| c.zone_id.as_deref() == Some(&z.id)).collect();
            let reached = cards.iter().filter(|c| seen.contains(c.id.as_str())).count();
            ZonePong { zone_id: z.id.clone(), label: z.label.clone(), pong: reached == cards.len(), cards: cards.len(), reached }
        })
        .collect();
    zones.sort_by_key(|z| rank(&z.zone_id));

    let missed: Vec<_> = canvas.cards.iter().filter(|c| !seen.contains(c.id.as_str())).collect();
    let cut: Vec<_> = missed.iter().copied().filter(|c| !canvas.wires.iter().any(|w| w.target == c.id || (w.source == c.id && w.target_port == TOOLS_PORT))).collect();
    let stops: Vec<_> = order.iter().filter(|id| !canvas.wires.iter().any(|w| w.source == **id)).filter_map(|id| card(id)).collect();
    let quote = |list: &[&CardInstance]| list.iter().map(|c| format!("« {} »", c.label)).collect::<Vec<_>>().join(", ");
    let alert = match missed.len() {
        0 => String::new(),
        n => format!("Plan coupé : {n} carte{} jamais jouée{}. Fil manquant vers {}", if n > 1 { "s" } else { "" }, if n > 1 { "s" } else { "" }, quote(&cut)),
    };
    Ping { ok: missed.is_empty(), zones, cut: cut.iter().map(|c| named(c)).collect(), stops_after: stops.iter().map(|c| named(c)).collect(), alert }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::canvas::{Wire, Zone};

    fn canvas(wires: &[(&str, &str, &str)]) -> Canvas {
        let card = |id: &str, zone: &str| CardInstance { id: id.into(), kind: if id == "tick" { "schedule" } else { "mc_eat" }.into(), label: id.into(), x: 0.0, y: 0.0, zone_id: Some(zone.into()), config: Default::default() };
        let zone = |id: &str| Zone { id: id.into(), label: id.into(), x: 0.0, y: 0.0, width: 0.0, height: 0.0, color: String::new(), paused: None, listen_to: None, entry_card: None, event_rule: None, monthly_alert: None };
        Canvas {
            cards: vec![card("dig", "bois"), card("tick", "depart"), card("look", "depart"), card("hide", "depart"), card("tool", "bois")],
            zones: vec![zone("bois"), zone("depart")],
            wires: wires.iter().map(|(s, t, p)| Wire { id: format!("{s}{t}"), source: (*s).into(), source_port: "out".into(), target: (*t).into(), target_port: (*p).into() }).collect(),
            ..Default::default()
        }
    }

    #[test]
    fn every_zone_answers_in_the_order_of_the_plan() {
        let p = ping(&canvas(&[("tick", "look", "in"), ("look", "hide", "in"), ("hide", "dig", "in"), ("tool", "dig", TOOLS_PORT)]), |k| k == "schedule");
        assert!(p.ok && p.alert.is_empty(), "{}", p.alert);
        assert_eq!(p.zones.iter().map(|z| z.label.as_str()).collect::<Vec<_>>(), ["depart", "bois"]);
        assert_eq!(p.stops_after[0]["label"], "dig");
    }

    #[test]
    fn a_missing_wire_says_where_it_is_cut() {
        let p = ping(&canvas(&[("tick", "look", "in"), ("hide", "dig", "in"), ("tool", "dig", TOOLS_PORT)]), |k| k == "schedule");
        assert!(!p.ok);
        assert_eq!(p.cut, [json!({ "cardId": "hide", "label": "hide" })]);
        assert_eq!(p.stops_after, [json!({ "cardId": "look", "label": "look" })]);
        assert_eq!(p.zones.iter().map(|z| (z.pong, z.reached)).collect::<Vec<_>>(), [(false, 2), (false, 0)]);
        assert_eq!(p.alert, "Plan coupé : 3 cartes jamais jouées. Fil manquant vers « hide »");
    }
}
