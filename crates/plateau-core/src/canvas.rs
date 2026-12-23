use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use ts_rs::TS;

/// Une carte posée sur le canevas. Stockée telle quelle dans la map Yjs `cards`.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct CardInstance {
    pub id: String,
    /// Identifiant du type de carte dans le catalogue.
    pub kind: String,
    pub label: String,
    pub x: f64,
    pub y: f64,
    /// Zone qui contient la carte, s'il y en a une.
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub zone_id: Option<String>,
    #[ts(type = "Record<string, unknown>")]
    #[serde(default)]
    pub config: BTreeMap<String, Value>,
}

/// Un fil entre la sortie d'une carte et l'entrée d'une autre. Map Yjs `wires`.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct Wire {
    pub id: String,
    pub source: String,
    pub source_port: String,
    pub target: String,
    pub target_port: String,
}

/// Une zone qui regroupe des cartes. Map Yjs `zones`.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct Zone {
    pub id: String,
    pub label: String,
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub color: String,
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub paused: Option<bool>,
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub listen_to: Option<String>,
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub entry_card: Option<String>,
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub event_rule: Option<String>,
    #[ts(optional)]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub monthly_alert: Option<f64>,
}

/// Instantané JSON d'un canevas (lu depuis le document Yjs côté serveur).
#[derive(Debug, Clone, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct Canvas {
    pub cards: Vec<CardInstance>,
    pub wires: Vec<Wire>,
    pub zones: Vec<Zone>,
}
