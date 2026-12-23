use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use ts_rs::TS;

use crate::cost::CostModel;
use crate::wires::PortType;

/// Famille de carte (couleur de l'icône, rangement dans la palette).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum CardFamily {
    Trigger,
    Data,
    Compute,
    Agent,
    Logic,
    Output,
    /// Automatisation bornée (bêta, activée projet par projet).
    Automation,
}

impl CardFamily {
    pub const ALL: [CardFamily; 7] = [
        CardFamily::Trigger,
        CardFamily::Data,
        CardFamily::Compute,
        CardFamily::Agent,
        CardFamily::Logic,
        CardFamily::Output,
        CardFamily::Automation,
    ];

    pub fn label(self) -> &'static str {
        match self {
            CardFamily::Trigger => "Déclencheurs",
            CardFamily::Data => "Données",
            CardFamily::Compute => "Calcul",
            CardFamily::Agent => "Agents",
            CardFamily::Logic => "Logique",
            CardFamily::Output => "Sorties",
            CardFamily::Automation => "Automatisation (bêta)",
        }
    }
}

/// Une entrée ou une sortie de carte.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct PortSpec {
    pub id: String,
    pub label: String,
    pub port_type: PortType,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct SelectOption {
    pub value: String,
    pub label: String,
    /// Coût fixe mensuel ajouté quand cette option est choisie.
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub monthly_eur: Option<f64>,
    /// Coût pour 1 000 exécutions ajouté quand cette option est choisie.
    #[ts(optional)]
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub per_1k_runs_eur: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(tag = "type", rename_all = "snake_case")]
#[ts(export)]
pub enum ConfigFieldKind {
    Text,
    LongText,
    Number,
    Bool,
    Code { language: String },
    Secret,
    Select { options: Vec<SelectOption> },
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct ConfigField {
    pub key: String,
    pub label: String,
    pub kind: ConfigFieldKind,
    #[ts(type = "unknown")]
    pub default: Value,
}

/// Définition d'un type de carte dans le catalogue.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct CardKind {
    pub id: String,
    pub family: CardFamily,
    pub label: String,
    pub description: String,
    pub icon: String,
    pub inputs: Vec<PortSpec>,
    pub outputs: Vec<PortSpec>,
    pub config: Vec<ConfigField>,
    pub cost: CostModel,
    /// La carte écrit vers l'extérieur (paiement, envoi, suppression) : approbation par défaut.
    pub writes_externally: bool,
    /// Carte en bêta : visible seulement si la bêta est activée sur le projet.
    pub beta: bool,
}

fn port(id: &str, label: &str, t: PortType) -> PortSpec {
    PortSpec { id: id.into(), label: label.into(), port_type: t }
}

fn field(key: &str, label: &str, kind: ConfigFieldKind, default: Value) -> ConfigField {
    ConfigField { key: key.into(), label: label.into(), kind, default }
}

fn opt(value: &str, label: &str, monthly: Option<f64>, per_1k: Option<f64>) -> SelectOption {
    SelectOption { value: value.into(), label: label.into(), monthly_eur: monthly, per_1k_runs_eur: per_1k }
}

fn select(options: Vec<SelectOption>) -> ConfigFieldKind {
    ConfigFieldKind::Select { options }
}

#[allow(clippy::too_many_arguments)]
fn card(
    id: &str,
    family: CardFamily,
    label: &str,
    description: &str,
    icon: &str,
    inputs: Vec<PortSpec>,
    outputs: Vec<PortSpec>,
    mut config: Vec<ConfigField>,
    cost: CostModel,
    writes_externally: bool,
) -> CardKind {
    config.insert(0,field("input_path","Données à traiter",ConfigFieldKind::Text,json!("")));
    CardKind {
        id: id.into(),
        family,
        label: label.into(),
        description: description.into(),
        icon: icon.into(),
        inputs,
        outputs,
        config,
        cost,
        writes_externally,
        beta: family == CardFamily::Automation,
    }
}

/// Les cartes de logique. Les autres viennent des services connectés (cartes source_*).
pub fn catalog() -> Vec<CardKind> {
    use CardFamily::*;
    use PortType::*;
    let free = CostModel::default();
    let inbound = || field("receive", "Accepter les événements externes", ConfigFieldKind::Bool, json!(false));
    vec![
        card("manual", Trigger, "Départ manuel", "Démarre avec les données JSON saisies dans le canevas.", "play",
             vec![],vec![port("out","Événement",Event)],vec![],free,false),
        card("webhook", Trigger, "Appel entrant", "Démarre quand un autre logiciel envoie des données à l'adresse secrète de la carte.", "trigger",
             vec![], vec![port("out", "Données reçues", Event)], vec![], free, false),
        card("schedule", Trigger, "Horaire", "Démarre tout seul à l'heure choisie.", "clock",
             vec![], vec![port("out", "Heure", Event)],
             vec![
                 field("frequence", "Fréquence", select(vec![
                     opt("minutes", "Toutes les N minutes", None, None),
                     opt("heure", "Toutes les heures", None, None),
                     opt("jour", "Chaque jour", None, None),
                     opt("semaine", "Chaque semaine", None, None),
                     opt("cron", "Expression cron (avancé)", None, None),
                 ]), json!("jour")),
                 field("minutes", "Toutes les (minutes)", ConfigFieldKind::Number, json!(15)),
                 field("heure", "À (heure)", ConfigFieldKind::Text, json!("08:00")),
                 field("jour", "Le", select(vec![
                     opt("1", "lundi", None, None), opt("2", "mardi", None, None), opt("3", "mercredi", None, None),
                     opt("4", "jeudi", None, None), opt("5", "vendredi", None, None), opt("6", "samedi", None, None),
                     opt("0", "dimanche", None, None),
                 ]), json!("1")),
                 field("cron", "Expression cron", ConfigFieldKind::Text, json!("0 8 * * 1-5")),
                 field("fuseau", "Fuseau horaire", ConfigFieldKind::Text, json!("Europe/Paris")),
             ], free, false),
        card("source_event",Trigger,"Événement associé","Reçoit un événement transmis au point de réception de la carte. Aucun abonnement externe automatique.","trigger",vec![],vec![port("out","Événement",Event)],vec![inbound()],free,false),
        card("source_resource",Data,"Projection de champs","Extrait des données reçues les champs décrits par la source. Aucune lecture de lignes distantes.","data",vec![port("in","Objet ou liste",Event)],vec![port("out","Lignes",Table)],vec![],free,false),
        card("source_action",Compute,"Lecture du service","Appelle une opération de lecture du service avec les champs reçus.","api",vec![port("in","Paramètres",Event)],vec![port("out","Résultat",Event)],vec![],free,false),
        card("source_write",Compute,"Écriture du service","Appelle une opération qui modifie le service. Le flux attend une validation humaine, sauf dans une séquence bornée.","api",vec![port("in","Paramètres",Event)],vec![port("out","Résultat",Event)],vec![],free,true),
        card("map_fields", Logic, "Sélection de champs", "Transforme un événement en message, sans IA. Laissez vide pour tout transmettre.", "flow",
            vec![port("in", "Événement", Event)], vec![port("out", "Message", Message)],
            vec![field("mapping", "Un champ par ligne · nom = client.nom", ConfigFieldKind::LongText, json!(""))], free, false),
        card("human_approval", Agent, "Validation humaine", "Met le flux en pause jusqu'à la décision d'une personne.", "human",
            vec![port("in", "À valider", Message)], vec![port("approved", "Validé", Message)],
            vec![field("notice","Objet de la validation",ConfigFieldKind::Text,json!("En attente de validation humaine")), field("approvers", "Validateur indicatif (sans contrôle d’identité)", ConfigFieldKind::Text, json!("support@exemple.fr"))],
            free, false),
        // ---- Logique
        card("condition", Logic, "Condition", "Comparez deux champs ou un seuil. Exemple : input.total >= 50.", "flow",
            vec![port("in", "Entrée", Message)],
            vec![port("yes", "Oui", Message), port("no", "Non", Message)],
            vec![field("rule", "Règle", ConfigFieldKind::Text, json!("input.priority == \"haute\""))],
            free, false),
        card("wait", Logic, "Attente", "Attend une durée avant de continuer.", "flow",
            vec![port("in", "Entrée", Event)], vec![port("out", "Sortie", Event)],
            vec![field("duration", "Durée", ConfigFieldKind::Text, json!("10m"))],
            free, false),
        // ---- Automatisation bornée (bêta)
        card("bounds", Automation, "Bornes", "Fait passer les éléments par paliers (1, puis 10, puis tous) qui s'élargissent avec les succès.", "lock",
            vec![port("in", "Éléments", Table)], vec![port("out", "Palier", Table)],
            vec![
                field("review_mode","Contrôle après chaque lot",select(vec![
                    opt("auto","Moteur seul",None,None),
                    opt("advice","Avis du modèle, décision humaine",None,None),
                    opt("review","Validation du lot par le modèle ou un humain",None,None),
                    opt("adaptive","Validation et ajustement du palier",None,None)
                ]),json!("auto")),
                field("tiers", "Paliers", ConfigFieldKind::Text, json!("1, 10, tous")),
                field("promote_after", "Succès d'affilée pour monter", ConfigFieldKind::Number, json!(2)),
                field("observe_secs", "Observation entre deux séquences (s)", ConfigFieldKind::Number, json!(3)),
                field("on_incident", "En cas d'incident", select(vec![
                    opt("demote", "Redescendre d'un palier", None, None),
                    opt("human_approval", "Repasser en validation humaine", None, None),
                ]), json!("demote")),
            ],
            free, false),
        card("verify", Automation, "Vérification", "Point d'arrêt : contrôle chaque séquence et déclenche un incident si le taux d'erreur dépasse le seuil.", "search",
            vec![port("in", "Résultats", Table)], vec![port("out", "Rapport", Message)],
            vec![
                field("max_error_pct", "Taux d'erreur maximal (%)", ConfigFieldKind::Number, json!(0)),
            ],
            free, false),
    ]
}

pub fn find(id: &str) -> Option<CardKind> {
    catalog().into_iter().find(|c| c.id == id)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashSet;

    #[test]
    fn ids_are_unique() {
        let ids: Vec<_> = catalog().into_iter().map(|c| c.id).collect();
        let set: HashSet<_> = ids.iter().collect();
        assert_eq!(ids.len(), set.len());
    }

    #[test]
    fn select_defaults_are_valid_options() {
        for c in catalog() {
            for f in c.config {
                if let ConfigFieldKind::Select { options } = f.kind {
                    let d = f.default.as_str().unwrap();
                    assert!(options.iter().any(|o| o.value == d), "{}.{}", c.id, f.key);
                }
            }
        }
    }
}
