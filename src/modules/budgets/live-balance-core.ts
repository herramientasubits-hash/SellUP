/**
 * Saldo real del proveedor como cupo (dueña 16-12) — reglas (puro).
 *
 * Apollo y Lusha informan por API cuántos créditos le quedan a la cuenta de
 * SellUp. Ese saldo, menos lo gastado desde que se leyó y lo reservado en curso,
 * es el cupo: ya no un número escrito a mano que se queda corto o viejo.
 */

import { formatInAppZone } from '@/lib/format-date';

export const LIVE_BALANCE_PROVIDERS = ['apollo', 'lusha'] as const;
export type LiveBalanceProvider = (typeof LIVE_BALANCE_PROVIDERS)[number];

/** Cuánto vale una lectura antes de volver a preguntarle al proveedor. */
export const LIVE_BALANCE_FRESH_MS = 10 * 60 * 1000;

/** Umbrales del aviso: % del total que queda. */
export const LIVE_BALANCE_ALERT_THRESHOLDS = [20, 10] as const;
export const LIVE_BALANCE_PACE_DAYS = 14;
const DAY_MS = 86_400_000;

export interface ProviderBalanceReading {
  remaining: number;
  /** Total del ciclo; `null` cuando el saldo viene de lo guardado. */
  total: number | null;
  /** Desde cuándo hay que descontar lo gastado. */
  readAt: string;
  source: 'live' | 'last_known';
}

export function isLiveBalanceProvider(providerKey: string): providerKey is LiveBalanceProvider {
  return (LIVE_BALANCE_PROVIDERS as readonly string[]).includes(providerKey);
}

/**
 * Un saldo guardado sirve hasta que termina el ciclo en que se leyó: después el
 * proveedor renovó los créditos y ese número ya no dice nada.
 */
export function isLastKnownUsable(input: { readAt: string; billingPeriodEnd: string | null }, now: Date): boolean {
  const readAt = Date.parse(input.readAt);
  if (!Number.isFinite(readAt)) return false;
  const end = input.billingPeriodEnd ? Date.parse(input.billingPeriodEnd) : Number.NaN;
  if (!Number.isFinite(end)) return true;
  return now.getTime() < end || readAt >= end;
}

/** Puede quedar negativo: muestra el sobregasto, sin recortarlo. */
export function resolveAvailableFromReading(input: { remaining: number; spentSince: number; reserved: number }): number {
  return input.remaining - input.spentSince - input.reserved;
}

export interface LiveBalanceAlert {
  proveedor: string;
  umbral: (typeof LIVE_BALANCE_ALERT_THRESHOLDS)[number];
  porcentaje: number;
  quedan: number;
  total: number;
  /** Día estimado en que se agota (YYYY-MM-DD); `null` si renueva antes o no hay gasto. */
  agotamiento: string | null;
  renovacion: string | null;
}

export function evaluateLiveBalanceAlert(
  input: {
    proveedor: string;
    remaining: number;
    total: number | null;
    spentLast14Days: number;
    billingPeriodEnd: string | null;
  },
  now: Date,
): LiveBalanceAlert | null {
  if (input.total === null || !(input.total > 0)) return null;
  const quedan = Math.max(0, input.remaining);
  const exact = (quedan / input.total) * 100;
  const umbral = [...LIVE_BALANCE_ALERT_THRESHOLDS].reverse().find((t) => exact <= t);
  if (!umbral) return null;

  const renewal = input.billingPeriodEnd ? Date.parse(input.billingPeriodEnd) : Number.NaN;
  const hasFutureRenewal = Number.isFinite(renewal) && renewal > now.getTime();
  const pace = input.spentLast14Days / LIVE_BALANCE_PACE_DAYS;
  const runsOutAt = pace > 0 && quedan > 0 ? now.getTime() + (quedan / pace) * DAY_MS : null;
  const beforeRenewal = runsOutAt !== null && (!hasFutureRenewal || runsOutAt < renewal);

  return {
    proveedor: input.proveedor,
    umbral,
    porcentaje: Math.round(exact),
    quedan,
    total: input.total,
    agotamiento: beforeRenewal ? new Date(runsOutAt).toISOString().slice(0, 10) : null,
    renovacion: hasFutureRenewal ? new Date(renewal).toISOString().slice(0, 10) : null,
  };
}

/** Título fijo por proveedor y umbral: sirve para no repetir el aviso en el mes. */
export function liveBalanceAlertTitle(alert: Pick<LiveBalanceAlert, 'proveedor' | 'umbral'>): string {
  return `A ${alert.proveedor} le queda menos del ${alert.umbral} % de sus créditos`;
}

const longDate = (day: string) =>
  formatInAppZone(`${day}T12:00:00Z`, { day: 'numeric', month: 'long', year: 'numeric' });

export function liveBalanceAlertMessage(alert: LiveBalanceAlert): string {
  const fmt = (n: number) => n.toLocaleString('es-CO', { maximumFractionDigits: 0 });
  return [
    `Quedan ${fmt(alert.quedan)} de ${fmt(alert.total)} créditos (${alert.porcentaje} %).`,
    alert.quedan === 0 ? 'Las búsquedas que lo usan están bloqueadas.' : null,
    alert.agotamiento ? `Al ritmo de los últimos ${LIVE_BALANCE_PACE_DAYS} días se agotan cerca del ${longDate(alert.agotamiento)}.` : null,
    alert.renovacion ? `La cuenta renueva el ${longDate(alert.renovacion)}.` : null,
  ]
    .filter(Boolean)
    .join(' ');
}
