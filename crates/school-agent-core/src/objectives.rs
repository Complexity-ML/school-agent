//! Objectifs Minecraft prédéfinis : une ligne toute faite que l'élève pose depuis la palette.
//! Chaque objectif est une Condition « pas encore atteint ? » sur l'état du bot, puis ses actions.
//! Enchaînés sous un Horaire, ils forment un plan de survie qui ne refait que ce qui manque,
//! sans modèle (0 token).

use serde::Serialize;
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
}

fn objective(theme: &'static str, id: &'static str, label: &'static str, description: &'static str, rule: &'static str, steps: Vec<(&'static str, Value)>) -> Objective {
    Objective { id, label, theme, description, rule, steps, tools: vec![], first: false }
}

/// Tactiques de défense éprouvées par les joueurs (guide de combat du wiki Minecraft), dans l'ordre
/// de priorité : (identifiant, libellé, description, quand, gestes). L'élève les modifie sur leurs cartes.
const STRATEGIES: [(&str, &str, &str, &str, &str); 6] = [
    ("creeper", "Creeper : prendre ses distances", "Un creeper s'allume à 3 blocs : le bot s'éloigne avant.", "creeperDistance < 6 and sheltered == false", "flee 12"),
    ("near_home", "Danger près de la maison : rentrer", "Le bot rentre, ferme la porte et se soigne.", "danger == true and homeDistance < 32", "home, rest"),
    ("zombies", "Horde de zombies : pilier", "Trois blocs plus haut, les zombies ne le touchent plus et lui les frappe.", "danger == true and zombies > 0 and zombies == monsters and blocks >= 4", "pillar, fight, rest"),
    ("burrow", "Flèches et araignées : trou fermé", "Le bot prend de la distance, creuse un trou d'un bloc de large et le referme.", "danger == true and creepers == 0 and blocks >= 6", "flee 12, burrow, rest"),
    ("flee", "Trop fort pour moi : fuir", "Sans bloc pour s'abriter, le bot court : il est plus rapide que les monstres.", "danger == true", "flee 20, rest"),
    ("night_home", "Nuit loin de la maison : rentrer", "La nuit, à plus de 64 blocs de sa maison finie, le bot rentre travailler autour d'elle.", "farTonight == true", "home"),
];

/// Une stratégie par zone de travail : le danger n'est pas le même au bois, à la mine ou en exploration.
const ZONE_STRATEGIES: [(&str, &str, &str, &str, &str, &str); 7] = [
    (WOOD, "wood_strategy", "Au bois : attaqué, je monte", "En coupant du bois, deux monstres ou plus : le bot monte sur un pilier et frappe d'en haut.", "monsters >= 2 and archers == 0 and creepers == 0 and blocks >= 4", "pillar, fight, rest"),
    (TOOLS, "tools_strategy", "À la carrière : blessé, je me mure", "Blessé avec un monstre tout près, le bot s'entoure de blocs le temps de guérir.", "monsters >= 1 and enemyDistance < 8 and health < 14 and blocks >= 6", "walls, rest"),
    (HOME, "home_strategy", "Au chantier : nettoyer d'abord", "Le bot élimine les zombies qui approchent du chantier, puis reprend la construction.", "zombies >= 1 and zombies == monsters and enemyDistance < 8 and health >= 14 and armed == true", "fight 30"),
    (DECOR, "decor_strategy", "En décorant : porte fermée", "Un monstre près de la maison : le bot rentre et ferme la porte.", "monsters >= 1 and enemyDistance < 8 and homeDistance < 16", "home, rest 60"),
    (METALS, "metals_strategy", "À la mine : je me mure", "Dans une galerie, on ne court pas : le bot ferme autour de lui et récupère.", "monsters >= 1 and enemyDistance < 8 and health < 16 and blocks >= 6", "walls, rest"),
    (GEMS, "gems_strategy", "Tout au fond : aucun risque", "Près des diamants et de la lave, le bot se mure dès qu'il est touché.", "monsters >= 1 and enemyDistance < 8 and health < 20 and blocks >= 6", "walls, rest"),
    (EXPLORE, "explore_strategy", "En exploration : esquiver", "Loin de chez lui, le bot évite les groupes au lieu de se battre.", "monsters >= 2 and enemyDistance < 10", "flee 24"),
];

fn strategy_card(when: &str, moves: &str) -> (&'static str, Value) {
    ("mc_strategy", json!({ "when": when, "moves": moves }))
}

/// Nom d'une carte posée par un objectif : une stratégie porte le sien.
pub fn step_label(kind: &str, config: &Value) -> Option<&'static str> {
    if kind != "mc_strategy" {
        return None;
    }
    let named = STRATEGIES.iter().map(|s| (s.3, s.1)).chain(ZONE_STRATEGIES.iter().map(|s| (s.4, s.2)));
    named.into_iter().find(|(when, _)| config["when"] == *when).map(|(_, label)| label)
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
        objective(STRATEGY, "defense", "Défense complète : 6 tactiques", "Les six tactiques de défense éprouvées, dans l'ordre de priorité. Chacune est une carte à modifier.", "",
            STRATEGIES.iter().map(|s| strategy_card(s.3, s.4)).collect()).first(),
    ];
    all.extend(STRATEGIES.iter().map(|(id, label, description, when, moves)| objective(STRATEGY, id, label, description, "", vec![strategy_card(when, moves)]).first()));
    all.extend(vec![
        objective(STRATEGY, "my_tactic", "Ma tactique : à écrire", "Une carte Stratégie à compléter : quand, et quels gestes dans l'ordre.", "",
            vec![strategy_card("monsters >= 2 and blocks >= 4", "flee 10, pillar, fight")]).first(),
        objective(STRATEGY, "strategist", "Agent stratège : apprendre des combats", "Après une mort ou un combat difficile, l'agent lit les derniers combats et écrit une meilleure stratégie, en plus de celles des cartes.", "input.strategies.toReview > 0",
            vec![("agent_goal", json!({ "goal": "Read the last fights. Find why the bot died or lost a lot of health, then arm one strategy that would have avoided it, with a precise rule. Do not repeat a tactic that failed. Then finish.", "max_steps": 4 }))])
            .tools(vec![("mc_fights", json!({})), ("mc_strategy", json!({}))]),
        objective(SAFETY, "food", "Nourriture : 4 viandes", "Le bot chasse tant qu'il porte moins de 4 viandes, crues ou cuites ; il les mange tout seul quand il a faim.", "input.inventory.meat < 4",
            vec![("mc_hunt", json!({ "count": 2 }))]),
        objective(SAFETY, "eat", "Santé : manger si j'ai faim", "Le bot mange quand sa faim descend sous 14.", "input.food < 14", vec![("mc_eat", json!({}))]),
        objective(WOOD, "wood", "Bois : 8 bûches", "Le bot coupe du bois tant qu'il a moins de 8 bûches.", "input.inventory.log < 8",
            vec![("mc_dig_block", json!({ "block": "log", "count": 4 }))]),
        objective(WOOD, "planks", "Planches : 8", "Le bot fabrique des planches tant qu'il en a moins de 8.", "input.inventory.planks < 8",
            vec![("mc_craft_item", json!({ "item": "planks", "count": 8 }))]),
        objective(WOOD, "sticks", "Bâtons : 4", "Le bot fabrique des bâtons tant qu'il en a moins de 4.", "input.inventory.stick < 4",
            vec![("mc_craft_item", json!({ "item": "stick", "count": 4 }))]),
        objective(TOOLS, "wooden_pickaxe", "Outil : pioche en bois", "Le bot fabrique une pioche en bois s'il n'en a pas.", "input.inventory.wooden_pickaxe < 1",
            vec![("mc_craft_item", json!({ "item": "wooden_pickaxe" }))]),
        objective(TOOLS, "stone", "Pierre : 8", "Le bot mine de la pierre tant qu'il a moins de 8 pierres taillées.", "input.inventory.cobblestone < 8",
            vec![("mc_dig_block", json!({ "block": "stone", "count": 4 }))]),
        objective(TOOLS, "stone_sword", "Arme : épée en pierre", "Le bot fabrique une épée en pierre s'il n'en a pas.", "input.inventory.stone_sword < 1",
            vec![("mc_craft_item", json!({ "item": "stone_sword" }))]),
        objective(TOOLS, "stone_pickaxe", "Outil : pioche en pierre", "Le bot fabrique une pioche en pierre s'il n'en a pas.", "input.inventory.stone_pickaxe < 1",
            vec![("mc_craft_item", json!({ "item": "stone_pickaxe" }))]),
        objective(HOME, "home", "Logement : maison 5×5", "Le bot construit sa maison 5×5 au même endroit, petit à petit avec ses planches ; montez le quota pour l'agrandir.", "input.home.width < 5",
            vec![("mc_build_home", json!({ "width": 5, "depth": 5, "height": 3, "material": "planks" }))]),
        objective(HOME, "upkeep", "Entretien : maison en pierre", "Le bot répare sa maison finie et la renforce en pierre, un peu à chaque cycle.", "input.home.height >= 1",
            vec![("mc_reinforce_home", json!({}))]),
        objective(TOOLS, "furnace", "Four", "Le bot fabrique un four s'il n'en a pas.", "input.inventory.furnace < 1",
            vec![("mc_craft_item", json!({ "item": "furnace" }))]),
        objective(DECOR, "home_table", "Établi dans la maison : 1", "Le bot pose un établi dans sa maison finie.", "input.home.crafting_table < 1",
            vec![("mc_decorate_home", json!({ "item": "crafting_table", "count": 1 }))]),
        objective(DECOR, "home_chest", "Coffres : 1", "Le bot fabrique un coffre (8 planches) et le pose dans sa maison finie.", "input.home.chest < 1",
            vec![("mc_decorate_home", json!({ "item": "chest", "count": 1 }))]),
        objective(DECOR, "home_furnace", "Four dans la maison : 1", "Le bot pose un four (8 pierres taillées) dans sa maison finie.", "input.home.furnace < 1",
            vec![("mc_decorate_home", json!({ "item": "furnace", "count": 1 }))]),
        objective(DECOR, "home_torches", "Torches : 2", "Le bot cherche du charbon, fabrique des torches et éclaire sa maison finie.", "input.home.torch < 2",
            vec![("mc_dig_block", json!({ "block": "coal_ore", "count": 1 })), ("mc_decorate_home", json!({ "item": "torch", "count": 2 }))]),
        objective(METALS, "iron", "Fer : 3 lingots", "Le bot mine du fer avec sa pioche en pierre et le fond au four, tant qu'il a moins de 3 lingots.", "input.inventory.iron_ingot < 3",
            vec![("mc_dig_block", json!({ "block": "iron_ore", "count": 3 })), ("mc_smelt_item", json!({ "item": "iron_ingot", "count": 3 }))]),
        objective(METALS, "iron_pickaxe", "Outil : pioche en fer", "Le bot fabrique une pioche en fer (3 lingots, 2 bâtons) s'il n'en a pas : il la faut pour l'or et les diamants.", "input.inventory.iron_pickaxe < 1",
            vec![("mc_craft_item", json!({ "item": "iron_pickaxe" }))]),
        objective(METALS, "iron_sword", "Arme : épée en fer", "Le bot fabrique une épée en fer (2 lingots, 1 bâton) s'il n'en a pas.", "input.inventory.iron_sword < 1",
            vec![("mc_craft_item", json!({ "item": "iron_sword" }))]),
        objective(METALS, "gold", "Or : 3 lingots", "Le bot mine de l'or avec sa pioche en fer et le fond au four, tant qu'il a moins de 3 lingots.", "input.inventory.gold_ingot < 3",
            vec![("mc_dig_block", json!({ "block": "gold_ore", "count": 3 })), ("mc_smelt_item", json!({ "item": "gold_ingot", "count": 3 }))]),
        objective(GEMS, "lapis", "Lapis-lazuli : 4", "Le bot mine du lapis-lazuli tant qu'il en a moins de 4.", "input.inventory.lapis_lazuli < 4",
            vec![("mc_dig_block", json!({ "block": "lapis_ore", "count": 1 }))]),
        objective(GEMS, "diamond", "Diamants : 3", "Le bot descend tout au fond miner des diamants avec sa pioche en fer, tant qu'il en a moins de 3, puis remonte.", "input.inventory.diamond < 3",
            vec![("mc_dig_block", json!({ "block": "diamond_ore", "count": 3 }))]),
        objective(GEMS, "diamond_pickaxe", "Outil : pioche en diamant", "Le bot fabrique une pioche en diamant (3 diamants, 2 bâtons) s'il n'en a pas.", "input.inventory.diamond_pickaxe < 1",
            vec![("mc_craft_item", json!({ "item": "diamond_pickaxe" }))]),
        objective(EXPLORE, "explore", "Explorer : 4 lieux", "Le bot agrandit son territoire tant qu'il connaît moins de 4 lieux : il cherche où trouver charbon, fer, or, lapis et diamant. Il part de jour, armé et en forme.", "input.explored < 4",
            vec![("mc_explore", json!({}))]),
    ]);
    all.extend(ZONE_STRATEGIES.iter().map(|(theme, id, label, description, when, moves)| {
        objective(theme, id, label, description, "", vec![("mc_strategy", json!({ "when": when, "moves": moves, "where": "zone" }))])
    }));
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
            for (kind, config) in o.steps.iter().chain(&o.tools) {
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
