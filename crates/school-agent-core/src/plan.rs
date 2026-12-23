//! Plan d'exécution : à partir d'une carte déclencheur, les cartes atteignables dans
//! l'ordre topologique, et les segments encadrés par une carte Bornes.

use std::collections::{BTreeMap, BTreeSet, VecDeque};

use serde::{Deserialize, Serialize};

use serde_json::json;

use crate::canvas::{Canvas, CardInstance, Wire};
use crate::wires::TOOLS_PORT;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Plan {
    pub trigger: String,
    /// Cartes atteignables depuis le déclencheur, en ordre topologique.
    pub steps: Vec<CardInstance>,
    /// Fils entre ces cartes.
    pub wires: Vec<Wire>,
}

#[derive(Debug)]
pub enum PlanError {
    UnknownTrigger,
    NotATrigger,
    Cycle,
}

impl std::error::Error for PlanError {}

impl std::fmt::Display for PlanError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(match self {
            PlanError::UnknownTrigger => "carte de départ introuvable",
            PlanError::NotATrigger => "le flux doit partir d'une carte sans entrée (déclencheur)",
            PlanError::Cycle => "le flux contient une boucle de fils : impossible de l'exécuter",
        })
    }
}

impl Plan {
    pub fn card(&self, id: &str) -> Option<&CardInstance> {
        self.steps.iter().find(|c| c.id == id)
    }

    pub fn incoming<'a>(&'a self, id: &'a str) -> impl Iterator<Item = &'a Wire> + 'a {
        self.wires.iter().filter(move |w| w.target == id)
    }

    pub fn outgoing<'a>(&'a self, id: &'a str) -> impl Iterator<Item = &'a Wire> + 'a {
        self.wires.iter().filter(move |w| w.source == id)
    }

    /// Cartes encadrées par une carte Bornes : tout ce qui suit `bounds` jusqu'aux cartes de
    /// vérification incluses. Renvoie (segment dans l'ordre du plan, vérifications).
    pub fn bounded_segment(&self, bounds: &str, is_verify: impl Fn(&CardInstance) -> bool) -> (Vec<String>, Vec<String>) {
        let mut seen = BTreeSet::new();
        let mut verifies = BTreeSet::new();
        let mut queue: VecDeque<String> = self.outgoing(bounds).map(|w| w.target.clone()).collect();
        while let Some(id) = queue.pop_front() {
            if !seen.insert(id.clone()) {
                continue;
            }
            let Some(card) = self.card(&id) else { continue };
            if is_verify(card) {
                verifies.insert(id);
                continue;
            }
            queue.extend(self.outgoing(&id).map(|w| w.target.clone()));
        }
        let order: Vec<String> = self.steps.iter().map(|c| c.id.clone()).filter(|id| seen.contains(id)).collect();
        let v = order.iter().filter(|id| verifies.contains(*id)).cloned().collect();
        (order, v)
    }
}

/// Construit le plan d'exécution depuis une carte sans entrée. Un fil d'outil n'est pas une étape :
/// la carte branchée n'est pas exécutée, elle est rangée dans `config.tools` de l'agent.
pub fn build_plan(canvas: &Canvas, trigger: &str, has_inputs: impl Fn(&str) -> bool) -> Result<Plan, PlanError> {
    let start = canvas.cards.iter().find(|c| c.id == trigger).ok_or(PlanError::UnknownTrigger)?;
    if has_inputs(&start.kind) {
        return Err(PlanError::NotATrigger);
    }
    let (tools, flow): (Vec<&Wire>, Vec<&Wire>) = canvas.wires.iter().partition(|w| w.target_port == TOOLS_PORT);
    // Cartes atteignables.
    let mut reach = BTreeSet::new();
    let mut queue = VecDeque::from([trigger.to_string()]);
    while let Some(id) = queue.pop_front() {
        if reach.insert(id.clone()) {
            for w in flow.iter().filter(|w| w.source == id) {
                queue.push_back(w.target.clone());
            }
        }
    }
    let wires: Vec<Wire> = flow
        .into_iter()
        .filter(|w| reach.contains(&w.source) && reach.contains(&w.target))
        .cloned()
        .collect();
    // Tri topologique (Kahn), déterministe grâce aux BTreeMap.
    let mut indeg: BTreeMap<&str, usize> = reach.iter().map(|id| (id.as_str(), 0)).collect();
    for w in &wires {
        *indeg.get_mut(w.target.as_str()).unwrap() += 1;
    }
    let mut ready: VecDeque<&str> = indeg.iter().filter(|(_, d)| **d == 0).map(|(id, _)| *id).collect();
    let mut order = Vec::new();
    while let Some(id) = ready.pop_front() {
        order.push(id.to_string());
        for w in wires.iter().filter(|w| w.source == id) {
            let d = indeg.get_mut(w.target.as_str()).unwrap();
            *d -= 1;
            if *d == 0 {
                ready.push_back(w.target.as_str());
            }
        }
    }
    if order.len() != reach.len() {
        return Err(PlanError::Cycle);
    }
    let steps = order
        .iter()
        .filter_map(|id| canvas.cards.iter().find(|c| &c.id == id).cloned())
        .map(|mut card| {
            let equipped: Vec<_> = tools
                .iter()
                .filter(|w| w.target == card.id)
                .filter_map(|w| canvas.cards.iter().find(|c| c.id == w.source))
                .map(|c| json!({ "kind": c.kind, "config": c.config }))
                .collect();
            if !equipped.is_empty() {
                card.config.insert("tools".into(), json!(equipped));
            }
            card
        })
        .collect();
    Ok(Plan { trigger: trigger.into(), steps, wires })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn card(id: &str, kind: &str) -> CardInstance {
        CardInstance { id: id.into(), kind: kind.into(), label: id.into(), x: 0.0, y: 0.0, zone_id: None, config: Default::default() }
    }
    fn wire(s: &str, t: &str) -> Wire {
        Wire { id: format!("{s}-{t}"), source: s.into(), source_port: "out".into(), target: t.into(), target_port: "in".into() }
    }
    fn has_inputs(kind: &str) -> bool {
        kind != "schedule"
    }

    #[test]
    fn orders_reachable_cards() {
        let canvas = Canvas {
            cards: vec![card("d", "x"), card("a", "schedule"), card("c", "x"), card("b", "x"), card("lost", "x")],
            wires: vec![wire("a", "b"), wire("b", "c"), wire("a", "c"), wire("c", "d")],
            zones: vec![],
        };
        let p = build_plan(&canvas, "a", has_inputs).unwrap();
        let ids: Vec<_> = p.steps.iter().map(|c| c.id.as_str()).collect();
        assert_eq!(ids, ["a", "b", "c", "d"]);
        assert_eq!(p.wires.len(), 4);
    }

    #[test]
    fn a_tool_wire_equips_the_agent_and_never_runs_the_card() {
        let mut dig = card("dig", "mc_dig_block");
        dig.config.insert("block".into(), json!("stone"));
        let tool = |s: &str, t: &str| Wire { source_port: "tool".into(), target_port: TOOLS_PORT.into(), ..wire(s, t) };
        let canvas = Canvas {
            cards: vec![card("a", "schedule"), card("look", "x"), card("agent", "agent_goal"), dig],
            // « look » est à la fois une étape du flux et un outil : son fil d'outil n'enchaîne rien.
            wires: vec![wire("a", "look"), wire("a", "agent"), tool("dig", "agent"), tool("look", "agent")],
            zones: vec![],
        };
        let p = build_plan(&canvas, "a", has_inputs).unwrap();
        let mut ids: Vec<_> = p.steps.iter().map(|c| c.id.as_str()).collect();
        ids.sort();
        assert_eq!(ids, ["a", "agent", "look"], "la carte outil ne s'exécute pas");
        assert_eq!(p.wires.len(), 2);
        let tools = &p.card("agent").unwrap().config["tools"];
        assert_eq!(tools[0], json!({ "kind": "mc_dig_block", "config": { "block": "stone" } }));
        assert_eq!(tools[1]["kind"], "x");
    }

    #[test]
    fn rejects_cycles_and_non_triggers() {
        let canvas = Canvas {
            cards: vec![card("a", "schedule"), card("b", "x"), card("c", "x")],
            wires: vec![wire("a", "b"), wire("b", "c"), wire("c", "b")],
            zones: vec![],
        };
        assert!(matches!(build_plan(&canvas, "a", has_inputs), Err(PlanError::Cycle)));
        assert!(matches!(build_plan(&canvas, "b", has_inputs), Err(PlanError::NotATrigger)));
    }

    #[test]
    fn finds_bounded_segment() {
        let canvas = Canvas {
            cards: vec![card("t", "schedule"), card("b", "bounds"), card("del", "x"), card("v", "verify"), card("report", "x")],
            wires: vec![wire("t", "b"), wire("b", "del"), wire("del", "v"), wire("v", "report")],
            zones: vec![],
        };
        let p = build_plan(&canvas, "t", has_inputs).unwrap();
        let (seg, v) = p.bounded_segment("b", |c| c.kind == "verify");
        assert_eq!(seg, ["del", "v"]);
        assert_eq!(v, ["v"]);
    }
}
