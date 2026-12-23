//! Automatisation bornée (bêta) : des paliers fixes qui s'élargissent avec les succès,
//! et un incident qui fait redescendre ou repasser en validation humaine.
//!
//! Tout est pur et déterministe : le workflow Temporal s'en sert directement.

use serde::{Deserialize, Serialize};
use serde_json::Value;
use ts_rs::TS;

/// Taille d'un palier : un nombre d'éléments, ou tous ceux qui restent.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "type", content = "n", rename_all = "snake_case")]
#[ts(export)]
pub enum Tier {
    Count(u32),
    All,
}

impl Tier {
    pub fn label(self) -> String {
        match self {
            Tier::Count(n) => n.to_string(),
            Tier::All => "tous".into(),
        }
    }
}

/// Ce qui se passe après un incident.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum OnIncident {
    /// Redescendre d'un palier (et demander une validation si on est déjà au premier).
    Demote,
    /// Repasser en validation humaine avant la prochaine séquence.
    HumanApproval,
}

/// Réglages d'une carte Bornes.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct BoundsPolicy {
    pub tiers: Vec<Tier>,
    /// Nombre de séquences réussies d'affilée pour monter d'un palier.
    pub promote_after: u32,
    /// Temps d'observation entre deux séquences, en secondes.
    pub observe_secs: u32,
    pub on_incident: OnIncident,
}

impl Default for BoundsPolicy {
    fn default() -> Self {
        Self { tiers: vec![Tier::Count(1), Tier::Count(10), Tier::All], promote_after: 2, observe_secs: 3, on_incident: OnIncident::Demote }
    }
}

impl BoundsPolicy {
    /// Lit les réglages d'une carte : `tiers` = « 1, 10, tous », `promote_after`, `observe_secs`, `on_incident`.
    pub fn from_config(config: &std::collections::BTreeMap<String, Value>) -> Self {
        let d = Self::default();
        let tiers = config
            .get("tiers")
            .and_then(Value::as_str)
            .map(parse_tiers)
            .filter(|t| !t.is_empty())
            .unwrap_or(d.tiers);
        let num = |k: &str, def: u32| config.get(k).and_then(Value::as_f64).map(|x| x.max(0.0) as u32).unwrap_or(def);
        let on_incident = match config.get("on_incident").and_then(Value::as_str) {
            Some("human_approval") => OnIncident::HumanApproval,
            _ => OnIncident::Demote,
        };
        Self {
            tiers,
            promote_after: num("promote_after", d.promote_after).max(1),
            observe_secs: num("observe_secs", d.observe_secs).min(3600),
            on_incident,
        }
    }
}

/// « 1, 10, tous » → [1, 10, Tous]. Les valeurs invalides sont ignorées.
pub fn parse_tiers(s: &str) -> Vec<Tier> {
    s.split([',', ';', '→', '>'])
        .map(str::trim)
        .filter(|p| !p.is_empty())
        .filter_map(|p| match p.to_lowercase().as_str() {
            "tous" | "tout" | "all" | "*" => Some(Tier::All),
            n => n.parse::<u32>().ok().filter(|n| *n > 0).map(Tier::Count),
        })
        .collect()
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum BoundsEventKind {
    Success,
    Promoted,
    Incident,
    Demoted,
    HumanRequired,
    HumanApproved,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct BoundsEvent {
    pub kind: BoundsEventKind,
    /// Palier après l'événement (index dans `tiers`).
    pub tier: u32,
    pub note: String,
}

/// État persistant d'une carte Bornes : palier courant et compteur de confiance.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct BoundsState {
    /// Index du palier courant dans `policy.tiers`.
    pub tier: u32,
    /// Succès d'affilée depuis la dernière montée ou le dernier incident.
    pub streak: u32,
    /// Compteur de confiance : séquences réussies au total.
    pub confidence: u32,
    pub incidents: u32,
    /// La prochaine séquence attend une validation humaine.
    pub needs_approval: bool,
    /// Historique récent (les 30 derniers événements).
    pub history: Vec<BoundsEvent>,
}

/// Décision après un incident.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum IncidentAction {
    Demoted { to: u32 },
    HumanRequired,
}

impl BoundsState {
    fn push(&mut self, kind: BoundsEventKind, note: impl Into<String>) {
        self.history.push(BoundsEvent { kind, tier: self.tier, note: note.into() });
        let excess = self.history.len().saturating_sub(30);
        self.history.drain(..excess);
    }

    fn clamp(&mut self, policy: &BoundsPolicy) {
        let max = policy.tiers.len().saturating_sub(1) as u32;
        self.tier = self.tier.min(max);
    }

    /// Nombre d'éléments à traiter dans la prochaine séquence.
    pub fn batch_size(&self, policy: &BoundsPolicy, remaining: usize) -> usize {
        match policy.tiers.get(self.tier as usize).copied().unwrap_or(Tier::Count(1)) {
            Tier::Count(n) => (n as usize).min(remaining),
            Tier::All => remaining,
        }
    }

    pub fn tier_label(&self, policy: &BoundsPolicy) -> String {
        policy.tiers.get(self.tier as usize).map(|t| t.label()).unwrap_or_else(|| "?".into())
    }

    /// Une séquence s'est bien passée. Renvoie `true` si le flux monte d'un palier.
    pub fn record_success(&mut self, policy: &BoundsPolicy, note: impl Into<String>) -> bool {
        self.clamp(policy);
        self.streak += 1;
        self.confidence += 1;
        self.push(BoundsEventKind::Success, note);
        let last = policy.tiers.len().saturating_sub(1) as u32;
        if self.streak >= policy.promote_after && self.tier < last {
            self.tier += 1;
            self.streak = 0;
            let label = self.tier_label(policy);
            self.push(BoundsEventKind::Promoted, format!("Palier suivant : {label}"));
            return true;
        }
        false
    }

    /// Un incident : on redescend d'un palier, ou on repasse en validation humaine.
    pub fn record_incident(&mut self, policy: &BoundsPolicy, reason: impl Into<String>) -> IncidentAction {
        self.clamp(policy);
        self.incidents += 1;
        self.streak = 0;
        self.push(BoundsEventKind::Incident, reason);
        if policy.on_incident == OnIncident::Demote && self.tier > 0 {
            self.tier -= 1;
            let label = self.tier_label(policy);
            self.push(BoundsEventKind::Demoted, format!("Retour au palier {label}"));
            IncidentAction::Demoted { to: self.tier }
        } else {
            self.tier = 0;
            self.needs_approval = true;
            self.push(BoundsEventKind::HumanRequired, "Validation humaine requise avant la suite");
            IncidentAction::HumanRequired
        }
    }

    pub fn record_approval(&mut self, by: impl Into<String>) {
        self.needs_approval = false;
        self.push(BoundsEventKind::HumanApproved, by);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_tiers() {
        assert_eq!(parse_tiers("1, 10, tous"), vec![Tier::Count(1), Tier::Count(10), Tier::All]);
        assert_eq!(parse_tiers("5 → 50 → all"), vec![Tier::Count(5), Tier::Count(50), Tier::All]);
        assert_eq!(parse_tiers("0, x, 3"), vec![Tier::Count(3)]);
    }

    #[test]
    fn climbs_then_demotes_on_incident() {
        let p = BoundsPolicy::default(); // 1, 10, tous ; monte après 2 succès
        let mut s = BoundsState::default();
        assert_eq!(s.batch_size(&p, 100), 1);
        assert!(!s.record_success(&p, "ok"));
        assert!(s.record_success(&p, "ok"));
        assert_eq!(s.batch_size(&p, 100), 10);
        s.record_success(&p, "ok");
        s.record_success(&p, "ok");
        assert_eq!(s.batch_size(&p, 77), 77);
        assert_eq!(s.confidence, 4);
        assert_eq!(s.record_incident(&p, "erreur"), IncidentAction::Demoted { to: 1 });
        assert_eq!(s.batch_size(&p, 77), 10);
        assert_eq!(s.streak, 0);
    }

    #[test]
    fn incident_on_first_tier_needs_human() {
        let p = BoundsPolicy::default();
        let mut s = BoundsState::default();
        assert_eq!(s.record_incident(&p, "erreur"), IncidentAction::HumanRequired);
        assert!(s.needs_approval);
        s.record_approval("Boris");
        assert!(!s.needs_approval);
    }

    #[test]
    fn human_approval_policy_resets_to_first_tier() {
        let p = BoundsPolicy { on_incident: OnIncident::HumanApproval, ..Default::default() };
        let mut s = BoundsState { tier: 2, ..Default::default() };
        assert_eq!(s.record_incident(&p, "seuil dépassé"), IncidentAction::HumanRequired);
        assert_eq!(s.tier, 0);
    }

    #[test]
    fn history_is_capped() {
        let p = BoundsPolicy::default();
        let mut s = BoundsState::default();
        for _ in 0..100 {
            s.record_success(&p, "ok");
        }
        assert!(s.history.len() <= 30);
        assert_eq!(s.confidence, 100);
    }
}
