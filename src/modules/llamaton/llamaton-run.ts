// LLAMATON-1 — Una ronda de la corrida real (orquestación pura, todo por `deps`).
//
// La corrida empieza a las 8:00 Bogotá dentro del cron existente (decisión de la dueña
// 11-12) y sigue por rondas: cada ronda trabaja hasta su plazo y, si quedó trabajo, pide la
// siguiente en una función nueva. Al terminar la última, un aviso por persona.

import type { LlamatonSwitches } from './llamaton-flags';
import {
  baseResult,
  writeLlamatonFinalStatus,
  type LlamatonApplyContext,
  type LlamatonApplyDeps,
  type LlamatonApplyResult,
} from './llamaton-apply';
import { LLAMATON_MAX_ERROR_DAYS, llamatonShouldGiveUp } from './llamaton-retry';
import { buildLlamatonNotices } from './llamaton-notices';
import type { LlamatonCompanyPlan } from './llamaton-plan';
import type { LlamatonShadowReport } from './llamaton-shadow.server';
import type { SlackNotificationInput } from '@/modules/notifications/slack-notification-message';

/** Rondas como mucho por día (~4 min cada una): una tanda de ~400 empresas cabe de sobra. */
export const LLAMATON_MAX_ROUNDS = 40;
/** Errores que se arrastran entre rondas para no reintentarlos el mismo día. */
const MAX_SKIP_IDS = 500;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type LlamatonRoundRequest = {
  round: number;
  /** Id de la primera ronda: une las rondas de la misma corrida. `null` en la primera. */
  chainId: string | null;
  label: string | null;
  /** Empresas que fallaron hoy (o se dejaron de reintentar): no vuelven en la siguiente ronda. */
  skipIds: string[];
};

export type LlamatonRoundRecord = {
  chainId: string | null;
  round: number;
  label: string;
  results: LlamatonApplyResult[];
  remaining: number;
  finished: boolean;
  error: string | null;
};

export interface LlamatonRunDeps {
  switches: () => LlamatonSwitches;
  buildReport: () => Promise<LlamatonShadowReport>;
  resolveStatusValues: (switches: LlamatonSwitches) => Promise<LlamatonApplyContext['statusValues']>;
  apply: (plan: LlamatonCompanyPlan, ctx: LlamatonApplyContext) => Promise<LlamatonApplyResult>;
  /** Escribe «Fallido» en las que ya no se reintentan (no pasan por `apply`). */
  writeHubSpotStatus: LlamatonApplyDeps['writeHubSpotStatus'];
  /** Guarda la ronda; devuelve su id (la primera ronda pasa a ser el id de la corrida). */
  recordRound: (record: LlamatonRoundRecord) => Promise<string | null>;
  /** Resultados de las rondas anteriores de la misma corrida (para el aviso final). */
  loadChainResults: (chainId: string) => Promise<LlamatonApplyResult[]>;
  triggerNextRound: (request: LlamatonRoundRequest) => Promise<boolean>;
  /** Días seguidos con error (hasta ayer) por empresa de HubSpot. */
  loadErrorStreaks: (now: Date) => Promise<Map<string, number>>;
  growthRecipients: () => Promise<string[]>;
  notify: (userIds: string[], input: SlackNotificationInput, options: { key?: 'assignments' }) => Promise<number>;
  now: () => Date;
  nowMs: () => number;
}

export type LlamatonRoundOutcome =
  | { status: 'disabled' }
  | { status: 'unavailable'; message: string }
  | { status: 'ok'; chainId: string | null; processed: number; remaining: number; nextRound: boolean; notified: boolean };

export function parseLlamatonRoundRequest(body: unknown): LlamatonRoundRequest | null {
  if (!body || typeof body !== 'object') return null;
  const raw = body as Record<string, unknown>;
  const round = typeof raw.round === 'number' && Number.isInteger(raw.round) ? raw.round : null;
  if (round === null || round < 0 || round >= LLAMATON_MAX_ROUNDS) return null;
  const chainId = typeof raw.chainId === 'string' && UUID.test(raw.chainId) ? raw.chainId : null;
  if (round > 0 && !chainId) return null;
  const label = typeof raw.label === 'string' && raw.label.length <= 40 ? raw.label : null;
  const skipIds = Array.isArray(raw.skipIds)
    ? raw.skipIds.filter((id): id is string => typeof id === 'string' && /^\d{1,20}$/.test(id)).slice(0, MAX_SKIP_IDS)
    : [];
  return { round, chainId, label, skipIds };
}

async function sendNotices(label: string, results: LlamatonApplyResult[], deps: LlamatonRunDeps): Promise<void> {
  const notices = buildLlamatonNotices(label, results);
  for (const seller of notices.sellers) await deps.notify([seller.userId], seller.input, { key: 'assignments' });
  for (const previous of notices.previousOwners) await deps.notify([previous.userId], previous.input, { key: 'assignments' });
  if (notices.growth) {
    const recipients = await deps.growthRecipients();
    if (recipients.length > 0) await deps.notify(recipients, notices.growth, {});
  }
}

export async function runLlamatonRound(
  request: LlamatonRoundRequest,
  options: { deadlineMs: number },
  deps: LlamatonRunDeps,
): Promise<LlamatonRoundOutcome> {
  const switches = deps.switches();
  if (!switches.enabled) return { status: 'disabled' };
  const startedMs = deps.nowMs();
  const now = deps.now();

  const report = await deps.buildReport();
  if (report.status !== 'ok') {
    const message = `${report.failure.stage}${report.failure.httpStatus ? ` ${report.failure.httpStatus}` : ''}: ${report.failure.message ?? ''}`;
    await deps.recordRound({ chainId: request.chainId, round: request.round, label: request.label ?? '', results: [], remaining: 0, finished: true, error: message });
    return { status: 'unavailable', message };
  }
  const label = request.label ?? report.label;
  const statusValues = await deps.resolveStatusValues(switches);
  const ctx: LlamatonApplyContext = { label, runId: request.chainId, now, switches, statusValues };

  const skip = new Set(request.skipIds);
  const results: LlamatonApplyResult[] = [];
  // Decisión 12: tras 3 días seguidos con error ya no se reintenta (se mira una vez por corrida)
  // y queda «Fallido» en HubSpot para que salga de la cola (ST-3).
  if (request.round === 0) {
    const streaks = await deps.loadErrorStreaks(now);
    for (const plan of report.plans) {
      if (!llamatonShouldGiveUp(streaks.get(plan.hubspotCompanyId))) continue;
      skip.add(plan.hubspotCompanyId);
      const gaveUp: LlamatonApplyResult = {
        ...baseResult(plan),
        status: 'gave_up',
        error: `${streaks.get(plan.hubspotCompanyId)} días seguidos con error (tope ${LLAMATON_MAX_ERROR_DAYS})`,
      };
      results.push(await writeLlamatonFinalStatus(gaveUp, ctx, deps.writeHubSpotStatus));
    }
  }
  const queue = report.plans.filter((plan) => !skip.has(plan.hubspotCompanyId));
  const givenUp = results.length;
  let index = 0;
  for (; index < queue.length; index += 1) {
    if (deps.nowMs() - startedMs >= options.deadlineMs) break;
    results.push(await deps.apply(queue[index] as LlamatonCompanyPlan, ctx));
  }
  const remaining = queue.length - index;
  // Una ronda que no alcanzó a procesar ninguna no pide otra: la siguiente tampoco alcanzaría.
  const canContinue = remaining > 0 && results.length > givenUp && request.round + 1 < LLAMATON_MAX_ROUNDS;
  const finished = !canContinue;

  const roundId = await deps.recordRound({ chainId: request.chainId, round: request.round, label, results, remaining, finished, error: null });
  const chainId = request.chainId ?? roundId;

  let nextRound = false;
  if (canContinue && chainId) {
    const failed = results.filter((r) => r.status === 'error' || r.status === 'gave_up').map((r) => r.hubspotCompanyId);
    nextRound = await deps.triggerNextRound({
      round: request.round + 1,
      chainId,
      label,
      skipIds: [...request.skipIds, ...failed].slice(0, MAX_SKIP_IDS),
    });
  }

  // El aviso va una sola vez: en la última ronda (o si no se pudo pedir la siguiente).
  let notified = false;
  if (!nextRound) {
    // Las rondas anteriores ya guardadas (incluida ésta: se repite sin daño, gana la última).
    const previous = chainId && request.round > 0 ? await deps.loadChainResults(chainId) : [];
    await sendNotices(label, [...previous, ...results], deps);
    notified = true;
  }
  return { status: 'ok', chainId, processed: results.length, remaining, nextRound, notified };
}
