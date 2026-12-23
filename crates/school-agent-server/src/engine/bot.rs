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
    ("build_home", &["width", "depth", "height", "material"]),
    ("take_shelter", &[]),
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
        let message = match tokens {
            Some(t) => format!("{text} · {t} tokens"),
            None => text,
        };
        Ok(CardOutcome::ok(message, "out", out))
    } else {
        let text = if text.is_empty() { "Le bot n'a pas pu le faire".into() } else { text };
        Ok(CardOutcome::error(match tokens {
            Some(t) => format!("{text} · {t} tokens"),
            None => text,
        }))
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

pub async fn run(_project: Uuid, card: &CardInstance) -> anyhow::Result<CardOutcome> {
    let text = |key: &str| card.config.get(key).and_then(Value::as_str).unwrap_or("").trim().to_string();
    let one = |k: &str, v: String| Map::from_iter([(k.to_string(), Value::String(v))]);
    match card.kind.as_str() {
        "agent_order" | "agent_goal" => {
            let (key, tool, arg) = if card.kind == "agent_order" { ("order", "send_order", "order") } else { ("goal", "run_goal", "goal") };
            let order = text(key);
            if order.is_empty() {
                return Ok(CardOutcome::error("Écrivez ce que l'agent doit faire"));
            }
            call(tool, one(arg, order), Duration::from_secs(30 * 60)).await
        }
        kind => {
            let tool = kind.strip_prefix("mc_").unwrap_or(kind);
            let names = ARGS.iter().find(|(n, _)| *n == tool).map(|(_, a)| *a).context("carte Minecraft inconnue")?;
            let mut args = Map::new();
            for name in names {
                if let Some(v) = card.config.get(*name).filter(|v| !v.is_null() && v.as_str() != Some("")) {
                    args.insert((*name).into(), v.clone());
                }
            }
            let call_args = Map::from_iter([("tool".to_string(), json!(tool)), ("args".to_string(), Value::Object(args))]);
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
