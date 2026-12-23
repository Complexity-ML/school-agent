//! Quota qui grandit : une Condition « input.… < N » atteinte vise plus haut au cycle suivant, jusqu'à
//! son maximum. Tout se lit sur la carte : la règle, le libellé et le nombre de blocs par passage changent.

use school_agent_core::canvas::{Canvas, CardInstance};
use serde_json::{json, Value};

const PER_PASS: u64 = 16; // ce qu'une carte Miner accepte en une fois

fn number(card: &CardInstance, key: &str) -> u64 {
    let v = card.config.get(key);
    v.and_then(Value::as_u64).or_else(|| v?.as_str()?.trim().parse().ok()).unwrap_or(0)
}

/// Remplace le nombre `old`, seul, dans un libellé : « Pierre : 8 » mais pas « 18 ».
fn swap(text: &str, old: u64, new: u64) -> String {
    let (old, mut out, mut digits) = (old.to_string(), String::new(), String::new());
    for c in text.chars().chain(std::iter::once('\0')) {
        if c.is_ascii_digit() {
            digits.push(c);
            continue;
        }
        if digits == old { out.push_str(&new.to_string()) } else { out.push_str(&digits) }
        digits.clear();
        if c != '\0' { out.push(c) }
    }
    out
}

/// Les cartes à réécrire quand le quota de `id` vient d'être atteint. Vide : rien à augmenter.
pub fn raise(canvas: &Canvas, id: &str) -> Vec<CardInstance> {
    let Some(card) = canvas.cards.iter().find(|c| c.id == id && c.kind == "condition") else { return vec![] };
    let rule = card.config.get("rule").and_then(Value::as_str).unwrap_or("");
    let Some((path, goal)) = rule.split_once('<') else { return vec![] };
    let Ok(old) = goal.trim().parse::<u64>() else { return vec![] };
    let new = (old + number(card, "grow")).min(number(card, "max"));
    if old == 0 || new <= old || path.contains(" and ") { return vec![] }
    let mut raised = card.clone();
    raised.label = swap(&card.label, old, new);
    raised.config.insert("rule".into(), json!(format!("{} < {new}", path.trim())));
    // Ce que la carte Miner rapporte par passage suit, sinon il faudrait toujours plus de tours.
    let digs = canvas.wires.iter().filter(|w| w.source == id && w.source_port == "yes");
    let digs = digs.filter_map(|w| canvas.cards.iter().find(|c| c.id == w.target && c.kind == "mc_dig_block"));
    let mut out = vec![raised];
    for dig in digs {
        let count = number(dig, "count").max(1);
        let more = (count * new).div_ceil(old).min(PER_PASS).max(count);
        let mut dig = dig.clone();
        dig.config.insert("count".into(), json!(more));
        out.push(dig);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn canvas(max: u64, rule: &str) -> Canvas {
        serde_json::from_value(json!({
            "cards": [
                { "id": "q", "kind": "condition", "label": "Pierre : 8", "x": 0.0, "y": 0.0, "config": { "rule": rule, "grow": 8, "max": max } },
                { "id": "d", "kind": "mc_dig_block", "label": "Miner", "x": 0.0, "y": 0.0, "config": { "block": "stone", "count": 4 } },
            ],
            "wires": [{ "id": "w", "source": "q", "sourcePort": "yes", "target": "d", "targetPort": "in" }],
            "zones": [],
        })).unwrap()
    }

    #[test]
    fn a_reached_quota_aims_higher_up_to_its_maximum() {
        let out = raise(&canvas(32, "input.inventory.cobblestone < 8"), "q");
        assert_eq!(out[0].label, "Pierre : 16");
        assert_eq!(out[0].config["rule"], "input.inventory.cobblestone < 16");
        assert_eq!(out[1].config["count"], 8);
        assert_eq!(raise(&canvas(12, "input.inventory.cobblestone < 8"), "q")[0].label, "Pierre : 12");
    }

    #[test]
    fn nothing_grows_without_a_maximum_or_a_simple_quota() {
        assert!(raise(&canvas(0, "input.inventory.cobblestone < 8"), "q").is_empty());
        assert!(raise(&canvas(8, "input.inventory.cobblestone < 8"), "q").is_empty());
        assert!(raise(&canvas(32, "input.inventory.bow < 1 and input.inventory.string < 3"), "q").is_empty());
        assert_eq!(swap("18 bûches, 8 pierres", 8, 16), "18 bûches, 16 pierres");
    }
}
