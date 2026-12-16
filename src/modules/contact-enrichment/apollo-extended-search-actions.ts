'use server';

// ============================================================
// Búsqueda extendida — acciones del navegador.
//
// Cada una lee la sesión (con «Ver como…» respetado) y, cuando toca un contacto,
// comprueba que la persona pueda verlo antes de cualquier lectura o gasto.
// ============================================================

import { createClient } from '@/lib/supabase/server';
import { canSeeContactCandidate } from './candidate-scope.server';
import { resolveCurrentActor } from './current-actor.server';
import {
  decideExtendedSearch,
  readCandidateExtendedSearches,
  readExtendedSearchSettings,
  saveExtendedSearchSettings,
  startExtendedSearch,
  takeFinishedExtendedSearchToasts,
  type ExtendedSearchRow,
  type ExtendedSearchSettings,
  type FinishedExtendedSearchToast,
} from './apollo-extended-search.server';
import type { ExtendedSearchChannel } from './apollo-extended-search-core';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isChannel(value: unknown): value is ExtendedSearchChannel {
  return value === 'email' || value === 'phone';
}

async function activeUserId(): Promise<string | null> {
  const actor = await resolveCurrentActor();
  return actor?.active ? actor.internalUserId : null;
}

async function canSee(candidateId: string): Promise<boolean> {
  if (!UUID.test(candidateId)) return false;
  try {
    return await canSeeContactCandidate(await createClient(), candidateId);
  } catch {
    return false;
  }
}

const UNAVAILABLE: ExtendedSearchSettings = { available: false, enabled: false, introSeen: true };

export async function getMyExtendedSearchSettingsAction(): Promise<ExtendedSearchSettings> {
  const userId = await activeUserId();
  if (!userId) return UNAVAILABLE;
  return readExtendedSearchSettings(userId);
}

/** Activa o desactiva, y/o deja constancia de que vio la explicación. */
export async function setMyExtendedSearchSettingsAction(input: {
  enabled?: boolean;
  introSeen?: boolean;
}): Promise<ExtendedSearchSettings> {
  const userId = await activeUserId();
  if (!userId) return UNAVAILABLE;
  const enabled = typeof input?.enabled === 'boolean' ? input.enabled : undefined;
  await saveExtendedSearchSettings(userId, { enabled, introSeen: input?.introSeen === true });
  return readExtendedSearchSettings(userId);
}

export async function getCandidateExtendedSearchesAction(
  candidateId: string,
): Promise<Partial<Record<ExtendedSearchChannel, ExtendedSearchRow>>> {
  const userId = await activeUserId();
  if (!userId || !(await canSee(candidateId))) return {};
  const settings = await readExtendedSearchSettings(userId);
  if (!settings.available) return {};
  return readCandidateExtendedSearches(userId, candidateId);
}

export async function startExtendedSearchAction(input: {
  candidateId: string;
  channel: ExtendedSearchChannel;
}): Promise<{ ok: true; search: ExtendedSearchRow } | { ok: false; errorCode: string; message?: string }> {
  const userId = await activeUserId();
  if (!userId) return { ok: false, errorCode: 'forbidden' };
  if (!isChannel(input?.channel)) return { ok: false, errorCode: 'unavailable' };
  if (!(await canSee(input.candidateId))) return { ok: false, errorCode: 'forbidden' };
  return startExtendedSearch(userId, input.candidateId, input.channel);
}

export async function decideExtendedSearchAction(input: {
  searchId: string;
  candidateId: string;
  decision: 'save' | 'discard';
}): Promise<{ ok: true } | { ok: false; errorCode: string }> {
  const userId = await activeUserId();
  if (!userId) return { ok: false, errorCode: 'forbidden' };
  if (!UUID.test(input?.searchId ?? '')) return { ok: false, errorCode: 'not_found' };
  if (input.decision !== 'save' && input.decision !== 'discard') return { ok: false, errorCode: 'unavailable' };
  if (!(await canSee(input.candidateId))) return { ok: false, errorCode: 'forbidden' };
  return decideExtendedSearch(userId, input.searchId, input.candidateId, input.decision);
}

/** Avisos emergentes pendientes (y cuántas búsquedas siguen en curso). */
export async function takeMyFinishedExtendedSearchesAction(): Promise<{
  toasts: FinishedExtendedSearchToast[];
  pending: number;
}> {
  const userId = await activeUserId();
  if (!userId) return { toasts: [], pending: 0 };
  const settings = await readExtendedSearchSettings(userId);
  if (!settings.available) return { toasts: [], pending: 0 };
  return takeFinishedExtendedSearchToasts(userId);
}
