//! Les règles de zone sont figées dans le plan au départ d'une exécution.
use school_agent_core::{catalog, wires::TOOLS_PORT, Canvas, CardFamily, Plan, PortType, Wire};
use serde_json::Value;
use std::collections::BTreeSet;

pub fn build(canvas: &Canvas, trigger: &str, payload: &Value) -> Result<Plan, String> {
    let source = canvas
        .cards
        .iter()
        .find(|c| c.id == trigger)
        .ok_or("Déclencheur introuvable")?;
    let kind = catalog::find(&source.kind)
        .filter(|k| k.family == CardFamily::Trigger)
        .ok_or("Choisissez un déclencheur du canevas")?;
    let mut graph = canvas.clone();
    let mut suspended = BTreeSet::new();
    for zone in &canvas.zones {
        let member =
            |c: &school_agent_core::CardInstance| c.zone_id.as_deref() == Some(zone.id.as_str());
        if zone.paused == Some(true) {
            if member(source) {
                return Err(format!("La zone « {} » est en pause", zone.label));
            }
            suspended.extend(
                canvas
                    .cards
                    .iter()
                    .filter(|c| member(c))
                    .map(|c| c.id.clone()),
            );
            continue;
        }
        if zone.listen_to.as_deref() != Some(trigger) {
            continue;
        }
        let Some(entry) = zone.entry_card.as_deref().filter(|s| !s.is_empty()) else {
            continue;
        };
        let target = canvas
            .cards
            .iter()
            .find(|c| c.id == entry && member(c))
            .ok_or_else(|| format!("{} : choisissez une entrée dans cette zone", zone.label))?;
        let port = catalog::find(&target.kind)
            .and_then(|k| {
                k.inputs
                    .into_iter()
                    .find(|p| p.port_type == PortType::Event)
            })
            .ok_or_else(|| format!("{} : une entrée Événement est requise", zone.label))?;
        if canvas.wires.iter().any(|w| w.target == entry && w.target_port != TOOLS_PORT) {
            return Err(format!(
                "{} : l’entrée de zone a déjà un fil. Choisissez une carte libre.",
                zone.label
            ));
        }
        if let Some(rule) = zone
            .event_rule
            .as_deref()
            .map(str::trim)
            .filter(|r| !r.is_empty())
        {
            if !super::cards::eval_rule(rule, payload)
                .map_err(|e| format!("{} : {e}", zone.label))?
            {
                continue;
            }
        }
        graph.wires.push(Wire {
            id: format!("listen:{}", zone.id),
            source: trigger.into(),
            source_port: kind.outputs[0].id.clone(),
            target: entry.into(),
            target_port: port.id,
        });
    }
    let build_plan =
        |c: &Canvas| school_agent_core::build_plan(c, trigger, |_| false).map_err(|e| e.to_string());
    if !suspended.is_empty() {
        // Ne pas laisser une commande bornée agir sans sa vérification.
        let original = build_plan(&graph)?;
        for bounds in original
            .steps
            .iter()
            .filter(|s| s.kind == "bounds" && !suspended.contains(&s.id))
        {
            let (segment, _) = original.bounded_segment(&bounds.id, |c| c.kind == "verify");
            if segment.iter().any(|id| suspended.contains(id)) {
                return Err("Une zone du contrôle par paliers est en pause. Reprenez-la avant de lancer ce flux.".into());
            }
        }
        graph
            .wires
            .retain(|w| !suspended.contains(&w.source) && !suspended.contains(&w.target));
    }
    let plan = build_plan(&graph)?;
    Ok(plan)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    fn example() -> Canvas {
        serde_json::from_value(json!({
            "cards":[{"id":"f","kind":"manual","label":"Départ","x":0,"y":0},
                {"id":"a","kind":"wait","label":"Attente","zoneId":"z","x":5,"y":0}],
            "zones":[{"id":"z","label":"SAV","x":0,"y":0,"width":200,"height":200,"color":"white",
                "listenTo":"f","entryCard":"a","eventRule":"input.total >= 50"}],
            "wires":[]
        })).unwrap()
    }
    #[test]
    fn dispatch_and_pause() {
        let mut c = example();
        let data = json!({"total":65});
        let p = build(&c, "f", &data).unwrap();
        assert_eq!(p.steps.len(), 2);
        assert!(c.wires.is_empty());
        assert_eq!(build(&c, "f", &json!({"total":15})).unwrap().steps.len(), 1);
        c.zones[0].paused = Some(true);
        assert_eq!(build(&c, "f", &data).unwrap().steps.len(), 1);
        c.cards[0].zone_id = Some("z".into());
        assert!(build(&c, "f", &data).is_err());
    }
    #[test]
    fn respects_manual_wiring() {
        let mut c = example();
        c.wires = build(&c, "f", &json!({"total":55})).unwrap().wires;
        assert!(build(&c, "f", &json!({"total":55})).is_err());
        c.zones[0].listen_to = None;
        assert_eq!(build(&c, "f", &json!({})).unwrap().steps.len(), 2);
        c.zones[0].paused = Some(true);
        assert_eq!(build(&c, "f", &json!({})).unwrap().steps.len(), 1);
    }
}
