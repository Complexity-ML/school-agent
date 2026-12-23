//! Cartes Minecraft : le moteur appelle le serveur MCP du bot (service Node de bot/) pour un
//! outil, un ordre ou une mission. Le bot répond quand l'action est finie : { ok, result }.

use std::time::Duration;

use anyhow::Context;
use rmcp::{
    model::{CallToolRequestParams, ClientConfig, PingRequest},
    transport::{streamable_http_client::StreamableHttpClientTransportConfig, StreamableHttpClientTransport},
    ServiceExt,
};
use school_agent_core::CardInstance;
use serde_json::{json, Map, Value};
use uuid::Uuid;

use super::cards::CardOutcome;

/// Arguments de chaque outil du bot, pris dans la configuration de la carte.
const ARGS: &[(&str, &[&str])] = &[
    ("look_around", &[]),
    ("inventory", &[]),
    ("come_to_player", &["player"]),
    ("follow_player", &["player"]),
    ("go_to", &["x", "y", "z"]),
    ("dig_block", &["block", "count"]),
    ("place_block", &["block"]),
    ("craft_item", &["item", "count"]),
    ("eat", &[]),
    ("build_plan", &["plan"]),
    ("build_home", &["width", "depth", "height", "material", "fetch"]),
    ("decorate_home", &["item", "count"]),
    ("take_shelter", &[]),
    ("strategy", &["when", "moves", "where"]),
    ("fights", &[]),
    ("wiki", &["about"]),
    ("explore", &["look_for", "min_health", "min_food"]),
    ("reinforce_home", &["blocks", "keep"]),
    ("hunt", &["count", "animal"]),
    ("smelt_item", &["item", "count"]),
    ("say", &["message"]),
    ("stop", &[]),
];

pub fn is_bot_card(kind: &str) -> bool {
    kind.strip_prefix("mc_").is_some_and(|t| ARGS.iter().any(|(n, _)| *n == t)) || matches!(kind, "agent_order" | "agent_goal")
}

/// Adresse du serveur MCP du bot (bot/src/classroom/mcp.js).
fn mcp_url() -> String {
    let base = std::env::var("SCHOOL_AGENT_BOT_URL").unwrap_or_else(|_| "http://127.0.0.1:3000".into());
    format!("{}/mcp", base.trim_end_matches('/'))
}

/// Appelle un outil du serveur MCP du bot et attend sa réponse { ok, result } en carte.
async fn call(tool: &str, args: Map<String, Value>, limit: Duration) -> anyhow::Result<CardOutcome> {
    let data = match call_raw(tool, args, limit).await? {
        Some(data) => data,
        None => return Ok(CardOutcome::error("Le bot ne répond pas au ping")),
    };
    let text = data.get("result").and_then(Value::as_str).unwrap_or("").to_string();
    let tokens = data.get("tokens").and_then(Value::as_u64).filter(|t| *t > 0);
    if data.get("ok") == Some(&Value::Bool(true)) {
        let mut out = output(&text, data.get("state"));
        if let Some(t) = tokens {
            out["tokens"] = json!(t);
        }
        // Chaque décision de l'agent, dans l'ordre : outil choisi, réglages, résultat.
        if let Some(steps) = data.get("steps").filter(|s| s.as_array().is_some_and(|s| !s.is_empty())) {
            out["steps"] = steps.clone();
        }
        let message = match tokens {
            Some(t) => format!("{text} · {t} tokens"),
            None => text,
        };
        Ok(CardOutcome::ok(message, "out", out))
    } else {
        let text = if text.is_empty() { "Le bot n'a pas pu le faire".into() } else { text };
        let mut outcome = CardOutcome::error(match tokens {
            Some(t) => format!("{text} · {t} tokens"),
            None => text.clone(),
        });
        // Une action qui rate (pas de bois ici, un monstre passe) n'arrête pas le plan : la carte est en
        // erreur, et la suite reçoit l'état du bot avec `ok: false`. Un bot muet, lui, arrête tout.
        if tool == "use_tool" {
            let mut out = output(&text, data.get("state"));
            out["ok"] = json!(false);
            outcome.outputs.insert("out".into(), out);
        }
        Ok(outcome)
    }
}

/// Sortie d'une carte Minecraft : le texte du bot et son état après l'action (inventaire chiffré,
/// vie, faim, position), pour qu'une carte Condition puisse tester `input.inventory.oak_log < 10`.
fn output(text: &str, state: Option<&Value>) -> Value {
    let mut out = json!({ "ok": true, "text": text });
    if let Some(Value::Object(state)) = state {
        for (k, v) in state {
            out[k] = v.clone();
        }
    }
    out
}

/// Chat avec l'agent du bot : « act » (il agit) ou « program » (il choisit ses outils sans agir).
/// Renvoie { ok, result, steps: [{ name, args }] }.
pub async fn chat(text: &str, mode: &str) -> anyhow::Result<Value> {
    let args = Map::from_iter([("text".to_string(), json!(text)), ("mode".to_string(), json!(mode))]);
    call_raw("chat", args, Duration::from_secs(10 * 60)).await?.context("le bot ne répond pas au ping")
}

/// Derniers événements du bot (ordres, résultats, étapes de l'agent) : une lecture, sans modèle.
pub async fn activity(limit: u32) -> anyhow::Result<Value> {
    let args = Map::from_iter([("limit".to_string(), json!(limit.clamp(1, 100)))]);
    let data = call_raw("get_activity", args, Duration::from_secs(10)).await?.context("le bot ne répond pas au ping")?;
    Ok(data.get("events").cloned().unwrap_or_else(|| json!([])))
}

/// État du bot maintenant (inventaire, vie, capteurs, maison) : une lecture, sans action ni modèle.
pub async fn state() -> anyhow::Result<Value> {
    call_raw("get_state", Map::new(), Duration::from_secs(10)).await?.context("le bot ne répond pas au ping")
}

/// Une Condition voit toujours l'état du bot : si son entrée ne l'a pas (elle suit un déclencheur,
/// pas une carte du bot), il est lu en direct. Les champs de l'entrée gardent la priorité.
pub fn with_state(input: Value, state: &Value) -> Value {
    match (input, state) {
        (Value::Object(mut input), Value::Object(state)) => {
            for (k, v) in state {
                input.entry(k.clone()).or_insert_with(|| v.clone());
            }
            Value::Object(input)
        }
        (Value::Null, state) => state.clone(),
        (input, _) => input,
    }
}

/// Carte qui correspond à un outil utilisé par l'agent : (type de carte, réglages).
pub fn card_for_step(name: &str, args: &Value) -> Option<(String, Map<String, Value>)> {
    let (_, keys) = ARGS.iter().find(|(n, _)| *n == name)?;
    let config = keys.iter().filter_map(|k| args.get(*k).map(|v| ((*k).to_string(), v.clone()))).collect();
    Some((format!("mc_{name}"), config))
}

/// Appel MCP brut : None si le bot ne répond pas au ping, sinon le contenu structuré de la réponse.
async fn call_raw(tool: &str, args: Map<String, Value>, limit: Duration) -> anyhow::Result<Option<Value>> {
    let client = reqwest::Client::builder().user_agent("School Agent").timeout(limit).build()?;
    let mut config = StreamableHttpClientTransportConfig::with_uri(mcp_url());
    if let Ok(key) = std::env::var("SCHOOL_AGENT_BOT_KEY") {
        config = config.auth_header(key);
    }
    let peer = ClientConfig::default()
        .serve(StreamableHttpClientTransport::with_client(client, config))
        .await
        .context("le bot ne répond pas (bot/ est-il lancé ?)")?;
    // Ping/pong avant d'agir : sans réponse en 5 s, la carte échoue avec la raison.
    let ping = PingRequest { method: Default::default(), extensions: Default::default() };
    match tokio::time::timeout(Duration::from_secs(5), peer.send_request(ping.into())).await {
        Ok(Ok(_)) => {}
        _ => {
            let _ = peer.cancel().await;
            return Ok(None);
        }
    }
    let result = peer.call_tool(CallToolRequestParams::new(tool.to_string()).with_arguments(args)).await;
    let _ = peer.cancel().await;
    let result = result.context("appel au bot interrompu")?;
    let mut data = result.structured_content.unwrap_or(Value::Null);
    if result.is_error == Some(true) {
        data["ok"] = json!(false);
    }
    Ok(Some(data))
}

/// Réglages d'une carte Minecraft que son outil accepte ; un champ vide est laissé de côté.
fn tool_args(tool: &str, config: &impl Fn(&str) -> Option<Value>) -> Option<Map<String, Value>> {
    let (_, names) = ARGS.iter().find(|(n, _)| *n == tool)?;
    let filled = |v: &Value| !v.is_null() && v.as_str() != Some("");
    Some(names.iter().filter_map(|n| config(n).filter(filled).map(|v| (n.to_string(), v))).collect())
}

/// Mission de la carte Agent : l'objectif, le nombre d'actions et les seuls outils branchés
/// (`config.tools`, rempli par le plan), avec les réglages de leurs cartes par défaut.
fn goal_args(card: &CardInstance) -> Result<Map<String, Value>, &'static str> {
    let text = |key: &str| card.config.get(key).and_then(Value::as_str).unwrap_or("").trim();
    let goal = text("goal");
    if goal.is_empty() {
        return Err("Écrivez l'objectif de l'agent");
    }
    let tools: Vec<Value> = card
        .config
        .get("tools")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|t| {
            let name = t["kind"].as_str()?.strip_prefix("mc_")?;
            let default = |key: &str| school_agent_core::catalog::find(t["kind"].as_str()?)?.config.into_iter().find(|f| f.key == key).map(|f| f.default);
            let args = tool_args(name, &|key| t["config"].get(key).cloned().or_else(|| default(key)))?;
            Some(json!({ "name": name, "args": args }))
        })
        .collect();
    if tools.is_empty() {
        return Err("Branchez au moins une carte Minecraft sur le port Outils de l'agent");
    }
    let steps = card.config.get("max_steps").and_then(Value::as_f64).unwrap_or(10.0).clamp(1.0, 50.0) as u64;
    let mut args = Map::from_iter([("goal".into(), json!(goal)), ("tools".into(), json!(tools)), ("maxSteps".into(), json!(steps))]);
    if !text("model").is_empty() {
        args.insert("model".into(), json!(text("model")));
    }
    Ok(args)
}

pub async fn run(_project: Uuid, card: &CardInstance) -> anyhow::Result<CardOutcome> {
    let text = |key: &str| card.config.get(key).and_then(Value::as_str).unwrap_or("").trim().to_string();
    match card.kind.as_str() {
        "agent_order" => {
            let order = text("order");
            if order.is_empty() {
                return Ok(CardOutcome::error("Écrivez ce que l'agent doit faire"));
            }
            call("send_order", Map::from_iter([("order".to_string(), json!(order))]), Duration::from_secs(30 * 60)).await
        }
        "agent_goal" => match goal_args(card) {
            Ok(args) => call("run_goal", args, Duration::from_secs(30 * 60)).await,
            Err(reason) => Ok(CardOutcome::error(reason)),
        },
        kind => {
            let tool = kind.strip_prefix("mc_").unwrap_or(kind);
            let args = tool_args(tool, &|key| card.config.get(key).cloned()).context("carte Minecraft inconnue")?;
            let mut call_args = Map::from_iter([("tool".to_string(), json!(tool)), ("args".to_string(), Value::Object(args))]);
            // La zone en cours : ses stratégies passent avant celles de tout le plan.
            if let Some(zone) = &card.zone_id {
                call_args.insert("zone".into(), json!(zone));
            }
            call("use_tool", call_args, Duration::from_secs(20 * 60)).await
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_condition_after_a_trigger_gets_the_bot_state_without_losing_its_input() {
        let state = json!({ "sensors": { "danger": true }, "health": 20 });
        let input = with_state(json!({ "heure": "2026-12-23T08:00:00+01:00", "health": 7 }), &state);
        assert_eq!(input["sensors"]["danger"], true);
        assert_eq!(input["health"], 7, "l'entrée garde la priorité");
        assert_eq!(input["heure"], "2026-12-23T08:00:00+01:00");
        assert_eq!(with_state(Value::Null, &state)["health"], 20);
    }

    #[test]
    fn a_card_output_carries_the_bot_state_for_conditions() {
        let state = json!({ "inventory": { "oak_log": 3 }, "health": 20 });
        let out = output("Broke 3 oak_log.", Some(&state));
        assert_eq!(out["text"], "Broke 3 oak_log.");
        assert!(super::super::cards::eval_rule("input.inventory.oak_log < 10", &out).unwrap());
        assert!(super::super::cards::eval_rule("input.inventory.cobblestone < 3", &out).unwrap(), "absent de l'inventaire : 0");
        assert!(super::super::cards::eval_rule("input.health >= 20", &out).unwrap());
        assert_eq!(output("ok", None), json!({ "ok": true, "text": "ok" }));
    }

    #[test]
    fn an_agent_only_gets_the_cards_wired_to_it() {
        let agent = |config: Value| CardInstance {
            id: "a".into(), kind: "agent_goal".into(), label: "Agent".into(), x: 0.0, y: 0.0, zone_id: None,
            config: serde_json::from_value(config).unwrap(),
        };
        assert!(goal_args(&agent(json!({ "goal": "Survis" }))).is_err(), "aucun outil branché");
        assert!(goal_args(&agent(json!({ "goal": " ", "tools": [{ "kind": "mc_eat", "config": {} }] }))).is_err(), "aucun objectif");
        let args = goal_args(&agent(json!({
            "goal": "Survis", "max_steps": 400, "model": "",
            "tools": [{ "kind": "mc_dig_block", "config": { "block": "stone", "count": 5 } }, { "kind": "mc_build_home", "config": {} }],
        }))).unwrap();
        assert_eq!(args["tools"][0], json!({ "name": "dig_block", "args": { "block": "stone", "count": 5 } }));
        assert_eq!(args["tools"][1]["args"]["material"], "planks", "réglage jamais touché : valeur du catalogue");
        assert_eq!(args["maxSteps"], 50);
        assert!(!args.contains_key("model"));
    }

    #[test]
    fn palette_cards_exist_in_catalog() {
        for id in crate::environments::palette::builtins(true) {
            assert!(school_agent_core::catalog::find(id).is_some(), "{id} absent du catalogue");
        }
    }

    #[test]
    fn every_minecraft_card_has_a_bot_tool() {
        for kind in school_agent_core::catalog() {
            if kind.id.starts_with("mc_") || kind.id.starts_with("agent_") {
                assert!(is_bot_card(&kind.id), "{} n'a pas d'outil du bot", kind.id);
                let tool = kind.id.trim_start_matches("mc_");
                if let Some((_, args)) = ARGS.iter().find(|(n, _)| *n == tool) {
                    for a in *args {
                        assert!(kind.config.iter().any(|f| f.key == *a), "{} : champ {a} absent", kind.id);
                    }
                }
            }
        }
    }
}
