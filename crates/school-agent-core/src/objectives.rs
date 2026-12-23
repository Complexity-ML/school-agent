//! Objectifs Minecraft prédéfinis : une ligne toute faite que l'élève pose depuis la palette.
//! Chaque objectif est une Condition « pas encore atteint ? » sur l'état du bot, puis ses actions.
//! Enchaînés sous un Horaire, ils forment un plan de survie qui ne refait que ce qui manque,
//! sans modèle (0 token).

use std::sync::OnceLock;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Objective {
    pub id: &'static str,
    /// Libellé de la carte Condition.
    pub label: &'static str,
    /// Zone où il se range, avec les autres objectifs du même thème.
    pub theme: &'static str,
    pub description: &'static str,
    /// Règle de la carte Condition : vraie tant que l'objectif n'est pas atteint. Vide : pas de
    /// Condition, les cartes sont jouées à chaque cycle (une stratégie porte sa propre règle).
    pub rule: &'static str,
    /// Cartes jouées quand la règle est vraie : (type de carte, réglages).
    pub steps: Vec<(&'static str, Value)>,
    /// Cartes branchées sur le port Outils de la dernière étape (un agent).
    pub tools: Vec<(&'static str, Value)>,
    /// Passe avant les autres objectifs, juste après l'observation du cycle et les stratégies déjà posées.
    pub first: bool,
    /// De quoi le bot a besoin pour y travailler, vide : de rien. Tant qu'il ne l'a pas, le plan passe
    /// au suivant au lieu d'essayer pour rien.
    pub needs: &'static str,
    /// Quota atteint : de combien il monte, et jusqu'où. (0, 0) : il reste le même.
    pub grow: (u32, u32),
}

impl Objective {
    fn growing(mut self, by: u32, max: u32) -> Self {
        self.grow = (by, max);
        self
    }

    fn needing(mut self, needs: &'static str) -> Self {
        self.needs = needs;
        self
    }

    /// Réglages de sa carte Condition.
    pub fn condition(&self) -> Value {
        let mut config = json!({ "rule": self.rule });
        if !self.needs.is_empty() {
            config["needs"] = json!(self.needs);
        }
        if self.grow.1 > 0 {
            config["grow"] = json!(self.grow.0);
            config["max"] = json!(self.grow.1);
        }
        config
    }
}

fn objective(theme: &'static str, id: &'static str, label: &'static str, description: &'static str, rule: &'static str, steps: Vec<(&'static str, Value)>) -> Objective {
    Objective { id, label, theme, description, rule, steps, tools: vec![], first: false, needs: "", grow: (0, 0) }
}

/// Tactiques de défense éprouvées par les joueurs (guide de combat du wiki Minecraft), dans l'ordre
/// Le wiki des combos (wiki/combos.jsonl) : une tactique par ligne, écrite avec les gestes et les
/// capteurs du bot. L'élève les trouve dans la palette, l'agent les lit avec la carte « Wiki des combos ».
#[derive(Debug, Deserialize)]
struct Combo {
    id: String,
    when: String,
    moves: String,
    label: Texts,
    why: Texts,
    /// Fait partie de la défense complète.
    #[serde(default)]
    pack: bool,
    /// Zone de travail à laquelle il est réservé.
    zone: Option<String>,
}

#[derive(Debug, Deserialize)]
struct Texts {
    fr: String,
    en: String,
}

fn combos() -> &'static [Combo] {
    static COMBOS: OnceLock<Vec<Combo>> = OnceLock::new();
    COMBOS.get_or_init(|| include_str!("../wiki/combos.jsonl").lines().map(|l| serde_json::from_str(l).expect("wiki/combos.jsonl")).collect())
}

/// Traductions du wiki, du français vers l'anglais, pour l'interface.
pub fn wiki_translations() -> Value {
    combos().iter().flat_map(|c| [&c.label, &c.why]).map(|t| (t.fr.clone(), json!(t.en))).collect::<serde_json::Map<_, _>>().into()
}

fn combo_card(c: &Combo) -> (&'static str, Value) {
    let (kind, mut config) = strategy_card(&c.when, &c.moves);
    if c.zone.is_some() {
        config["where"] = json!("zone");
    }
    (kind, config)
}

fn strategy_card(when: &str, moves: &str) -> (&'static str, Value) {
    ("mc_strategy", json!({ "when": when, "moves": moves }))
}

/// Nom d'une carte posée par un objectif : une stratégie porte le sien.
pub fn step_label(kind: &str, config: &Value) -> Option<&'static str> {
    if kind != "mc_strategy" {
        return None;
    }
    combos().iter().find(|c| config["when"] == c.when && config["moves"] == c.moves).map(|c| c.label.fr.as_str())
}

impl Objective {
    fn tools(mut self, tools: Vec<(&'static str, Value)>) -> Self {
        self.tools = tools;
        self
    }

    fn first(mut self) -> Self {
        self.first = true;
        self
    }
}

/// Le cycle (Horaire, Observer) commence dans la zone de sécurité.
pub const SAFETY: &str = "Départ et sécurité";
const STRATEGY: &str = "Stratégie";
const WIKI: &str = "Combos du wiki";
const WOOD: &str = "Bois";
const TOOLS: &str = "Outils";
const HOME: &str = "Maison";
const DECOR: &str = "Décoration";
const EXPLORE: &str = "Exploration";
const METALS: &str = "Fer et or";
const GEMS: &str = "Pierres précieuses";

/// Dans l'ordre d'une partie : chaque objectif prépare les suivants.
pub fn objectives() -> Vec<Objective> {
    let mut all = vec![
        objective(STRATEGY, "defense", "Défense complète", "Toutes les tactiques de défense éprouvées, dans l'ordre de priorité. Chacune est une carte à modifier.", "",
            combos().iter().filter(|c| c.pack).map(combo_card).collect()).first(),
    ];
    let combo = |theme, c: &'static Combo| objective(theme, &c.id, &c.label.fr, &c.why.fr, "", vec![combo_card(c)]);
    all.extend(combos().iter().filter(|c| c.pack).map(|c| combo(STRATEGY, c).first()));
    all.extend(vec![
        objective(STRATEGY, "my_tactic", "Ma tactique : à écrire", "Une carte Stratégie à compléter : quand, et quels gestes dans l'ordre.", "",
            vec![strategy_card("monsters >= 2 and blocks >= 4", "flee 10, pillar, fight")]).first(),
        objective(STRATEGY, "strategist", "Agent stratège : apprendre des combats", "Après une mort ou un combat difficile, l'agent lit les derniers combats et écrit une meilleure stratégie, en plus de celles des cartes.", "input.strategies.toReview > 0",
            vec![("agent_goal", json!({ "goal": "Read the last fights. Find why the bot died or lost a lot of health, then arm one strategy that would have avoided it, with a precise rule. Look the monster up in the wiki first and prefer a combo whose needs the bot already has. Do not repeat a tactic that failed. Then finish.", "max_steps": 6 }))])
            .tools(vec![("mc_fights", json!({})), ("mc_wiki", json!({})), ("mc_strategy", json!({}))]),
    ]);
    all.extend(combos().iter().filter(|c| !c.pack && c.zone.is_none()).map(|c| combo(WIKI, c).first()));
    all.extend(vec![
        objective(SAFETY, "food", "Nourriture : 4 viandes", "Le bot chasse tant qu'il porte moins de 4 viandes, crues ou cuites ; il les mange tout seul quand il a faim.", "input.inventory.meat < 4",
            vec![("mc_hunt", json!({ "count": 2 }))]).growing(2, 8),
        objective(SAFETY, "eat", "Santé : manger si j'ai faim", "Le bot mange quand sa faim descend sous 14.", "input.food < 14", vec![("mc_eat", json!({}))]),
        objective(SAFETY, "cooked_meat", "Viande cuite : dès que j'en ai de la crue", "Le bot cuit sa viande crue au four : cuite, elle nourrit environ trois fois plus et la vie remonte plus vite.", "input.inventory.raw_meat >= 1",
            vec![("mc_smelt_item", json!({ "item": "cooked_meat", "count": 4 }))])
                .needing("input.sensors.canSmelt == true"),
        objective(WOOD, "wood", "Bois : 8 bûches", "Le bot coupe du bois tant qu'il a moins de 8 bûches.", "input.inventory.log < 8",
            vec![("mc_dig_block", json!({ "block": "log", "count": 4 }))]).growing(4, 16),
        objective(WOOD, "planks", "Planches : 8", "Le bot fabrique des planches tant qu'il en a moins de 8.", "input.inventory.planks < 8",
            vec![("mc_craft_item", json!({ "item": "planks", "count": 8 }))])
                .needing("input.inventory.log >= 2"),
        objective(WOOD, "sticks", "Bâtons : 4", "Le bot fabrique des bâtons tant qu'il en a moins de 4.", "input.inventory.stick < 4",
            vec![("mc_craft_item", json!({ "item": "stick", "count": 4 }))])
                .needing("input.inventory.planks >= 2"),
        objective(TOOLS, "wooden_pickaxe", "Outil : pioche en bois", "Le bot fabrique une pioche en bois s'il n'en a pas.", "input.inventory.wooden_pickaxe < 1",
            vec![("mc_craft_item", json!({ "item": "wooden_pickaxe" }))])
                .needing("input.sensors.pickaxe < 1 and input.inventory.planks >= 3 and input.inventory.stick >= 2"),
        objective(TOOLS, "stone", "Pierre : 8", "Le bot mine de la pierre tant qu'il a moins de 8 pierres taillées.", "input.inventory.cobblestone < 8",
            vec![("mc_dig_block", json!({ "block": "stone", "count": 4 }))]).growing(8, 32)
                .needing("input.sensors.pickaxe >= 1"),
        objective(TOOLS, "stone_sword", "Arme : épée en pierre", "Le bot fabrique une épée en pierre s'il n'en a pas.", "input.inventory.stone_sword < 1",
            vec![("mc_craft_item", json!({ "item": "stone_sword" }))])
                .needing("input.inventory.cobblestone >= 2 and input.inventory.stick >= 1"),
        objective(TOOLS, "stone_pickaxe", "Outil : pioche en pierre", "Le bot fabrique une pioche en pierre s'il n'en a pas, ou si les siennes sont presque usées.", "input.sensors.digs < 100",
            vec![("mc_craft_item", json!({ "item": "stone_pickaxe" }))])
                .needing("input.inventory.cobblestone >= 3 and input.inventory.stick >= 2"),
        objective(HOME, "home", "Logement : maison 5×5", "Le bot construit sa maison 5×5 au même endroit, petit à petit avec ses planches ; montez le quota pour l'agrandir.", "input.home.width < 5",
            vec![("mc_build_home", json!({ "width": 5, "depth": 5, "height": 3, "material": "planks" }))]),
        objective(HOME, "upkeep", "Entretien : maison en pierre", "Le bot répare sa maison finie et la renforce en pierre, un peu à chaque cycle.", "input.home.height >= 1",
            vec![("mc_reinforce_home", json!({}))]),
        objective(TOOLS, "furnace", "Four", "Le bot fabrique un four s'il n'en a pas.", "input.inventory.furnace < 1",
            vec![("mc_craft_item", json!({ "item": "furnace" }))])
                .needing("input.inventory.cobblestone >= 8"),
        objective(DECOR, "home_table", "Établi dans la maison : 1", "Le bot pose un établi dans sa maison finie.", "input.home.crafting_table < 1",
            vec![("mc_decorate_home", json!({ "item": "crafting_table", "count": 1 }))])
                .needing("input.home.width >= 3"),
        objective(DECOR, "home_chest", "Coffres : 1", "Le bot fabrique un coffre (8 planches) et le pose dans sa maison finie.", "input.home.chest < 1",
            vec![("mc_decorate_home", json!({ "item": "chest", "count": 1 }))])
                .needing("input.home.width >= 3 and input.inventory.planks >= 8"),
        objective(DECOR, "home_furnace", "Four dans la maison : 1", "Le bot pose un four (8 pierres taillées) dans sa maison finie.", "input.home.furnace < 1",
            vec![("mc_decorate_home", json!({ "item": "furnace", "count": 1 }))])
                .needing("input.home.width >= 3"),
        objective(DECOR, "home_torches", "Torches : 2", "Le bot cherche du charbon, fabrique des torches et éclaire sa maison finie.", "input.home.torch < 2",
            vec![("mc_dig_block", json!({ "block": "coal_ore", "count": 1 })), ("mc_decorate_home", json!({ "item": "torch", "count": 2 }))])
                .needing("input.home.width >= 3 and input.sensors.pickaxe >= 1"),
        objective(METALS, "iron", "Fer : 3 lingots", "Le bot mine du fer avec sa pioche en pierre et le fond au four, tant qu'il a moins de 3 lingots.", "input.inventory.iron_ingot < 3",
            vec![("mc_dig_block", json!({ "block": "iron_ore", "count": 3 })), ("mc_smelt_item", json!({ "item": "iron_ingot", "count": 3 }))])
                .needing("input.sensors.pickaxe >= 2 and input.sensors.digs >= 100 and input.health >= 14"),
        objective(METALS, "shield", "Bouclier : 1", "Le bot fabrique un bouclier (1 lingot de fer, 6 planches) : il arrête les flèches et les explosions de creeper.", "input.sensors.hasShield == false",
            vec![("mc_craft_item", json!({ "item": "shield" }))])
                .needing("input.inventory.iron_ingot >= 1 and input.inventory.planks >= 6"),
        objective(TOOLS, "string", "Ficelle : 3", "Le bot chasse une araignée tant qu'il n'a ni arc ni 3 ficelles pour en fabriquer un. Elles attaquent la nuit : mieux vaut une bonne épée.", "input.inventory.bow < 1 and input.inventory.string < 3",
            vec![("mc_hunt", json!({ "animal": "spider", "count": 1 }))]),
        objective(TOOLS, "flint", "Silex : pour les flèches", "Le bot creuse du gravier quand il a un arc et moins de 8 flèches : environ un bloc sur dix donne un silex.", "input.inventory.bow >= 1 and input.inventory.arrow < 8",
            vec![("mc_dig_block", json!({ "block": "gravel", "count": 4 }))]),
        objective(TOOLS, "feathers", "Plumes : pour les flèches", "Le bot chasse une poule quand il a un arc et moins de 8 flèches.", "input.inventory.bow >= 1 and input.inventory.arrow < 8",
            vec![("mc_hunt", json!({ "animal": "chicken", "count": 1 }))]),
        objective(TOOLS, "bow", "Arc : dès que j'ai 3 ficelles", "Les araignées laissent tomber de la ficelle. Avec 3 ficelles et 3 bâtons, le bot fabrique un arc.", "input.inventory.bow < 1 and input.inventory.string >= 3",
            vec![("mc_craft_item", json!({ "item": "bow" }))])
                .needing("input.inventory.stick >= 3"),
        objective(TOOLS, "arrows", "Flèches : dès que j'ai du silex", "Un silex (dans le gravier), un bâton et une plume (sur les poules) donnent 4 flèches.", "input.inventory.flint >= 1",
            vec![("mc_craft_item", json!({ "item": "arrow", "count": 4 }))])
                .needing("input.inventory.stick >= 1 and input.inventory.feather >= 1"),
        objective(METALS, "iron_pickaxe", "Outil : pioche en fer", "Le bot fabrique une pioche en fer (3 lingots, 2 bâtons) s'il n'en a pas : il la faut pour l'or et les diamants.", "input.inventory.iron_pickaxe < 1",
            vec![("mc_craft_item", json!({ "item": "iron_pickaxe" }))])
                .needing("input.inventory.iron_ingot >= 3 and input.inventory.stick >= 2"),
        objective(METALS, "iron_sword", "Arme : épée en fer", "Le bot fabrique une épée en fer (2 lingots, 1 bâton) s'il n'en a pas.", "input.inventory.iron_sword < 1",
            vec![("mc_craft_item", json!({ "item": "iron_sword" }))])
                .needing("input.inventory.iron_ingot >= 2 and input.inventory.stick >= 1 and input.sensors.pickaxe >= 3"),
        objective(METALS, "gold", "Or : 3 lingots", "Le bot mine de l'or avec sa pioche en fer et le fond au four, tant qu'il a moins de 3 lingots.", "input.inventory.gold_ingot < 3",
            vec![("mc_dig_block", json!({ "block": "gold_ore", "count": 3 })), ("mc_smelt_item", json!({ "item": "gold_ingot", "count": 3 }))])
                .needing("input.sensors.pickaxe >= 3 and input.sensors.digs >= 100 and input.health >= 14"),
        objective(GEMS, "lapis", "Lapis-lazuli : 4", "Le bot mine du lapis-lazuli tant qu'il en a moins de 4.", "input.inventory.lapis_lazuli < 4",
            vec![("mc_dig_block", json!({ "block": "lapis_ore", "count": 1 }))])
                .needing("input.sensors.pickaxe >= 2 and input.sensors.digs >= 100 and input.health >= 14"),
        objective(GEMS, "diamond", "Diamants : 3", "Le bot descend tout au fond miner des diamants avec sa pioche en fer, tant qu'il en a moins de 3, puis remonte.", "input.inventory.diamond < 3",
            vec![("mc_dig_block", json!({ "block": "diamond_ore", "count": 3 }))])
                .needing("input.sensors.pickaxe >= 3 and input.sensors.digs >= 100 and input.health >= 14"),
        objective(GEMS, "diamond_pickaxe", "Outil : pioche en diamant", "Le bot fabrique une pioche en diamant (3 diamants, 2 bâtons) s'il n'en a pas.", "input.inventory.diamond_pickaxe < 1",
            vec![("mc_craft_item", json!({ "item": "diamond_pickaxe" }))])
                .needing("input.inventory.diamond >= 3 and input.inventory.stick >= 2"),
        objective(EXPLORE, "explore", "Explorer : 4 lieux", "Le bot agrandit son territoire tant qu'il connaît moins de 4 lieux : il cherche où trouver charbon, fer, or, lapis et diamant. Il part de jour, armé et en forme.", "input.explored < 4",
            vec![("mc_explore", json!({}))]),
    ]);
    all.extend(combos().iter().filter_map(|c| c.zone.as_deref().map(|zone| combo(zone, c))));
    all
}

pub fn find(id: &str) -> Option<Objective> {
    objectives().into_iter().find(|o| o.id == id)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_step_is_a_minecraft_card_with_its_fields() {
        for o in objectives() {
            assert!(!o.steps.is_empty(), "{} sans action", o.id);
            assert!(o.rule.starts_with("input.") || (o.rule.is_empty() && o.steps.iter().all(|(k, _)| *k == "mc_strategy")), "{} : règle sur l'état du bot", o.id);
            assert!(o.needs.split(" and ").all(|n| n.is_empty() || n.starts_with("input.")), "{} : besoins sur l'état du bot", o.id);
            for (kind, config) in o.steps.iter().chain(&o.tools).chain(&[("condition", o.condition())]) {
                let card = crate::catalog::find(kind).unwrap_or_else(|| panic!("{} : carte {kind} inconnue", o.id));
                for key in config.as_object().unwrap().keys() {
                    assert!(card.config.iter().any(|f| f.key == *key), "{} : {kind} n'a pas de champ {key}", o.id);
                }
            }
        }
        let ids: std::collections::HashSet<_> = objectives().iter().map(|o| o.id).collect();
        assert_eq!(ids.len(), objectives().len(), "identifiants uniques");
    }
}
