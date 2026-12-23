use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use ts_rs::TS;

use crate::cost::CostModel;
use crate::wires::{PortType, TOOLS_PORT};

/// Famille de carte (couleur de l'icône, rangement dans la palette).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum CardFamily {
    Trigger,
    /// Actions du bot dans le monde Minecraft.
    Minecraft,
    Data,
    Compute,
    Agent,
    Logic,
    Output,
    /// Automatisation bornée (bêta, activée projet par projet).
    Automation,
}

impl CardFamily {
    pub const ALL: [CardFamily; 8] = [
        CardFamily::Trigger,
        CardFamily::Minecraft,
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
            CardFamily::Minecraft => "Minecraft",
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
    let mut cards = vec![
        card("manual", Trigger, "Départ manuel", "Démarre avec les données JSON saisies dans le canevas.", "play",
             vec![],vec![port("out","Événement",Event)],vec![],free,false),
        card("webhook", Trigger, "Appel entrant", "Démarre quand un autre logiciel envoie des données à l'adresse secrète de la carte.", "trigger",
             vec![], vec![port("out", "Données reçues", Event)], vec![], free, false),
        card("schedule", Trigger, "Horaire", "Démarre tout seul à l'heure choisie.", "clock",
             vec![], vec![port("out", "Heure", Event)],
             vec![
                 field("frequence", "Fréquence", select(vec![
                     opt("continu", "En continu, dès que le cycle est fini", None, None),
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
        // ---- Minecraft : une carte par outil du bot (bot/src/bot/tools.js), même nom après « mc_ ».
        card("mc_look_around", Minecraft, "Observer", "Position du bot, vie, faim, joueurs, blocs et dangers autour de lui.", "search",
             vec![port("in", "Départ", Event)], vec![port("out", "Résultat", Event)], vec![], free, false),
        card("mc_inventory", Minecraft, "Inventaire", "Les objets que porte le bot.", "queue",
             vec![port("in", "Départ", Event)], vec![port("out", "Résultat", Event)], vec![], free, false),
        card("mc_come_to_player", Minecraft, "Venir vers un joueur", "Le bot marche jusqu'au joueur.", "human",
             vec![port("in", "Départ", Event)], vec![port("out", "Résultat", Event)],
             vec![field("player", "Joueur", ConfigFieldKind::Text, json!(""))], free, false),
        card("mc_follow_player", Minecraft, "Suivre un joueur", "Le bot suit le joueur jusqu'à la carte Arrêter.", "human",
             vec![port("in", "Départ", Event)], vec![port("out", "Résultat", Event)],
             vec![field("player", "Joueur", ConfigFieldKind::Text, json!(""))], free, false),
        card("mc_go_to", Minecraft, "Aller à", "Le bot marche jusqu'aux coordonnées.", "out",
             vec![port("in", "Départ", Event)], vec![port("out", "Résultat", Event)],
             vec![
                 field("x", "x", ConfigFieldKind::Number, json!(0)),
                 field("y", "y", ConfigFieldKind::Number, json!(64)),
                 field("z", "z", ConfigFieldKind::Number, json!(0)),
             ], free, false),
        card("mc_dig_block", Minecraft, "Miner", "Le bot casse les blocs les plus proches de ce type avec le bon outil et ramasse ce qui tombe.", "tool",
             vec![port("in", "Départ", Event)], vec![port("out", "Résultat", Event)],
             vec![
                 field("block", "Bloc (ex. log = tout bois, stone, iron_ore, gold_ore, diamond_ore)", ConfigFieldKind::Text, json!("log")),
                 field("count", "Nombre", ConfigFieldKind::Number, json!(1)),
             ], free, false),
        card("mc_place_block", Minecraft, "Poser un bloc", "Le bot pose un bloc de son inventaire à côté de lui.", "plus",
             vec![port("in", "Départ", Event)], vec![port("out", "Résultat", Event)],
             vec![field("block", "Bloc", ConfigFieldKind::Text, json!("planks"))], free, false),
        card("mc_craft_item", Minecraft, "Fabriquer", "Le bot fabrique l'objet, à l'établi s'il en faut un, et dit ce qui manque.", "compute",
             vec![port("in", "Départ", Event)], vec![port("out", "Résultat", Event)],
             vec![
                 field("item", "Objet (ex. planks = tout bois, wooden_pickaxe)", ConfigFieldKind::Text, json!("planks")),
                 field("count", "Nombre", ConfigFieldKind::Number, json!(1)),
             ], free, false),
        card("mc_smelt_item", Minecraft, "Faire fondre", "Le bot fond du minerai ou cuit de la viande au four le plus proche (il en fabrique un s'il le faut), avec le charbon ou le bois qu'il porte. Comptez 10 secondes par objet.", "compute",
             vec![port("in", "Départ", Event)], vec![port("out", "Résultat", Event)],
             vec![
                 field("item", "À obtenir", select(vec![
                     opt("iron_ingot", "Lingots de fer", None, None),
                     opt("gold_ingot", "Lingots d'or", None, None),
                     opt("copper_ingot", "Lingots de cuivre", None, None),
                     opt("cooked_meat", "Viande cuite", None, None),
                 ]), json!("iron_ingot")),
                 field("count", "Nombre", ConfigFieldKind::Number, json!(3)),
             ], free, false),
        card("mc_eat", Minecraft, "Manger", "Le bot mange la meilleure nourriture de son inventaire.", "check",
             vec![port("in", "Départ", Event)], vec![port("out", "Résultat", Event)], vec![], free, false),
        card("mc_build_plan", Minecraft, "Construire un plan", "Le bot construit le plan en couches de texte, 2 blocs devant lui.", "pencil",
             vec![port("in", "Départ", Event)], vec![port("out", "Résultat", Event)],
             vec![field("plan", "Plan", ConfigFieldKind::LongText, json!("legend: P=planks .=air\nlayer 1:\nPPP\nP.P\nPPP"))], free, false),
        card("mc_take_shelter", Minecraft, "S'abriter", "Le bot joue tout de suite la stratégie du plan dont la règle est vraie. Si aucune ne s'applique, il continue à travailler.", "stop",
             vec![port("in", "Départ", Event)], vec![port("out", "Résultat", Event)], vec![], free, false),
        card("mc_strategy", Minecraft, "Stratégie", "Une règle et une tactique : le bot surveille la règle en continu et joue la tactique dès qu'elle est vraie, même au milieu d'un travail. Les stratégies de la zone en cours passent d'abord, puis celles de tout le plan, dans l'ordre des cartes. Capteurs : monsters, zombies, archers, spiders, creepers, creeperDistance, enemyDistance, health, food, blocks, armed, arrows, hasShield, night, danger, odds (force des monstres / la sienne), homeDistance, farTonight, sheltered, underwater, oxygen (20 = pleins poumons). Gestes : flee (fuir), pillar (pilier), burrow (terrier), walls (murs), home (maison), fight (frapper), rest (repos), eat (manger), hunt (chasser), shoot (tirer à l'arc), shield (bouclier), swim (nager), dig_up (miner vers le haut). Une règle sur oxygen passe avant toutes les autres.", "flow",
             vec![port("in", "Départ", Event)], vec![port("out", "Résultat", Event)],
             vec![
                 field("when", "Quand (capteurs reliés par « and »)", ConfigFieldKind::LongText, json!("zombies >= 3 and blocks >= 4")),
                 field("moves", "Tactique (gestes, dans l'ordre)", ConfigFieldKind::LongText, json!("pillar, fight, rest")),
                 field("where", "Où", select(vec![
                     opt("everywhere", "Dans tout le plan", None, None),
                     opt("zone", "Seulement dans cette zone", None, None),
                 ]), json!("everywhere")),
             ], free, false),
        card("mc_fights", Minecraft, "Derniers combats", "Les derniers combats du bot : qui attaquait, tactique jouée, vie avant et après, morts, et les stratégies en place. À brancher sur un agent pour qu'il en écrive de meilleures.", "search",
             vec![port("in", "Départ", Event)], vec![port("out", "Résultat", Event)], vec![], free, false),
        card("mc_wiki", Minecraft, "Wiki des combos", "Des tactiques éprouvées, écrites avec les gestes du bot, et les recettes du jeu. Branché sur un agent, il y cherche un monstre ou un objet avant de décider.", "search",
             vec![port("in", "Départ", Event)], vec![port("out", "Résultat", Event)],
             vec![field("about", "Monstre ou objet (ex. skeleton, bow)", ConfigFieldKind::Text, json!(""))], free, false),
        card("mc_build_home", Minecraft, "Construire / agrandir la maison", "Le bot construit sa maison, toujours au même endroit : murs, porte, toit. Il pose ce que ses blocs permettent et termine aux passages suivants ; plus grande, il l'agrandit sur place.", "pencil",
             vec![port("in", "Départ", Event)], vec![port("out", "Résultat", Event)],
             vec![
                 field("width", "Largeur (3 à 15)", ConfigFieldKind::Number, json!(5)),
                 field("depth", "Profondeur (3 à 15)", ConfigFieldKind::Number, json!(5)),
                 field("height", "Hauteur des murs (2 à 6)", ConfigFieldKind::Number, json!(3)),
                 field("material", "Matériau", select(vec![
                     opt("planks", "Planches (tous les bois)", None, None),
                     opt("oak_planks", "Planches de chêne", None, None),
                     opt("cobblestone", "Pierre taillée", None, None),
                 ]), json!("planks")),
                 field("fetch", "S'il en manque, bûches ou pierres à aller chercher par passage (0 : aucune)", ConfigFieldKind::Number, json!(16)),
             ], free, false),
        card("mc_decorate_home", Minecraft, "Décorer la maison", "Le bot fabrique l'objet s'il ne l'a pas et le pose contre un mur, dans sa maison finie. S'il n'y a plus de place, il agrandit la maison.", "pencil",
             vec![port("in", "Départ", Event)], vec![port("out", "Résultat", Event)],
             vec![
                 field("item", "Objet", select(vec![
                     opt("torch", "Torche", None, None),
                     opt("chest", "Coffre", None, None),
                     opt("crafting_table", "Établi", None, None),
                     opt("furnace", "Four", None, None),
                 ]), json!("torch")),
                 field("count", "Nombre dans la maison", ConfigFieldKind::Number, json!(1)),
             ], free, false),
        card("mc_hunt", Minecraft, "Chasser", "Le bot court après l'animal le plus proche et le bat, puis ramasse ce qu'il laisse ; s'il n'en voit aucun, il va en chercher plus loin. Choisissez la poule pour les plumes, l'araignée pour la ficelle (dangereuse, surtout la nuit).", "search",
             vec![port("in", "Départ", Event)], vec![port("out", "Résultat", Event)],
             vec![
                 field("animal", "Animal", select(vec![
                     opt("any", "N'importe lequel, pour la viande", None, None),
                     opt("cow", "Vache", None, None),
                     opt("pig", "Cochon", None, None),
                     opt("sheep", "Mouton", None, None),
                     opt("chicken", "Poule", None, None),
                     opt("rabbit", "Lapin", None, None),
                     opt("spider", "Araignée", None, None),
                 ]), json!("any")),
                 field("count", "Nombre de viandes (ou d'animaux, si vous en choisissez un)", ConfigFieldKind::Number, json!(2)),
             ], free, false),
        card("mc_explore", Minecraft, "Explorer", "Le bot marche jusqu'à un endroit qu'il ne connaît pas encore, du plus proche au plus loin de sa base, pour trouver où sont les blocs cherchés. Il ne part pas sans arme.", "search",
             vec![port("in", "Départ", Event)], vec![port("out", "Résultat", Event)],
             vec![
                 field("look_for", "Blocs cherchés, dans l'ordre", ConfigFieldKind::Text, json!("coal_ore, iron_ore, gold_ore, lapis_ore, diamond_ore")),
                 field("min_health", "Vie minimum pour partir (sur 20)", ConfigFieldKind::Number, json!(16)),
                 field("min_food", "Faim minimum pour partir (sur 20)", ConfigFieldKind::Number, json!(12)),
             ], free, false),
        card("mc_reinforce_home", Minecraft, "Entretenir la maison", "Le bot répare le sol et les murs de sa maison finie, puis remplace les planches par de la pierre, quelques blocs par passage. Il va chercher ce qui lui manque.", "pencil",
             vec![port("in", "Départ", Event)], vec![port("out", "Résultat", Event)],
             vec![
                 field("blocks", "Blocs posés par passage", ConfigFieldKind::Number, json!(8)),
                 field("keep", "Pierres à garder pour les outils", ConfigFieldKind::Number, json!(8)),
             ], free, false),
        card("mc_say", Minecraft, "Parler", "Le bot écrit un message dans le chat du jeu.", "out",
             vec![port("in", "Départ", Event)], vec![port("out", "Résultat", Event)],
             vec![field("message", "Message", ConfigFieldKind::Text, json!("Bonjour !"))], free, false),
        card("mc_stop", Minecraft, "Arrêter le bot", "Le bot s'arrête de marcher et de suivre.", "stop",
             vec![port("in", "Départ", Event)], vec![port("out", "Résultat", Event)], vec![], free, false),
        // ---- Agent Nebius du bot (bot/src/agent).
        card("agent_order", Agent, "Ordre à l'agent", "L'agent du bot (modèle sur Nebius Token Factory) reçoit un ordre en langage courant et choisit lui-même ses outils.", "agent",
             vec![port("in", "Départ", Event)], vec![port("out", "Réponse", Event)],
             vec![field("order", "Ordre", ConfigFieldKind::LongText, json!("Coupe 3 bûches."))], free, false),
        card("agent_goal", Agent, "Agent", "Un modèle sur Nebius Token Factory reçoit un objectif et choisit lui-même, à chaque étape, parmi les cartes Minecraft branchées sur son port Outils. Les réglages de ces cartes lui servent de valeurs par défaut.", "agent",
             vec![port("in", "Départ", Event), port(TOOLS_PORT, "Outils", Tool)], vec![port("out", "Bilan", Event)],
             vec![
                 field("goal", "Objectif", ConfigFieldKind::LongText, json!("Fabrique une pioche en bois.")),
                 field("max_steps", "Nombre d'actions maximum", ConfigFieldKind::Number, json!(10)),
                 field("model", "Modèle Nebius (vide : celui du bot)", ConfigFieldKind::Text, json!("")),
             ], free, false),
        card("source_event",Trigger,"Événement associé","Reçoit un événement transmis au point de réception de la carte. Aucun abonnement externe automatique.","trigger",vec![],vec![port("out","Événement",Event)],vec![inbound()],free,false),
        card("source_resource",Data,"Projection de champs","Extrait des données reçues les champs décrits par la source. Aucune lecture de lignes distantes.","data",vec![port("in","Objet ou liste",Event)],vec![port("out","Lignes",Table)],vec![],free,false),
        card("source_action",Compute,"Lecture du service","Appelle une opération de lecture du service avec les champs reçus.","api",vec![port("in","Paramètres",Event)],vec![port("out","Résultat",Event)],vec![],free,false),
        card("source_write",Compute,"Écriture du service","Appelle une opération qui modifie le service. Le flux attend une validation humaine, sauf dans une séquence bornée.","api",vec![port("in","Paramètres",Event)],vec![port("out","Résultat",Event)],vec![],free,true),
        card("map_fields", Logic, "Sélection de champs", "Garde ou renomme des champs, sans IA. Laissez vide pour tout transmettre.", "flow",
            vec![port("in", "Événement", Event)], vec![port("out", "Champs choisis", Event)],
            vec![field("mapping", "Un champ par ligne · nom = client.nom", ConfigFieldKind::LongText, json!(""))], free, false),
        card("human_approval", Agent, "Validation humaine", "Met le flux en pause jusqu'à la décision d'une personne.", "human",
            vec![port("in", "À valider", Event)], vec![port("approved", "Validé", Event)],
            vec![field("notice","Objet de la validation",ConfigFieldKind::Text,json!("En attente de validation humaine")), field("approvers", "Validateur indicatif (sans contrôle d’identité)", ConfigFieldKind::Text, json!("support@exemple.fr"))],
            free, false),
        // ---- Logique
        card("condition", Logic, "Condition", "Comparez deux champs ou un seuil. Exemple : input.total >= 50.", "flow",
            vec![port("in", "Entrée", Event)],
            vec![port("yes", "Oui", Event), port("no", "Non", Event)],
            vec![
                field("rule", "Règle", ConfigFieldKind::Text, json!("input.priority == \"haute\"")),
                field("needs", "Seulement si (conditions jointes par « and » ; vide : toujours)", ConfigFieldKind::Text, json!("")),
                field("grow", "Une fois le quota atteint, l'augmenter de", ConfigFieldKind::Number, json!(0)),
                field("max", "Sans dépasser", ConfigFieldKind::Number, json!(0)),
            ],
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
    ];
    // Toute carte Minecraft peut servir d'outil à un agent (port en plus de sa sortie normale).
    for c in cards.iter_mut().filter(|c| c.family == Minecraft) {
        c.outputs.push(port("tool", "Outil pour un agent", Tool));
    }
    cards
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
