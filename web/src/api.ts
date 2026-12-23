import type { CardKind } from "./types/generated/CardKind";
import type { CardFamily } from "./types/generated/CardFamily";
import type { PortType } from "./types/generated/PortType";
import { locale, t } from "@/i18n";

export type Catalog = {
  cards: CardKind[];
  portTypes: { id: PortType; label: string; color: string }[];
  families: { id: CardFamily; label: string }[];
  /** Objectifs Minecraft prédéfinis : une zone toute faite (Condition puis actions). */
  objectives: Objective[];
  /** Textes du wiki des combos, du français vers l'anglais. */
  wikiEn?: Record<string, string>;
};
export type Objective = { id: string; label: string; theme: string; description: string; rule: string; steps: [kind: string, config: unknown][] };

export type Role = "owner" | "admin" | "editor" | "reader";
export type Team = {id:string; name:string; role:Role; members:{email:string; role:Role}[]};
export type Project = {
  id: string;
  name: string;
  createdAt: string;
  betaBounded: boolean;
  ownerId: string | null;
  teamId: string | null;
  role: Role;
  visibility: "private" | "demo";
};

export type User = { id: string; email: string; isAdmin: boolean };
export type Me = { user: User | null; providers: { google: boolean; github: boolean }; inviteRequired: boolean };
export type AdminUser = User & { createdAt: string; password: boolean; google: boolean; github: boolean; projects: number };

export type RunSummary = { status: string; message: string | null; at: string };
export type ProjectState = { id: string; editedAt: string | null; running: number; pendingProposals: number; lastRun: RunSummary | null };
export type RecentRun = {
  id: string;
  projectId: string;
  projectName: string;
  trigger: string;
  status: string;
  message: string | null;
  startedAt: string;
  endedAt: string | null;
};
export type Dashboard = { projects: ProjectState[]; recentRuns: RecentRun[] };


async function json<T>(res: Response): Promise<T> {
  // Session expirée : on revient à l'écran de connexion.
  if (res.status === 401 && !res.url.includes("/api/auth/")) dispatchEvent(new Event("school-agent:logout"));
  if (!res.ok) {
    const text = await res.text();
    let msg = text;
    try {
      msg = (JSON.parse(text) as { error?: string }).error ?? text;
    } catch {
      /* texte brut */
    }
    throw new Error(msg || t("Erreur {0}", res.status));
  }
  if (res.status === 204) return undefined as T;
  return res.json() as Promise<T>;
}

const send = <T>(url: string, method: string, body?: unknown) =>
  fetch(url, {
    method,
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  }).then((r) => json<T>(r));

export type Grant = { id:string; name:string; authorizedAt:string; lastUsedAt:string|null; expiresAt:string; canManage:boolean; canBounds:boolean; canEdit:boolean };
export type Invitation={id:string;teamId:string;teamName:string;sender:string;email:string;role:Role;incoming:boolean;expiresAt:string};
export type SourceCard={label:string;kind:string;type:string;mode:string;access?:string;fields:string[]|null;config:{environmentId:string;capabilityId:string}};
export type Palette={builtins:string[];inbound:boolean;sources:{id:string;name:string;kind:string;error:string|null;cards:SourceCard[]}[]};
export type Review={id:string;batch:number;cardId:string;runId:string;pending:boolean;decision:string|null;reason:string|null;recommendation?:{reason:string};evidence:{tier:string;size:number;remaining:number;mode:string;checks:{processed:number;errors:number}[]}};
export type ChatReply = { ok: boolean; reply: string; added: number; zone?: string | null; tokens?: number };
/** Un événement du bot : ordre reçu, réponse, étape de l'agent, erreur… */
export type BotEvent = { time: string; order?: number; type: string; who?: string; text: string };
export const api = {
  chat: (id: string, text: string, mode: "act" | "program") => send<ChatReply>(`/api/projects/${id}/chat`, "POST", { text, mode }),
  addObjective: (id: string, objective: string, where: { zone?: string; at?: { x: number; y: number } }) => send<{ zone: string }>(`/api/projects/${id}/objectives`, "POST", { objective, ...where }),
  botActivity: (id: string) => send<{ events: BotEvent[] }>(`/api/projects/${id}/bot/activity`, "GET"),
  palette:(id:string)=>send<Palette>("/api/projects/"+id+"/palette","GET"),
  hook:(id:string,card:string)=>send<{url:string|null}>(`/api/projects/${id}/hooks/${encodeURIComponent(card)}`,"GET"),
  newHook:(id:string,card:string)=>send<{url:string}>(`/api/projects/${id}/hooks/${encodeURIComponent(card)}`,"POST"),
  reviews:(id:string)=>send<Review[]>("/api/projects/"+id+"/reviews","GET"),
  review:(id:string,review:string,action:string)=>send<unknown>("/api/projects/"+id+"/reviews/"+review,"POST",{action}),
  invitations:()=>send<Invitation[]>("/api/invitations","GET"),
  invite:(team_id:string,email:string,role:Role)=>send<unknown>("/api/invitations","POST",{team_id,email,role}),
  respond:(id:string,action:string)=>send<void>("/api/invitations/"+id,"POST",{action}),
  permission:(id:string,key:"canManage"|"canBounds",enabled:boolean)=>send<void>("/api/connectors/"+id,"PATCH",{[key]:enabled}),
  connectors: () => send<{ url:string; grants:Grant[] }>("/api/connectors","GET"),
  editGrant: (id:string,canEdit:boolean) => send<void>("/api/connectors/"+id,"PATCH",{canEdit}),
  revokeGrant: (id:string) => send<void>("/api/connectors/"+id,"DELETE"),
  me: () => fetch("/api/auth/me").then((r) => json<Me>(r)),
  login: (email: string, password: string) => send<{ user: User }>("/api/auth/login", "POST", { email, password }),
  signup: (email: string, password: string, invite?: string) =>
    send<{ user: User }>("/api/auth/signup", "POST", { email, password, invite }),
  logout: () => send<void>("/api/auth/logout", "POST"),
  changePassword: (current: string, newPassword: string) =>
    send<void>("/api/auth/password", "POST", { current, newPassword }),
  adminUsers: () => fetch("/api/admin/users").then((r) => json<AdminUser[]>(r)),
  adminPatchUser: (id: string, patch: { isAdmin?: boolean }) => send<void>(`/api/admin/users/${id}`, "PATCH", patch),
  adminDeleteUser: (id: string) => send<void>(`/api/admin/users/${id}`, "DELETE"),
  dashboard: () => fetch("/api/dashboard").then((r) => json<Dashboard>(r)),
  catalog: () => fetch("/api/catalog").then((r) => json<Catalog>(r)),
  projects: () => fetch("/api/projects").then((r) => json<Project[]>(r)),
  project: (id: string) => fetch(`/api/projects/${id}`).then((r) => json<Project>(r)),
  teams: () => send<Team[]>("/api/teams","GET"),
  createTeam: (name:string) => send<{id:string}>("/api/teams","POST",{name}),
  member: (team:string,email:string,role:Role|null) => send<void>(`/api/teams/${team}/members`,"PUT",{email,role}),
  createProject: (name:string,teamId?:string) => send<Project>("/api/projects","POST",{name,teamId}),
  copy: (id:string) => send<Project>(`/api/projects/${id}/copy`,"POST"),
  remove: (id:string) => send<void>(`/api/projects/${id}`,"DELETE"),
  archive: (id:string) => send<unknown>(`/api/projects/${id}`,"PATCH",{archive:true}),
  archived: () => send<Project[]>("/api/archive","GET"),
  restore: (id:string) => send<void>(`/api/archive/${id}`,"POST"),
  patchProject: (id: string, patch: { betaBounded?: boolean; name?:string; destination?:string }) => send<Project>(`/api/projects/${id}`, "PATCH", patch),
  engine: () => fetch("/api/engine").then((r) => json<{ ready: boolean }>(r)),
  startRun: (id: string, trigger: string, payload: unknown) =>
    send<{ runId: string; workflowId: string }>(`/api/projects/${id}/runs`, "POST", { trigger, payload }),
  decide: (id: string, run: string, cardId: string, approved: boolean) =>
    send<void>(`/api/projects/${id}/runs/${run}/decision`, "POST", { cardId, approved }),
  stop: (id: string, zoneId?: string) => send<{ stopped: number }>(`/api/projects/${id}/stop`, "POST", { zoneId }),
  decideProposal: (id: string, proposal: string, approved: boolean) =>
    send<{ status: string; runId?: string }>(`/api/projects/${id}/proposals/${proposal}/decision`, "POST", { approved }),
  resetBounds: (id: string, card: string) => send<void>(`/api/projects/${id}/bounds/${card}/reset`, "POST"),
};

export const wsBase = () => `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws`;

export const euro = (n: number) =>
  n.toLocaleString(locale, { minimumFractionDigits: n < 100 ? 2 : 0, maximumFractionDigits: n < 100 ? 2 : 0 }) + " €";
