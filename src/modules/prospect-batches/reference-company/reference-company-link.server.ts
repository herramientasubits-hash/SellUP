import 'server-only';
import { createSupabaseAdminClient } from '@/lib/supabase/admin';
import {
  BULK_ITEM_METADATA_KEY,
  BULK_PARENT_METADATA_KEY,
  REFERENCE_COMPANY_METADATA_KEY,
  buildBatchReferenceCompany,
  hubspotIdOrNull,
  isUuid,
  normalizeReferenceCompanyDomain,
  type BatchReferenceCompany,
  type ReferenceCompanyInput,
} from './reference-company';

/**
 * Propuesta 15-12 (sección 8) — a qué empresa pertenece una búsqueda.
 *
 * Se resuelve en el servidor SIN filtrar por dueño (cliente de servicio): así una
 * búsqueda hecha por otra persona también queda enlazada a la empresa. Sólo se leen
 * identificadores para enlazar; no da permiso de actuar sobre la empresa ni cambia el
 * dueño de nada.
 */

type Admin = ReturnType<typeof createSupabaseAdminClient>;

async function findAccount(
  admin: Admin,
  input: { accountId: string | null; hubspotId: string | null; domains: string[]; name: string },
): Promise<{ id: string; domain: string | null; hubspot_company_id: string | null } | null> {
  const columns = 'id, domain, hubspot_company_id';
  if (input.accountId) {
    const { data } = await admin.from('accounts').select(columns).eq('id', input.accountId).maybeSingle();
    if (data) return data as { id: string; domain: string | null; hubspot_company_id: string | null };
  }
  if (input.hubspotId) {
    const { data } = await admin.from('accounts').select(columns).eq('hubspot_company_id', input.hubspotId).is('archived_at', null).limit(1);
    const row = (data as Array<{ id: string; domain: string | null; hubspot_company_id: string | null }> | null)?.[0];
    if (row) return row;
  }
  if (input.domains.length > 0) {
    const { data } = await admin.from('accounts').select(columns).in('domain', input.domains).is('archived_at', null).limit(1);
    const row = (data as Array<{ id: string; domain: string | null; hubspot_company_id: string | null }> | null)?.[0];
    if (row) return row;
  }
  // Sólo el nombre (Proveedores): una cuenta con ESE nombre exacto, si es una sola.
  const name = input.name.trim();
  if (name.length >= 2) {
    const escaped = name.replace(/[\\%_]/g, (c) => `\\${c}`);
    const { data } = await admin.from('accounts').select(columns).ilike('name', escaped).is('archived_at', null).limit(2);
    const rows = (data as Array<{ id: string; domain: string | null; hubspot_company_id: string | null }> | null) ?? [];
    if (rows.length === 1) return rows[0];
  }
  return null;
}

async function findCandidate(admin: Admin, input: { candidateId: string | null; domains: string[] }): Promise<string | null> {
  if (input.candidateId) return input.candidateId;
  if (input.domains.length === 0) return null;
  const { data } = await admin
    .from('prospect_candidates')
    .select('id')
    .in('domain', input.domains)
    .order('created_at', { ascending: false })
    .limit(1);
  return (data as Array<{ id: string }> | null)?.[0]?.id ?? null;
}

/** La empresa de referencia, con su cuenta, su ficha de «Por revisar», su Company ID y sus dominios. */
export async function resolveReferenceCompanyLink(input: ReferenceCompanyInput): Promise<BatchReferenceCompany> {
  const base = buildBatchReferenceCompany(input);
  try {
    const admin = createSupabaseAdminClient();
    const account = await findAccount(admin, {
      accountId: base.account_id,
      hubspotId: base.hubspot_company_id,
      domains: base.domains,
      name: base.name,
    });
    const accountDomain = normalizeReferenceCompanyDomain(account?.domain ?? null);
    const domains = [...new Set([...base.domains, ...(accountDomain ? [accountDomain] : [])])];
    const candidateId = await findCandidate(admin, { candidateId: base.candidate_id, domains });
    return buildBatchReferenceCompany({
      ...input,
      resolvedAccountId: account?.id ?? base.account_id,
      resolvedCandidateId: candidateId,
      resolvedHubSpotId: base.hubspot_company_id ?? hubspotIdOrNull(account?.hubspot_company_id),
      extraDomains: domains,
    });
  } catch (error) {
    console.warn('[reference-company] no se pudo resolver la empresa de referencia', error instanceof Error ? error.message : error);
    return base;
  }
}

/**
 * Guarda en el lote a qué empresa pertenece (y, en lotes, de qué grupo salió y qué fila
 * era). Nunca lanza: si falla, la búsqueda sigue intacta y sólo no aparece en la empresa.
 *
 * Sin migración (opción A, 16-12): se lee la metadata y se escribe con las claves nuevas
 * encima. Se hace justo al terminar la corrida; si en ese mismo instante otra escritura
 * tocara la metadata del lote (p. ej. la continuación de Apollo), una de las dos podría
 * perderse. TODO(rumbo-por-lotes-tablas): pasar a una fusión atómica en la base.
 */
export async function stampBatchReferenceCompany(
  batchId: string,
  input: ReferenceCompanyInput,
  options: { bulkParentId?: string | null; bulkItem?: Record<string, unknown> | null; resolved?: BatchReferenceCompany } = {},
): Promise<void> {
  if (!isUuid(batchId) || !input.name?.trim()) return;
  try {
    const reference = options.resolved ?? (await resolveReferenceCompanyLink(input));
    const patch: Record<string, unknown> = { [REFERENCE_COMPANY_METADATA_KEY]: reference };
    if (options.bulkParentId && isUuid(options.bulkParentId)) {
      patch[BULK_PARENT_METADATA_KEY] = options.bulkParentId;
      if (options.bulkItem) patch[BULK_ITEM_METADATA_KEY] = options.bulkItem;
    }
    const admin = createSupabaseAdminClient();
    const { data, error: readError } = await admin.from('prospect_batches').select('metadata').eq('id', batchId).maybeSingle();
    if (readError || !data) return;
    const current = data.metadata && typeof data.metadata === 'object' ? (data.metadata as Record<string, unknown>) : {};
    const { error } = await admin
      .from('prospect_batches')
      .update({ metadata: { ...current, ...patch } })
      .eq('id', batchId);
    if (error) console.warn('[reference-company] no se pudo enlazar el lote', batchId, error.message);
  } catch (error) {
    console.warn('[reference-company] no se pudo enlazar el lote', batchId, error instanceof Error ? error.message : error);
  }
}
