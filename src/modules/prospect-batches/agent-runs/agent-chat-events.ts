/**
 * Señales del navegador entre la bandeja flotante y el chat del Agente IA
 * (AGENT1-RUNS-INSIDE-CHAT-1).
 *
 * La pestaña «Búsquedas» vive DENTRO del cajón del chat. La bandeja (shell) no
 * conoce al cajón, así que pide abrirlo con un evento; el cajón que esté montado
 * lo marca como atendido. Si ninguno lo atiende (la pantalla actual no tiene el
 * asistente), la bandeja lleva a Empresas con `?agentView=runs` y el cajón se
 * abre ahí en esa pestaña.
 */

import type { RumboBulkMode, RumboBulkSelection } from '@/modules/prospect-batches/rumbo-bulk/rumbo-bulk-core';

export const AGENT_CHAT_OPEN_RUNS_EVENT = 'sellup:agent-chat:open-runs';
export const AGENT_CHAT_VIEW_PARAM = 'agentView';
export const AGENT_CHAT_RUNS_VIEW = 'runs';
/** Pantalla que monta el asistente «Generar con IA». */
export const AGENT_CHAT_HOME_PATH = '/accounts';

export type AgentChatOpenRunsDetail = { handled: boolean };

/** Pide abrir el chat en «Búsquedas». Devuelve si algún cajón montado lo atendió. */
export function requestOpenAgentRunsInChat(): boolean {
  if (typeof window === 'undefined') return false;
  const detail: AgentChatOpenRunsDetail = { handled: false };
  window.dispatchEvent(new CustomEvent<AgentChatOpenRunsDetail>(AGENT_CHAT_OPEN_RUNS_EVENT, { detail }));
  return detail.handled;
}

/** Ruta de respaldo cuando la pantalla actual no tiene el asistente. */
export function agentRunsFallbackHref(): string {
  return `${AGENT_CHAT_HOME_PATH}?${AGENT_CHAT_VIEW_PARAM}=${AGENT_CHAT_RUNS_VIEW}`;
}

/**
 * «Buscar competidores» desde una cuenta (auditoría 21-10, Fase C): abre el chat
 * con una conversación nueva de «Competidores de una empresa» y esa cuenta como
 * referencia. Arma la ficha como si la persona la hubiera elegido en la lista.
 */
export const AGENT_CHAT_OPEN_COMPETITORS_EVENT = 'sellup:agent-chat:open-competitors';

export type AgentChatOpenCompetitorsDetail = { handled: boolean; accountId: string; prefill?: AgentChatReferencePrefill };

/** Pide abrir el chat en Competidores con la cuenta. Devuelve si algún cajón lo atendió. */
export function requestOpenCompetitorsInChat(accountId: string): boolean {
  return requestOpenReferenceSearchInChat({ mode: 'competitors', accountId });
}

/**
 * Feedback 04-12 — buscar competidores o proveedores de CUALQUIER empresa: una cuenta
 * de SellUp (`accountId`) o sólo su nombre (una empresa de HubSpot, aunque la lleve
 * otra persona: no se toma esa empresa, se buscan otras que sí se pueden tomar).
 */
export type ReferenceSearchMode = 'competitors' | 'suppliers';

export interface AgentChatReferencePrefill {
  mode: ReferenceSearchMode;
  accountId?: string | null;
  name?: string | null;
  countryCode?: string | null;
}

/** Parámetros de la dirección cuando la pantalla actual no tiene el asistente. */
export const AGENT_CHAT_REFERENCE_PARAMS = {
  mode: 'rumboBuscar',
  accountId: 'rumboCuenta',
  name: 'rumboEmpresa',
  countryCode: 'rumboPais',
} as const;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_REFERENCE_NAME = 120;

/** Normaliza lo que llega (evento o dirección); `null` si no sirve. */
export function normalizeReferencePrefill(raw: Partial<AgentChatReferencePrefill> | null | undefined): AgentChatReferencePrefill | null {
  if (!raw || (raw.mode !== 'competitors' && raw.mode !== 'suppliers')) return null;
  const accountId = raw.accountId && UUID_RE.test(raw.accountId) ? raw.accountId : null;
  const name = (raw.name ?? '').replace(/\s+/g, ' ').trim().slice(0, MAX_REFERENCE_NAME) || null;
  const countryCode = raw.countryCode && /^[A-Za-z]{2}$/.test(raw.countryCode) ? raw.countryCode.toUpperCase() : null;
  if (!accountId && !name) return null;
  return { mode: raw.mode, accountId, name, countryCode };
}

/** Pide abrir el chat con la búsqueda armada. Devuelve si algún cajón montado lo atendió. */
export function requestOpenReferenceSearchInChat(prefill: AgentChatReferencePrefill): boolean {
  if (typeof window === 'undefined') return false;
  const detail: AgentChatOpenCompetitorsDetail = { handled: false, accountId: prefill.accountId ?? '', prefill };
  window.dispatchEvent(new CustomEvent<AgentChatOpenCompetitorsDetail>(AGENT_CHAT_OPEN_COMPETITORS_EVENT, { detail }));
  return detail.handled;
}

/** Ruta de respaldo: Empresas abre el asistente con la búsqueda armada. */
export function referenceSearchFallbackHref(prefill: AgentChatReferencePrefill): string {
  const params = new URLSearchParams({ [AGENT_CHAT_REFERENCE_PARAMS.mode]: prefill.mode });
  if (prefill.accountId) params.set(AGENT_CHAT_REFERENCE_PARAMS.accountId, prefill.accountId);
  if (prefill.name) params.set(AGENT_CHAT_REFERENCE_PARAMS.name, prefill.name);
  if (prefill.countryCode) params.set(AGENT_CHAT_REFERENCE_PARAMS.countryCode, prefill.countryCode);
  return `${AGENT_CHAT_HOME_PATH}?${params.toString()}`;
}

/** Lee (y devuelve sin ellos) los parámetros de la dirección. */
export function readReferencePrefillParams(search: string): { prefill: AgentChatReferencePrefill | null; rest: string } {
  const params = new URLSearchParams(search);
  const P = AGENT_CHAT_REFERENCE_PARAMS;
  const prefill = normalizeReferencePrefill({
    mode: params.get(P.mode) as ReferenceSearchMode,
    accountId: params.get(P.accountId),
    name: params.get(P.name),
    countryCode: params.get(P.countryCode),
  });
  for (const key of Object.values(P)) params.delete(key);
  const rest = params.toString();
  return { prefill, rest: rest ? `?${rest}` : '' };
}

/**
 * Propuesta 17-12 — Lista de empresas: con empresas marcadas, «Buscar con Rumbo IA» abre
 * Árbol, Competidores, Proveedores o Enriquecer en HubSpot con esas empresas, sin la tabla.
 * `single`: una sola marcada → Enriquecer «para una empresa», ya puesta (sin preguntar cuál).
 */
export const AGENT_CHAT_OPEN_RUMBO_BULK_EVENT = 'sellup:agent-chat:open-rumbo-bulk';

export interface AgentChatBulkPrefill {
  mode: RumboBulkMode;
  selection: RumboBulkSelection;
  single?: boolean;
}

export type AgentChatOpenRumboBulkDetail = { handled: boolean; prefill: AgentChatBulkPrefill };

/** Pide abrir el chat con el flujo por lotes ya armado. Devuelve si algún cajón lo atendió. */
export function requestOpenRumboBulkInChat(prefill: AgentChatBulkPrefill): boolean {
  if (typeof window === 'undefined') return false;
  const detail: AgentChatOpenRumboBulkDetail = { handled: false, prefill };
  window.dispatchEvent(new CustomEvent<AgentChatOpenRumboBulkDetail>(AGENT_CHAT_OPEN_RUMBO_BULK_EVENT, { detail }));
  return detail.handled;
}
