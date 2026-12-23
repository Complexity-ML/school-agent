//! Le workflow Temporal qui fait tourner un flux du canevas, carte par carte.
//!
//! Code déterministe : aucune entrée/sortie ici, tout passe par les activités.

use std::collections::{BTreeMap, BTreeSet};
use std::time::Duration;

use school_agent_core::{BoundsPolicy, IncidentAction, Plan, Wire};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use temporalio_common::RetryPolicy;
use temporalio_macros::{workflow, workflow_methods};
use temporalio_sdk::{ActivityExecutionError, ActivityOptions, SyncWorkflowContext, WorkflowContext, WorkflowContextView, WorkflowResult};
use uuid::Uuid;

use super::activities::{Activities, BoundsKey, FinishCall, ReportCall, RunCardCall, SaveBoundsCall};
use super::cards::CardOutcome;

/// Rôle d'une carte dans l'exécution, calculé par le serveur avant le départ.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub enum Role {
    Normal,
    Human,
    /// Écriture vers un service : validation humaine avant l'appel (hors séquence bornée).
    Approve,
    Wait { secs: u64 },
    Bounds(BoundsPolicy),
    Verify,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RunInput {
    pub project: Uuid,
    pub run_id: String,
    pub plan: Plan,
    pub payload: Value,
    pub roles: BTreeMap<String, Role>,
    /// Réponse du ping au départ : vide si toutes les zones répondent.
    #[serde(default)]
    pub alert: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Decision {
    pub card_id: String,
    pub approved: bool,
}

#[workflow]
#[derive(Default)]
pub struct FlowWorkflow {
    stop: Option<String>,
    decisions: BTreeMap<String, bool>,
    reviews:BTreeMap<Uuid,String>,
    /// Une séquence bornée s'est arrêtée sur incident pendant cette exécution.
    incident: bool,
}

fn opts() -> ActivityOptions {
    ActivityOptions::start_to_close_timeout(Duration::from_secs(60))
}

enum Halt {
    Stopped(String),
    Failed(String),
}

#[workflow_methods]
impl FlowWorkflow {
    #[run]
    pub async fn run(ctx: &mut WorkflowContext<Self>, input: RunInput) -> WorkflowResult<String> {
        let (status, message) = match execute(ctx, &input).await? {
            Ok(msg) if ctx.state(|s| s.incident) => ("incident", msg),
            Ok(msg) => ("ok", msg),
            Err(Halt::Stopped(m)) => ("stopped", m),
            Err(Halt::Failed(m)) => ("error", m),
        };
        ctx.execute_activity(
            Activities::finish_run,
            FinishCall { project: input.project, run_id: input.run_id.clone(), status: status.into(), message: message.clone() },
            opts(),
        )
        .await?;
        Ok(format!("{status}: {message}"))
    }

    /// Bouton d'arrêt : coupe la séquence en cours au prochain point de contrôle.
    #[signal]
    pub fn stop(&mut self, _ctx: &mut SyncWorkflowContext<Self>, reason: String) {
        self.stop.get_or_insert(reason);
    }

    /// Validation humaine d'une carte (validation, ou reprise après un incident borné).
    #[signal]
    pub fn decide(&mut self, _ctx: &mut SyncWorkflowContext<Self>, d: Decision) {
        self.decisions.insert(d.card_id, d.approved);
    }

    #[signal]
    pub fn review(&mut self,_ctx:&mut SyncWorkflowContext<Self>,d:(Uuid,String)){
        self.reviews.entry(d.0).or_insert(d.1);
    }

    #[query]
    pub fn waiting(&self, _ctx: &WorkflowContextView) -> Option<String> {
        self.stop.clone()
    }
}

type Outputs = BTreeMap<(String, String), Value>;

fn out_wires(plan: &Plan, card: &str) -> Vec<Wire> {
    plan.outgoing(card).cloned().collect()
}

/// Entrée d'une carte : la sortie du premier fil entrant qui a reçu quelque chose.
fn input_of(plan: &Plan, outputs: &Outputs, card: &str) -> Option<Value> {
    plan.incoming(card).find_map(|w| outputs.get(&(w.source.clone(), w.source_port.clone())).cloned())
}

fn store(outputs: &mut Outputs, card: &str, o: &BTreeMap<String, Value>) {
    for (port, v) in o {
        outputs.insert((card.to_string(), port.clone()), v.clone());
    }
}

async fn report(
    ctx: &WorkflowContext<FlowWorkflow>,
    input: &RunInput,
    card: &str,
    status: &str,
    message: impl Into<String>,
    outputs: BTreeMap<String, Value>,
) -> WorkflowResult<()> {
    ctx.execute_activity(
        Activities::report,
        ReportCall {
            project: input.project,
            run_id: input.run_id.clone(),
            card_id: card.into(),
            status: status.into(),
            message: message.into(),
            outputs,
            out_wires: out_wires(&input.plan, card),
        },
        opts(),
    )
    .await?;
    Ok(())
}

/// Sans signe de vie de l'action pendant ce délai, le serveur qui l'exécutait est considéré comme perdu.
const LOST_AFTER: Duration = Duration::from_secs(20);

/// Exécute une carte une seule fois : la rejouer pourrait refaire une action du bot ou un envoi.
/// Une action perdue (serveur redémarré, délai dépassé) devient l'erreur de la carte : le run
/// se termine et le suivant peut partir.
async fn run_card(ctx: &WorkflowContext<FlowWorkflow>, input: &RunInput, c: school_agent_core::CardInstance, value: Value) -> WorkflowResult<CardOutcome> {
    let card = c.id.clone();
    let result = ctx
        .execute_activity(
            Activities::run_card,
            RunCardCall { project: input.project, run_id: input.run_id.clone(), card: c, input: value, out_wires: out_wires(&input.plan, &card) },
            // Une carte de bot (construction, mission autonome) peut durer plusieurs minutes.
            ActivityOptions::with_start_to_close_timeout(Duration::from_secs(30 * 60))
                .heartbeat_timeout(LOST_AFTER)
                .retry_policy(RetryPolicy::builder().maximum_attempts(1).build())
                .build(),
        )
        .await;
    match result {
        Err(ActivityExecutionError::Failed(_)) => {
            let message = "Action interrompue : le serveur a redémarré ou n'a pas répondu à temps";
            report(ctx, input, &card, "error", message, BTreeMap::new()).await?;
            Ok(CardOutcome::error(message))
        }
        other => Ok(other?),
    }
}

/// Attend une décision humaine sur `card` (ou l'arrêt). Renvoie Some(approuvé) ou None si arrêté.
async fn wait_decision(ctx: &WorkflowContext<FlowWorkflow>, card: &str) -> WorkflowResult<Option<bool>> {
    let key = card.to_string();
    ctx.wait_condition(|s| s.stop.is_some() || s.decisions.contains_key(&key)).await?;
    if ctx.state(|s| s.stop.is_some()) {
        return Ok(None);
    }
    Ok(ctx.state_mut(|s| s.decisions.remove(card)))
}

fn stopped(ctx: &WorkflowContext<FlowWorkflow>) -> Option<String> {
    ctx.state(|s| s.stop.clone())
}

async fn execute(ctx: &mut WorkflowContext<FlowWorkflow>, input: &RunInput) -> WorkflowResult<Result<String, Halt>> {
    let plan = &input.plan;
    let mut outputs: Outputs = BTreeMap::new();
    let mut done: BTreeSet<String> = BTreeSet::new();
    let mut summary = String::from("Flux terminé");

    for step in &plan.steps {
        if let Some(r) = stopped(ctx) {
            return Ok(Err(Halt::Stopped(r)));
        }
        if done.contains(&step.id) {
            continue;
        }
        let value = if step.id == plan.trigger { Some(input.payload.clone()) } else { input_of(plan, &outputs, &step.id) };
        // Une carte qu'aucun fil n'a atteinte (branche non prise) est sautée.
        let Some(value) = value else { continue };
        done.insert(step.id.clone());
        let (resolved,value) = match super::dynamic::resolve(step,value,&input.payload,&outputs) {
            Ok(pair)=>pair,
            Err(e)=>{
                report(ctx,input,&step.id,"error",&e,BTreeMap::new()).await?;
                return Ok(Err(Halt::Failed(format!("{} : {e}",step.label))));
            }
        };

        match input.roles.get(&step.id).cloned().unwrap_or(Role::Normal) {
            Role::Human => {
                report(ctx, input, &step.id, "waiting", resolved.config.get("notice").and_then(Value::as_str).unwrap_or("En attente de validation humaine"), BTreeMap::from([("preview".into(),value.clone())])).await?;
                match wait_decision(ctx, &step.id).await? {
                    None => return Ok(Err(Halt::Stopped(stopped(ctx).unwrap_or_default()))),
                    Some(true) => {
                        let o = BTreeMap::from([("approved".to_string(), value)]);
                        report(ctx, input, &step.id, "ok", "Validé", o.clone()).await?;
                        store(&mut outputs, &step.id, &o);
                    }
                    Some(false) => report(ctx, input, &step.id, "refused", "la branche s'arrête ici", BTreeMap::new()).await?,
                }
            }
            Role::Approve => {
                report(ctx, input, &step.id, "waiting", "Écriture vers le service : validez pour l'envoyer", BTreeMap::from([("preview".into(), value.clone())])).await?;
                match wait_decision(ctx, &step.id).await? {
                    None => return Ok(Err(Halt::Stopped(stopped(ctx).unwrap_or_default()))),
                    Some(true) => {
                        let outcome = run_card(ctx, input, resolved, value).await?;
                        if !outcome.ok {
                            return Ok(Err(Halt::Failed(format!("{} : {}", step.label, outcome.message))));
                        }
                        store(&mut outputs, &step.id, &outcome.outputs);
                    }
                    Some(false) => report(ctx, input, &step.id, "refused", "écriture refusée, la branche s'arrête ici", BTreeMap::new()).await?,
                }
            }
            Role::Wait { secs } => {
                let secs = resolved.config.get("duration").and_then(Value::as_str).map(super::parse_duration).unwrap_or(secs);
                report(ctx, input, &step.id, "running", format!("Attente de {secs} s"), BTreeMap::new()).await?;
                ctx.timer(Duration::from_secs(secs)).await;
                let o = BTreeMap::from([("out".to_string(), value)]);
                report(ctx, input, &step.id, "ok", "Attente terminée", o.clone()).await?;
                store(&mut outputs, &step.id, &o);
            }
            Role::Bounds(policy) => {
                let (segment, verifies) = plan.bounded_segment(&step.id, |c| matches!(input.roles.get(&c.id), Some(Role::Verify)));
                done.extend(segment.iter().cloned());
                match bounded(ctx, input, &step.id, &policy, &segment, &verifies, value, &mut outputs).await? {
                    Ok(msg) => summary = msg,
                    Err(halt) => return Ok(Err(halt)),
                }
            }
            Role::Normal | Role::Verify => {
                let outcome = run_card(ctx, input, resolved, value).await?;
                if !outcome.ok {
                    let failure = format!("{} : {}", step.label, outcome.message);
                    // Une carte en erreur qui transmet quand même un résultat laisse sa chance à la suite.
                    if outcome.outputs.is_empty() {
                        return Ok(Err(Halt::Failed(failure)));
                    }
                    summary = format!("Flux terminé, à reprendre : {failure}");
                }
                store(&mut outputs, &step.id, &outcome.outputs);
            }
        }
    }
    if !input.alert.is_empty() {
        summary = format!("{summary} · {}", input.alert);
    }
    Ok(Ok(summary))
}

/// Automatisation bornée : les éléments passent par paliers, chaque séquence est vérifiée,
/// un incident fait redescendre (ou repasser en validation humaine) et arrête la suite.
#[allow(clippy::too_many_arguments)]
async fn bounded(
    ctx: &mut WorkflowContext<FlowWorkflow>,
    input: &RunInput,
    bounds_id: &str,
    policy: &BoundsPolicy,
    segment: &[String],
    verifies: &[String],
    value: Value,
    outputs: &mut Outputs,
) -> WorkflowResult<Result<String, Halt>> {
    let items = match value {
        Value::Array(a) => a,
        Value::Null => vec![],
        other => vec![other],
    };
    let key = BoundsKey { project: input.project, card_id: bounds_id.to_string() };
    let mut state = ctx.execute_activity(Activities::load_bounds, key, opts()).await?;
    let save = |state: &school_agent_core::BoundsState, processed: usize| SaveBoundsCall {
        project: input.project,
        run_id: input.run_id.clone(),
        card_id: bounds_id.to_string(),
        state: state.clone(),
        policy: policy.clone(),
        processed,
        remaining: items.len() - processed,
    };

    let mode=input.plan.card(bounds_id).and_then(|c|c.config.get("review_mode")).and_then(Value::as_str).unwrap_or("auto");
    let mut processed = 0usize;
    let mut sequences = 0u32;
    let mut saved_eur = 0.0f64;
    let mut incident: Option<String> = None;
    let mut halted: Option<Halt> = None;

    while processed < items.len() {
        if let Some(r) = stopped(ctx) {
            halted = Some(Halt::Stopped(r));
            break;
        }
        if state.needs_approval {
            ctx.execute_activity(Activities::save_bounds, save(&state, processed), opts()).await?;
            report(ctx, input, bounds_id, "waiting", "Validation humaine requise avant de reprendre", BTreeMap::new()).await?;
            match wait_decision(ctx, bounds_id).await? {
                None => {
                    halted = Some(Halt::Stopped(stopped(ctx).unwrap_or_default()));
                    break;
                }
                Some(false) => {
                    halted = Some(Halt::Stopped("Reprise refusée".into()));
                    break;
                }
                Some(true) => state.record_approval("Reprise validée"),
            }
        }

        let n = state.batch_size(policy, items.len() - processed).max(1);
        let batch: Vec<Value> = items[processed..processed + n].to_vec();
        let tier = state.tier_label(policy);
        report(
            ctx,
            input,
            bounds_id,
            "running",
            format!("Palier {tier} : séquence de {n} élément(s)"),
            BTreeMap::from([("out".to_string(), Value::Array(batch.clone()))]),
        )
        .await?;
        outputs.insert((bounds_id.to_string(), "out".to_string()), Value::Array(batch));

        // La séquence : les cartes entre les Bornes et la Vérification.
        let mut seq_incident: Option<String> = None;
        outputs.retain(|(id, _), _| !segment.contains(id));
        for card in segment {
            let Some(v) = input_of(&input.plan, outputs, card) else { continue };
            let step = input.plan.card(card).expect("carte du segment");
            let (resolved,v) = match super::dynamic::resolve(step,v,&input.payload,outputs) {
                Ok(pair)=>pair,
                Err(e)=>{
                    report(ctx,input,card,"error",&e,BTreeMap::new()).await?;
                    seq_incident=Some(e);
                    break;
                }
            };
            let outcome = run_card(ctx, input, resolved, v).await?;
            if !outcome.ok {
                seq_incident = Some(outcome.message.clone());
                break;
            }
            if let Some(i) = &outcome.incident {
                seq_incident = Some(i.clone());
            }
            if verifies.contains(card) {
                saved_eur += outcome.outputs.get("out").and_then(|r| r.get("monthlyEurSaved")).and_then(Value::as_f64).unwrap_or(0.0);
            }
            store(outputs, card, &outcome.outputs);
        }
        processed += n;
        sequences += 1;

        let checks:Vec<_>=verifies.iter().filter_map(|id|outputs.get(&(id.clone(),"out".into()))).cloned().collect();
        if mode!="auto" && (checks.is_empty() || checks.len()!=verifies.len() || checks.iter().any(|v|v["processed"].as_u64().unwrap_or(0)==0)){
            seq_incident.get_or_insert_with(||"Aucune preuve de vérification complète du lot".into());
        }
        if let Some(reason) = seq_incident {
            let action = state.record_incident(policy, reason.clone());
            ctx.execute_activity(Activities::save_bounds, save(&state, processed), opts()).await?;
            let what = match action {
                IncidentAction::Demoted { .. } => format!("redescente au palier {}", state.tier_label(policy)),
                IncidentAction::HumanRequired => "validation humaine requise pour la suite".to_string(),
            };
            report(ctx, input, bounds_id, "incident", format!("Incident : {reason}. Suite arrêtée, {what}."), BTreeMap::new()).await?;
            incident = Some(reason);
            break;
        }

        let mut action=String::new();
        if mode!="auto"{
            let proof=json!({"mode":mode,"tier":tier,"size":n,"processed":processed,"remaining":items.len()-processed,
                "checks":checks,"confidence":state.confidence,"streak":state.streak,"policy":policy});
            let review=ctx.execute_activity(Activities::request_review,(input.project,input.run_id.clone(),bounds_id.to_owned(),sequences,proof),opts()).await?;
            report(ctx,input,bounds_id,"waiting",format!("Contrôle qualité du lot {sequences}"),BTreeMap::new()).await?;
            ctx.wait_condition(|s|s.stop.is_some()||s.reviews.contains_key(&review)).await?;
            if let Some(reason)=stopped(ctx){halted=Some(Halt::Stopped(reason));break;}
            action=ctx.state_mut(|s|s.reviews.remove(&review)).unwrap_or_default();
            if !matches!(action.as_str(),"hold"|"reduce"|"continue"){halted=Some(Halt::Stopped("Lot refusé".into()));break;}
        }
        let previous=state.tier;
        let mut promoted = state.record_success(policy, format!("Séquence de {n} réussie"));
        if matches!(action.as_str(),"hold"|"reduce"){
            if promoted{state.history.pop();}
            state.tier=if action=="reduce"{previous.saturating_sub(1)}else{previous};
            state.streak=0;
            promoted=false;
        }
        ctx.execute_activity(Activities::save_bounds, save(&state, processed), opts()).await?;
        if promoted {
            report(ctx, input, bounds_id, "running", format!("Confiance gagnée : palier {}", state.tier_label(policy)), BTreeMap::new()).await?;
        }
        if processed < items.len() && policy.observe_secs > 0 {
            ctx.timer(Duration::from_secs(policy.observe_secs as u64)).await;
        }
    }

    let remaining = items.len() - processed;
    let saved_eur = (saved_eur * 100.0).round() / 100.0;
    let text = match (&incident, &halted) {
        (Some(i), _) => format!("Arrêt après {processed} élément(s) : {i}. {remaining} restant(s) non traité(s)."),
        (None, Some(Halt::Stopped(r))) => format!("{r}, après {processed} élément(s), {remaining} restant(s)."),
        _ => format!("{processed} élément(s) traité(s) en {sequences} séquence(s), {saved_eur} €/mois économisés."),
    };
    let report_value = json!({
        "text": text, "processed": processed, "remaining": remaining, "sequences": sequences,
        "incident": incident, "tier": state.tier_label(policy), "confidence": state.confidence, "monthlyEurSaved": saved_eur,
    });
    // Le rapport de la séquence sort par les cartes de vérification vers la suite du flux.
    for v in verifies {
        outputs.insert((v.clone(), "out".to_string()), report_value.clone());
    }
    if incident.is_some() {
        ctx.state_mut(|s| s.incident = true);
    }
    let status = if incident.is_some() { "incident" } else if halted.is_some() { "stopped" } else { "ok" };
    report(ctx, input, bounds_id, status, text.clone(), BTreeMap::new()).await?;
    match halted {
        Some(h) => Ok(Err(h)),
        None => Ok(Ok(text)),
    }
}
