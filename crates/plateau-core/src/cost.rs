use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::canvas::Canvas;
use crate::catalog::{self, CardKind, ConfigFieldKind};

/// Modèle de coût d'un type de carte. Les options de réglage (taille, modèle) s'y ajoutent.
#[derive(Debug, Clone, Copy, Default, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct CostModel {
    pub base_monthly_eur: f64,
    pub per_1k_runs_eur: f64,
    /// Prix au Go et par mois, appliqué au champ `gb` de la carte.
    pub per_gb_month_eur: f64,
}

/// Coût estimé du canevas, par carte, par zone et au total (en €/mois).
#[derive(Debug, Clone, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct CostEstimate {
    pub runs_per_month: f64,
    pub per_card: BTreeMap<String, f64>,
    pub per_zone: BTreeMap<String, f64>,
    pub total_monthly_eur: f64,
}

/// Coût mensuel d'une carte selon son type, ses réglages et le volume d'exécutions.
pub fn card_monthly_cost(kind: &CardKind, config: &BTreeMap<String, serde_json::Value>, runs_per_month: f64) -> f64 {
    let mut monthly = kind.cost.base_monthly_eur;
    let mut per_1k = kind.cost.per_1k_runs_eur;
    for f in &kind.config {
        let value = config.get(&f.key).unwrap_or(&f.default);
        match &f.kind {
            ConfigFieldKind::Select { options } => {
                if let Some(o) = options.iter().find(|o| Some(o.value.as_str()) == value.as_str()) {
                    monthly += o.monthly_eur.unwrap_or(0.0);
                    per_1k += o.per_1k_runs_eur.unwrap_or(0.0);
                }
            }
            ConfigFieldKind::Number if f.key == "gb" => {
                monthly += value.as_f64().unwrap_or(0.0) * kind.cost.per_gb_month_eur;
            }
            _ => {}
        }
    }
    monthly + per_1k * runs_per_month / 1000.0
}

/// Estime le coût mensuel d'un canevas entier.
pub fn estimate(canvas: &Canvas, runs_per_month: f64) -> CostEstimate {
    let mut out = CostEstimate { runs_per_month, ..Default::default() };
    for card in &canvas.cards {
        let Some(kind) = catalog::find(&card.kind) else { continue };
        let c = round2(card_monthly_cost(&kind, &card.config, runs_per_month));
        out.per_card.insert(card.id.clone(), c);
        if let Some(z) = &card.zone_id {
            *out.per_zone.entry(z.clone()).or_default() += c;
        }
        out.total_monthly_eur += c;
    }
    out.total_monthly_eur = round2(out.total_monthly_eur);
    for v in out.per_zone.values_mut() {
        *v = round2(*v);
    }
    out
}

fn round2(x: f64) -> f64 {
    (x * 100.0).round() / 100.0
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::canvas::CardInstance;
    use serde_json::json;

    fn card(id: &str, kind: &str, zone: Option<&str>, config: serde_json::Value) -> CardInstance {
        CardInstance {
            id: id.into(),
            kind: kind.into(),
            label: kind.into(),
            x: 0.0,
            y: 0.0,
            zone_id: zone.map(Into::into),
            config: serde_json::from_value(config).unwrap(),
        }
    }

    #[test]
    fn logic_cards_are_free() {
        let canvas = Canvas { cards: vec![card("a", "condition", Some("z"), json!({}))], ..Default::default() };
        assert_eq!(estimate(&canvas, 10_000.0).total_monthly_eur, 0.0);
    }
}
