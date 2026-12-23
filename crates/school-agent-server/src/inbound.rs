//! Réception serveur à serveur. Le secret reste hors du document partagé.
use crate::{
    api::{launch, ApiError, ApiResult},
    AppState,
};
use axum::{
    body::Bytes,
    extract::{Path, State},
    http::{HeaderMap, StatusCode},
    Json,
};
use serde_json::{json, Value};
use subtle::ConstantTimeEq;
use uuid::Uuid;

pub fn decode(kind: &str, body: &[u8]) -> ApiResult<Value> {
    let bad = || {
        ApiError(
            StatusCode::BAD_REQUEST,
            "Objet JSON ou formulaire non vide attendu".into(),
        )
    };
    let data = match kind.split(';').next().unwrap_or("").trim() {
        "application/json" => serde_json::from_slice(body).map_err(|_| bad())?,
        "application/x-www-form-urlencoded" => {
            let pairs: Vec<(String, String)> =
                serde_urlencoded::from_bytes(body).map_err(|_| bad())?;
            let mut fields = serde_json::Map::new();
            for (key, value) in pairs {
                let slot = fields.entry(key).or_insert(Value::Null);
                match slot {
                    Value::Null => *slot = json!(value),
                    Value::Array(values) => values.push(json!(value)),
                    _ => *slot = json!([slot.take(), value]),
                }
            }
            Value::Object(fields)
        }
        _ => {
            return Err(ApiError(
                StatusCode::UNSUPPORTED_MEDIA_TYPE,
                "Envoyez JSON ou application/x-www-form-urlencoded".into(),
            ))
        }
    };
    if data.as_object().is_none_or(|o| o.is_empty()) {
        return Err(bad());
    }
    Ok(data)
}

pub async fn receive(
    State(s): State<AppState>,
    Path((id, card)): Path<(Uuid, String)>,
    headers: HeaderMap,
    body: Bytes,
) -> ApiResult<(StatusCode, Json<Value>)> {
    let secret = std::env::var("SCHOOL_AGENT_INBOUND_TOKEN").unwrap_or_default();
    if secret.is_empty() {
        return Err(ApiError(
            StatusCode::SERVICE_UNAVAILABLE,
            "Réception désactivée sur le serveur".into(),
        ));
    }
    let auth = headers
        .get("authorization")
        .map(|v| v.as_bytes())
        .unwrap_or_default();
    if !bool::from(auth.ct_eq(format!("Bearer {secret}").as_bytes())) {
        return Err(ApiError(StatusCode::UNAUTHORIZED, "Jeton requis".into()));
    }
    let kind = headers
        .get("content-type")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    let payload = decode(kind, &body)?;
    let (run, _) = launch(&s, id, &card, payload, true).await?;
    Ok((StatusCode::ACCEPTED, Json(json!({"runId":run}))))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn arbitrary_fields() {
        assert_eq!(
            decode(
                "application/x-www-form-urlencoded; charset=UTF-8",
                b"x=1&x=2&nom=Jean+Luc"
            )
            .ok(),
            Some(json!({"x":["1","2"],"nom":"Jean Luc"}))
        );
        assert_eq!(
            decode("application/json", br#"{"order":{"id":12}}"#).ok(),
            Some(json!({"order":{"id":12}}))
        );
        for data in ["null", "123", "{}", "[]", "bad"] {
            assert!(decode("application/json", data.as_bytes()).is_err());
        }
    }
}
