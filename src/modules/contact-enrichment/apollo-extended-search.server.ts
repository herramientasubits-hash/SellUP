// ============================================================
// Búsqueda extendida (waterfall de Apollo como último recurso) — servidor.
//
// Lanza la búsqueda, la cierra cuando Apollo responde (webhook o recuperación),
// registra lo que Apollo cobró, avisa (campanita + Slack) y guarda o descarta lo
// encontrado cuando la persona lo decide. Todo con la llave de servicio sobre las
// tablas de la migración 174; el acceso al contacto se comprueba antes.
//
// Sin 'use server' a propósito: las acciones viven en apollo-extended-search-actions.ts
// y el webhook llama directo a `completeExtendedSearchByRef`.
// ============================================================

import { randomUUID } from 'node:crypto';
import { createSupabaseAdminClient } from '@/lib/supabase/admin';
import { isApolloExtendedSearchEnabled } from '@/lib/feature-flags.server';
import { fetchApolloPhoneRevealWebhookResult, startApolloWaterfallMatch } from '@/server/integrations/apollo-client';
import { checkConfiguredProviderLimit } from '@/modules/budgets/budget-resolution';
import { configuredLimitMessage } from '@/modules/budgets/configured-limit-gate';
import { logProviderUsage } from '@/modules/usage-tracking/logging';
import { estimateProviderCreditCostUsd } from '@/modules/usage-tracking/provider-credit-cost';
import { notifySlackUsers } from '@/modules/notifications/slack-notify.server';
import {
  pushCandidatePhoneRevealToHubSpot,
  pushCandidateRevealToHubSpot,
} from './candidate-reveal-hubspot-push.server';
import {
  EXTENDED_SEARCH_EXPECTED_CREDITS,
  EXTENDED_SEARCH_NOTIFICATION_TYPE,
  EXTENDED_SEARCH_OPERATION_KEY,
  EXTENDED_SEARCH_EXPIRE_AFTER_MS,
  EXTENDED_SEARCH_RECOVERY_AFTER_MS,
  buildExtendedSearchNotification,
  buildWaterfallMatchParams,
  interpretWaterfallRecovery,
  interpretWaterfallStart,
  parseWaterfallResult,
  resolveExtendedSearchWebhookUrl,
  type ExtendedSearchChannel,
  type ExtendedSearchStatus,
} from './apollo-extended-search-core';

const SETTINGS_TABLE = 'apollo_extended_search_settings';
const SEARCHES_TABLE = 'apollo_extended_searches';

const SEARCH_SELECT =
  'id, requested_by, candidate_id, channel, status, webhook_ref, apollo_request_id, found_value, credits_consumed, cost_usd, error_code, created_at, completed_at';

// ── Tipos ────────────────────────────────────────────────────

export interface ExtendedSearchSettings {
  /** Bandera encendida y tablas creadas. */
  available: boolean;
  enabled: boolean;
  introSeen: boolean;
}

export interface ExtendedSearchRow {
  id: string;
  requestedBy: string;
  candidateId: string;
  channel: ExtendedSearchChannel;
  status: ExtendedSearchStatus;
  webhookRef: string;
  apolloRequestId: string | null;
  foundValue: string | null;
  creditsConsumed: number | null;
  costUsd: number | null;
  errorCode: string | null;
  createdAt: string;
  completedAt: string | null;
}

export type StartExtendedSearchResult =
  | { ok: true; search: ExtendedSearchRow }
  /** `message`: la causa con sus cifras, cuando el código solo no alcanza. */
  | { ok: false; errorCode: string; message?: string };

function mapRow(row: Record<string, unknown>): ExtendedSearchRow {
  const num = (value: unknown): number | null =>
    value === null || value === undefined || !Number.isFinite(Number(value)) ? null : Number(value);
  return {
    id: row.id as string,
    requestedBy: row.requested_by as string,
    candidateId: row.candidate_id as string,
    channel: row.channel as ExtendedSearchChannel,
    status: row.status as ExtendedSearchStatus,
    webhookRef: row.webhook_ref as string,
    apolloRequestId: (row.apollo_request_id as string | null) ?? null,
    foundValue: (row.found_value as string | null) ?? null,
    creditsConsumed: num(row.credits_consumed),
    costUsd: num(row.cost_usd),
    errorCode: (row.error_code as string | null) ?? null,
    createdAt: row.created_at as string,
    completedAt: (row.completed_at as string | null) ?? null,
  };
}

function str(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

// ── Preferencia de la persona ────────────────────────────────

export async function readExtendedSearchSettings(userId: string): Promise<ExtendedSearchSettings> {
  if (!isApolloExtendedSearchEnabled()) return { available: false, enabled: false, introSeen: true };
  const admin = createSupabaseAdminClient();
  const { data, error } = await admin
    .from(SETTINGS_TABLE)
    .select('enabled, intro_seen_at')
    .eq('internal_user_id', userId)
    .maybeSingle();
  // Tabla sin crear (migración 174 sin aplicar) ⇒ la función no existe todavía.
  if (error) return { available: false, enabled: false, introSeen: true };
  const row = data as { enabled: boolean; intro_seen_at: string | null } | null;
  return { available: true, enabled: row?.enabled === true, introSeen: !!row?.intro_seen_at };
}

export async function saveExtendedSearchSettings(
  userId: string,
  input: { enabled?: boolean; introSeen?: boolean },
): Promise<boolean> {
  if (!isApolloExtendedSearchEnabled()) return false;
  const admin = createSupabaseAdminClient();
  const now = new Date().toISOString();
  const { data: current } = await admin
    .from(SETTINGS_TABLE)
    .select('enabled, intro_seen_at')
    .eq('internal_user_id', userId)
    .maybeSingle();
  const prev = current as { enabled: boolean; intro_seen_at: string | null } | null;
  const { error } = await admin.from(SETTINGS_TABLE).upsert(
    {
      internal_user_id: userId,
      enabled: input.enabled ?? prev?.enabled ?? false,
      intro_seen_at: input.introSeen ? (prev?.intro_seen_at ?? now) : (prev?.intro_seen_at ?? null),
      updated_at: now,
    },
    { onConflict: 'internal_user_id' },
  );
  return !error;
}

// ── Contacto ─────────────────────────────────────────────────

const CANDIDATE_SELECT = `id, full_name, first_name, last_name, email, phone, linkedin_url, apollo_person_id, enrichment_metadata,
   run:contact_enrichment_runs ( company_name, company_domain, account:account_id ( domain ) )`;

interface CandidateForSearch {
  id: string;
  fullName: string | null;
  firstName: string | null;
  lastName: string | null;
  email: string | null;
  phone: string | null;
  linkedinUrl: string | null;
  apolloPersonId: string | null;
  organizationName: string | null;
  domain: string | null;
  enrichmentMetadata: Record<string, unknown>;
}

function one<T>(value: unknown): T | null {
  return (Array.isArray(value) ? value[0] : value) as T | null;
}

async function loadCandidate(candidateId: string): Promise<CandidateForSearch | null> {
  const admin = createSupabaseAdminClient();
  const { data, error } = await admin.from('contact_enrichment_candidates').select(CANDIDATE_SELECT).eq('id', candidateId).maybeSingle();
  if (error || !data) return null;
  const r = data as Record<string, unknown>;
  const run = one<{ company_name: string | null; company_domain: string | null; account: unknown }>(r.run);
  const account = one<{ domain: string | null }>(run?.account);
  const metadata = (r.enrichment_metadata as Record<string, unknown> | null) ?? {};
  const phoneMeta = (metadata.phone as { number?: string | null } | null) ?? null;
  return {
    id: r.id as string,
    fullName: str(r.full_name),
    firstName: str(r.first_name),
    lastName: str(r.last_name),
    email: str(r.email),
    phone: str(r.phone) ?? str(phoneMeta?.number),
    linkedinUrl: str(r.linkedin_url),
    apolloPersonId: str(r.apollo_person_id),
    organizationName: str(run?.company_name),
    domain: str(account?.domain) ?? str(run?.company_domain),
    enrichmentMetadata: metadata,
  };
}

// ── Lanzar ───────────────────────────────────────────────────

/**
 * Lanza la búsqueda extendida de UN dato. Quien llama ya comprobó la sesión y
 * que la persona puede ver el contacto. Falla cerrado: sin bandera, sin activarla,
 * sin presupuesto o sin URL del webhook no se llama a Apollo.
 */
export async function startExtendedSearch(
  userId: string,
  candidateId: string,
  channel: ExtendedSearchChannel,
): Promise<StartExtendedSearchResult> {
  const settings = await readExtendedSearchSettings(userId);
  if (!settings.available) return { ok: false, errorCode: 'disabled' };
  if (!settings.enabled) return { ok: false, errorCode: 'not_enabled_for_user' };

  const candidate = await loadCandidate(candidateId);
  if (!candidate) return { ok: false, errorCode: 'not_found' };
  if ((channel === 'email' && candidate.email) || (channel === 'phone' && candidate.phone)) {
    return { ok: false, errorCode: 'already_has_value' };
  }

  const ref = randomUUID();
  const webhookUrl = resolveExtendedSearchWebhookUrl({
    explicitUrl: process.env.APOLLO_EXTENDED_SEARCH_WEBHOOK_URL,
    phoneRevealUrl: process.env.APOLLO_PHONE_REVEAL_WEBHOOK_URL,
    ref,
  });
  if (!webhookUrl) return { ok: false, errorCode: 'webhook_not_configured' };

  const params = buildWaterfallMatchParams(channel, candidate, webhookUrl);
  if (!params) return { ok: false, errorCode: 'missing_identity' };

  // Presupuesto individual (reglas de Configuración + cupo de Apollo). Si no se
  // pudo leer, no se gasta.
  try {
    const decision = await checkConfiguredProviderLimit('apollo', userId, EXTENDED_SEARCH_EXPECTED_CREDITS[channel], {
      requestApproval: true,
    });
    if (decision.status === 'blocked') {
      return { ok: false, errorCode: 'budget_blocked', message: configuredLimitMessage('apollo', decision) };
    }
  } catch (error) {
    console.error('[extended-search] budget check failed:', error instanceof Error ? error.message.slice(0, 200) : 'error');
    return { ok: false, errorCode: 'budget_check_failed' };
  }

  // La fila va ANTES de la llamada: el índice único impide dos búsquedas en curso
  // del mismo dato (dos clics no cobran dos veces) y el webhook encuentra su fila
  // aunque llegue antes de que termine esta función.
  const admin = createSupabaseAdminClient();
  const { data: inserted, error: insertError } = await admin
    .from(SEARCHES_TABLE)
    .insert({ requested_by: userId, candidate_id: candidateId, channel, status: 'pending', webhook_ref: ref })
    .select(SEARCH_SELECT)
    .single();
  if (insertError || !inserted) {
    return { ok: false, errorCode: insertError?.code === '23505' ? 'already_pending' : 'unavailable' };
  }
  const row = mapRow(inserted as Record<string, unknown>);

  let start: Awaited<ReturnType<typeof startApolloWaterfallMatch>>;
  try {
    start = await startApolloWaterfallMatch(params);
  } catch {
    start = { status: 0, body: null, errorBody: null };
  }
  const reading = interpretWaterfallStart(start.status, start.body, start.errorBody);

  if (!reading.accepted) {
    await admin
      .from(SEARCHES_TABLE)
      .update({ status: 'error', error_code: reading.errorCode, completed_at: new Date().toISOString(), toast_shown_at: new Date().toISOString() })
      .eq('id', row.id)
      .eq('status', 'pending');
    await logProviderUsage({
      provider_key: 'apollo',
      operation_key: EXTENDED_SEARCH_OPERATION_KEY[channel],
      // Una búsqueda rechazada no se da por cobrada ni por gratis.
      estimated_cost_usd: null,
      results_returned: 0,
      status: 'error',
      error_code: reading.errorCode,
      triggered_by: userId,
      agent_key: 'agent2a',
      agent_step: 'busqueda_extendida',
      metadata: { entry_mode: 'apollo_extended_search', extended_search_id: row.id, http_status: start.status },
    });
    return { ok: false, errorCode: reading.errorCode };
  }

  if (reading.requestId) {
    await admin.from(SEARCHES_TABLE).update({ apollo_request_id: reading.requestId }).eq('id', row.id);
  }
  if (reading.uncertain) {
    // Apollo no contestó claro: puede haber arrancado y cobrado. No se da por
    // error (se perdería el resultado y la persona pagaría dos veces); el webhook
    // la cierra por el ref, y si nunca llega, vence.
    console.error('[extended-search] start uncertain', start.status);
  }
  return { ok: true, search: { ...row, apolloRequestId: reading.requestId } };
}

// ── Cerrar (webhook o recuperación) ──────────────────────────

/**
 * Cierra la búsqueda con el resultado de Apollo. Idempotente: sólo actúa si
 * sigue `pending` (un webhook repetido o una recuperación tardía no avisan ni
 * registran dos veces). Nunca lanza.
 */
export async function completeExtendedSearch(searchId: string, payload: unknown): Promise<'completed' | 'ignored'> {
  try {
    const admin = createSupabaseAdminClient();
    const { data } = await admin.from(SEARCHES_TABLE).select(SEARCH_SELECT).eq('id', searchId).maybeSingle();
    if (!data) return 'ignored';
    const row = mapRow(data as Record<string, unknown>);
    if (row.status !== 'pending') return 'ignored';

    const result = parseWaterfallResult(payload, row.channel);
    const costUsd = await estimateProviderCreditCostUsd('apollo', result.creditsConsumed);
    const found = !!result.foundValue;
    const now = new Date().toISOString();

    const { data: updated } = await admin
      .from(SEARCHES_TABLE)
      .update({
        status: found ? 'found' : 'not_found',
        found_value: result.foundValue,
        credits_consumed: result.creditsConsumed,
        cost_usd: costUsd,
        completed_at: now,
        metadata: { vendors: result.vendors },
      })
      .eq('id', row.id)
      .eq('status', 'pending')
      .select('id');
    if (!updated || updated.length === 0) return 'ignored';

    await logProviderUsage({
      provider_key: 'apollo',
      operation_key: EXTENDED_SEARCH_OPERATION_KEY[row.channel],
      // Lo que Apollo informó; sin el dato queda desconocido (NULL), nunca 0 inventado.
      ...(result.creditsConsumed === null ? {} : { credits_used: result.creditsConsumed }),
      estimated_cost_usd: costUsd,
      results_returned: found ? 1 : 0,
      status: 'success',
      triggered_by: row.requestedBy,
      agent_key: 'agent2a',
      agent_step: 'busqueda_extendida',
      metadata: {
        entry_mode: 'apollo_extended_search',
        extended_search_id: row.id,
        channel: row.channel,
        vendors_tried: result.vendors.map((v) => v.name),
        credits_reported: result.creditsConsumed !== null,
      },
    });

    await notifyFinished(row, found);
    return 'completed';
  } catch (error) {
    console.error('[extended-search] complete', error instanceof Error ? error.message : 'error');
    return 'ignored';
  }
}

/** Busca la fila por el `ref` del webhook y la cierra. */
export async function completeExtendedSearchByRef(ref: string, payload: unknown): Promise<'completed' | 'ignored' | 'unknown_ref'> {
  const admin = createSupabaseAdminClient();
  const { data } = await admin.from(SEARCHES_TABLE).select('id').eq('webhook_ref', ref).maybeSingle();
  const id = (data as { id: string } | null)?.id;
  if (!id) return 'unknown_ref';
  return completeExtendedSearch(id, payload);
}

async function notifyFinished(row: ExtendedSearchRow, found: boolean): Promise<void> {
  try {
    const admin = createSupabaseAdminClient();
    const { data: candidate } = await admin
      .from('contact_enrichment_candidates')
      .select('full_name')
      .eq('id', row.candidateId)
      .maybeSingle();
    const notification = buildExtendedSearchNotification({
      channel: row.channel,
      found,
      contactName: (candidate as { full_name: string | null } | null)?.full_name ?? null,
      candidateId: row.candidateId,
    });
    await admin.from('user_notifications').insert({
      recipient_internal_user_id: row.requestedBy,
      notification_type: EXTENDED_SEARCH_NOTIFICATION_TYPE,
      title: notification.title,
      message: notification.message,
      action_label: notification.actionLabel,
      action_url: notification.actionUrl,
      entity_type: 'apollo_extended_search',
      entity_id: row.id,
      is_read: false,
    });
    await notifySlackUsers([row.requestedBy], notification, { key: 'extended_search_finished' });
  } catch (error) {
    console.error('[extended-search] notify', error instanceof Error ? error.message : 'error');
  }
}

/**
 * Pide a Apollo el resultado de las búsquedas de la persona que llevan más de
 * dos minutos sin webhook (lo perdido, sin cron). Gratis: `webhook_result` no
 * cobra. Nunca lanza.
 */
export async function recoverStaleExtendedSearches(userId: string): Promise<void> {
  try {
    const admin = createSupabaseAdminClient();
    await expireStaleExtendedSearches(userId);
    const cutoff = new Date(Date.now() - EXTENDED_SEARCH_RECOVERY_AFTER_MS).toISOString();
    const { data } = await admin
      .from(SEARCHES_TABLE)
      .select(SEARCH_SELECT)
      .eq('requested_by', userId)
      .eq('status', 'pending')
      .lt('created_at', cutoff)
      .not('apollo_request_id', 'is', null)
      .limit(5);
    for (const raw of (data ?? []) as Record<string, unknown>[]) {
      const row = mapRow(raw);
      if (!row.apolloRequestId) continue;
      const response = await fetchApolloPhoneRevealWebhookResult(row.apolloRequestId).catch(() => null);
      if (!response) continue;
      const reading = interpretWaterfallRecovery(response.status, response.body);
      if (reading.state === 'ready') await completeExtendedSearch(row.id, reading.payload);
      else if (reading.state === 'failed') await closeAsError(row.id, 'provider_error');
    }
  } catch (error) {
    console.error('[extended-search] recover', error instanceof Error ? error.message : 'error');
  }
}

/**
 * Cierra como error lo que lleva demasiado en curso (sin id de Apollo, webhook
 * perdido o Apollo que nunca terminó). Sin esto el botón quedaría bloqueado y el
 * navegador preguntaría para siempre.
 */
async function expireStaleExtendedSearches(userId: string): Promise<void> {
  const admin = createSupabaseAdminClient();
  const cutoff = new Date(Date.now() - EXTENDED_SEARCH_EXPIRE_AFTER_MS).toISOString();
  const { data } = await admin
    .from(SEARCHES_TABLE)
    .select('id')
    .eq('requested_by', userId)
    .eq('status', 'pending')
    .lt('created_at', cutoff)
    .limit(20);
  for (const raw of (data ?? []) as { id: string }[]) await closeAsError(raw.id, 'timeout');
}

/** Pasa una búsqueda en curso a error (sólo si sigue en curso). Avisa por la campanita/toast como «sin resultado». */
async function closeAsError(searchId: string, errorCode: string): Promise<void> {
  const admin = createSupabaseAdminClient();
  await admin
    .from(SEARCHES_TABLE)
    .update({ status: 'error', error_code: errorCode, completed_at: new Date().toISOString(), toast_shown_at: new Date().toISOString() })
    .eq('id', searchId)
    .eq('status', 'pending');
}

// ── Lo que ve la persona ─────────────────────────────────────

/** La búsqueda más reciente de cada dato del contacto (para la ficha). */
export async function readCandidateExtendedSearches(
  userId: string,
  candidateId: string,
): Promise<Partial<Record<ExtendedSearchChannel, ExtendedSearchRow>>> {
  const admin = createSupabaseAdminClient();
  // Cada quien ve SUS búsquedas: lo encontrado lo pagó esa persona y lo decide ella.
  const { data, error } = await admin
    .from(SEARCHES_TABLE)
    .select(SEARCH_SELECT)
    .eq('requested_by', userId)
    .eq('candidate_id', candidateId)
    .order('created_at', { ascending: false })
    .limit(10);
  if (error) return {};
  const out: Partial<Record<ExtendedSearchChannel, ExtendedSearchRow>> = {};
  for (const raw of (data ?? []) as Record<string, unknown>[]) {
    const row = mapRow(raw);
    if (!out[row.channel]) out[row.channel] = row;
  }
  return out;
}

export interface FinishedExtendedSearchToast {
  id: string;
  candidateId: string;
  channel: ExtendedSearchChannel;
  found: boolean;
  contactName: string | null;
}

/**
 * Búsquedas de la persona que terminaron y todavía no mostró como aviso
 * emergente. Las marca como mostradas (una sola vez). También dice si quedan en
 * curso, para que el navegador siga preguntando o pare.
 */
export async function takeFinishedExtendedSearchToasts(
  userId: string,
): Promise<{ toasts: FinishedExtendedSearchToast[]; pending: number }> {
  const admin = createSupabaseAdminClient();
  await recoverStaleExtendedSearches(userId);
  const [{ data: finished }, { count: pending }] = await Promise.all([
    admin
      .from(SEARCHES_TABLE)
      .select('id, candidate_id, channel, status, candidate:contact_enrichment_candidates ( full_name )')
      .eq('requested_by', userId)
      .is('toast_shown_at', null)
      .in('status', ['found', 'not_found'])
      .order('completed_at', { ascending: true })
      .limit(10),
    admin.from(SEARCHES_TABLE).select('id', { count: 'exact', head: true }).eq('requested_by', userId).eq('status', 'pending'),
  ]);
  const candidates = (finished ?? []) as Record<string, unknown>[];
  // Marcar y quedarse sólo con lo que ESTA llamada marcó: dos pestañas no
  // muestran el mismo aviso dos veces.
  let rows: Record<string, unknown>[] = [];
  if (candidates.length > 0) {
    const { data: claimed } = await admin
      .from(SEARCHES_TABLE)
      .update({ toast_shown_at: new Date().toISOString() })
      .in('id', candidates.map((r) => r.id as string))
      .is('toast_shown_at', null)
      .select('id');
    const claimedIds = new Set(((claimed ?? []) as { id: string }[]).map((r) => r.id));
    rows = candidates.filter((r) => claimedIds.has(r.id as string));
  }
  return {
    pending: pending ?? 0,
    toasts: rows.map((r) => ({
      id: r.id as string,
      candidateId: r.candidate_id as string,
      channel: r.channel as ExtendedSearchChannel,
      found: r.status === 'found',
      contactName: one<{ full_name: string | null }>(r.candidate)?.full_name ?? null,
    })),
  };
}

// ── Guardar o descartar lo encontrado ───────────────────────

export type DecideExtendedSearchResult = { ok: true } | { ok: false; errorCode: string };

/**
 * La persona guarda o descarta lo encontrado. Guardar escribe el dato en el
 * contacto SÓLO si sigue vacío (nunca pisa otro) y lo manda a HubSpot por el
 * camino de siempre (llena propiedades vacías, nunca sobrescribe).
 */
export async function decideExtendedSearch(
  userId: string,
  searchId: string,
  candidateId: string,
  decision: 'save' | 'discard',
): Promise<DecideExtendedSearchResult> {
  const admin = createSupabaseAdminClient();
  const { data } = await admin.from(SEARCHES_TABLE).select(SEARCH_SELECT).eq('id', searchId).maybeSingle();
  if (!data) return { ok: false, errorCode: 'not_found' };
  const row = mapRow(data as Record<string, unknown>);
  // La búsqueda tiene que ser del contacto cuyo acceso se comprobó.
  if (row.candidateId !== candidateId) return { ok: false, errorCode: 'not_found' };
  if (row.requestedBy !== userId) return { ok: false, errorCode: 'not_found' };
  if (row.status !== 'found' || !row.foundValue) return { ok: false, errorCode: 'not_found' };

  if (decision === 'save') {
    const candidate = await loadCandidate(row.candidateId);
    if (!candidate) return { ok: false, errorCode: 'not_found' };
    if (row.channel === 'email') {
      if (candidate.email) return { ok: false, errorCode: 'already_has_value' };
      const { data: written, error } = await admin
        .from('contact_enrichment_candidates')
        .update({ email: row.foundValue })
        .eq('id', row.candidateId)
        .or('email.is.null,email.eq.')
        .select('id');
      if (error) return { ok: false, errorCode: 'unavailable' };
      // Nada escrito ⇒ alguien lo llenó entretanto: no se marca guardado ni va a HubSpot.
      if (!written || written.length === 0) return { ok: false, errorCode: 'already_has_value' };
    } else {
      if (candidate.phone) return { ok: false, errorCode: 'already_has_value' };
      const phoneMeta = (candidate.enrichmentMetadata.phone as Record<string, unknown> | null) ?? {};
      const { data: written, error } = await admin
        .from('contact_enrichment_candidates')
        .update({
          phone: row.foundValue,
          enrichment_metadata: {
            ...candidate.enrichmentMetadata,
            phone: { ...phoneMeta, number: row.foundValue, source: 'apollo_waterfall' },
          },
        })
        .eq('id', row.candidateId)
        .or('phone.is.null,phone.eq.')
        .select('id');
      if (error) return { ok: false, errorCode: 'unavailable' };
      if (!written || written.length === 0) return { ok: false, errorCode: 'already_has_value' };
    }
  }

  const { data: decided } = await admin
    .from(SEARCHES_TABLE)
    .update({ status: decision === 'save' ? 'saved' : 'discarded', decided_at: new Date().toISOString() })
    .eq('id', row.id)
    .eq('status', 'found')
    .select('id');
  if (!decided || decided.length === 0) return { ok: false, errorCode: 'not_found' };

  if (decision === 'save') {
    if (row.channel === 'email') await pushCandidateRevealToHubSpot(row.candidateId, 'reveal_email');
    else await pushCandidatePhoneRevealToHubSpot(row.candidateId, row.foundValue, 'reveal_phone_apollo_webhook');
  }
  return { ok: true };
}
