'use server';

// ============================================================
// Propuesta 09-12 (árbol → ficha, Parte A) — `getTreeCompanyForView`: la ficha
// de una empresa del árbol para abrirla desde el árbol, con lo que la persona
// puede hacer en ella.
//
//  · Sólo la entrega si la empresa está en un árbol que la persona puede ver
//    (`isTreeBatchVisible` + la empresa pertenece a ese árbol). Pedirla por id
//    fuera de un árbol visible no la entrega.
//  · `canDecide` / `canAct` reutilizan las reglas de hoy, sin aflojar nada:
//    aprobar, descartar o marcar duplicada lo sigue validando cada acción.
//  · Solo lectura: no escribe nada ni llama a HubSpot.
// ============================================================

import { createSupabaseAdminClient } from '@/lib/supabase/admin';
import { requireActiveUser } from '@/modules/prospect-batches/actions';
import { canActOnAccount, canActOnCandidate } from '@/modules/access/record-scope.server';
import { canReviewCandidateId } from '@/modules/access/capabilities.server';
import { loadDirectoryUsers } from '@/modules/access/user-directory.server';
import { resolveCandidateResponsibleId } from '@/modules/assignment/assignment-core';
import type { ProspectCandidateWithReviewer } from '@/modules/prospect-batches/types';
import { isAccountInTree, isCandidateInTree, isTreeBatchVisible } from './tree-visibility.server';
import type { TreeCompanyViewResult } from './tree-company-view';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function getTreeCompanyForView(input: {
  candidateId?: string | null;
  accountId?: string | null;
  /** El lote del árbol desde el que se abre. */
  treeBatchId: string;
}): Promise<TreeCompanyViewResult> {
  await requireActiveUser();
  const candidateId = typeof input.candidateId === 'string' && UUID.test(input.candidateId) ? input.candidateId : null;
  const accountId = !candidateId && typeof input.accountId === 'string' && UUID.test(input.accountId) ? input.accountId : null;
  const treeBatchId = typeof input.treeBatchId === 'string' && UUID.test(input.treeBatchId) ? input.treeBatchId : null;
  if ((!candidateId && !accountId) || !treeBatchId) return { ok: false, reason: 'invalid' };

  if (!(await isTreeBatchVisible(treeBatchId))) return { ok: false, reason: 'forbidden' };
  return candidateId ? loadCandidateView(treeBatchId, candidateId) : loadAccountView(treeBatchId, accountId!);
}

async function loadCandidateView(treeBatchId: string, candidateId: string): Promise<TreeCompanyViewResult> {
  if (!(await isCandidateInTree(treeBatchId, candidateId))) return { ok: false, reason: 'forbidden' };
  const admin = createSupabaseAdminClient();
  // Cliente de servicio: la persona ya pasó la regla de ver (árbol visible y empresa del árbol).
  const { data, error } = await admin
    .from('prospect_candidates')
    .select('*, batch:prospect_batches!prospect_candidates_batch_id_fkey(name, source, created_at, owner_id, created_by)')
    .eq('id', candidateId)
    .maybeSingle();
  if (error || !data) return { ok: false, reason: 'not_found' };

  const row = data as Record<string, unknown> & {
    assigned_to?: string | null;
    reviewed_by?: string | null;
    batch?: { owner_id?: string | null; created_by?: string | null } | null;
  };
  const responsibleId = resolveCandidateResponsibleId({
    assignedTo: row.assigned_to ?? null,
    batchOwnerId: row.batch?.owner_id ?? null,
    batchCreatedBy: row.batch?.created_by ?? null,
  });
  const [canDecide, canAct, people] = await Promise.all([
    canReviewCandidateId(candidateId),
    canActOnCandidate(candidateId),
    loadDirectoryUsers([responsibleId, row.reviewed_by ?? null]).catch(() => new Map()),
  ]);
  const reviewer = row.reviewed_by ? people.get(row.reviewed_by) : undefined;
  const responsible = responsibleId ? people.get(responsibleId) : undefined;
  const candidate = {
    ...row,
    reviewer: reviewer ? { id: reviewer.id, full_name: reviewer.fullName, email: reviewer.email ?? '' } : null,
    responsible: responsible
      ? { id: responsible.id, name: responsible.name, isAssigned: !!row.assigned_to }
      : null,
  } as unknown as ProspectCandidateWithReviewer;

  return {
    ok: true,
    kind: 'candidate',
    candidate,
    canDecide,
    canAct,
    responsibleName: responsible?.name ?? null,
  };
}

async function loadAccountView(treeBatchId: string, accountId: string): Promise<TreeCompanyViewResult> {
  if (!(await isAccountInTree(treeBatchId, accountId))) return { ok: false, reason: 'forbidden' };
  const admin = createSupabaseAdminClient();
  const { data, error } = await admin
    .from('accounts')
    .select('id, name, legal_name, domain, website, country_code, city, industry, hubspot_company_id, owner_id, created_by')
    .eq('id', accountId)
    .maybeSingle();
  if (error || !data) return { ok: false, reason: 'not_found' };

  const canAct = await canActOnAccount(accountId);
  const ownerId = (data.owner_id as string | null) ?? (data.created_by as string | null) ?? null;
  const owner = ownerId ? (await loadDirectoryUsers([ownerId]).catch(() => new Map())).get(ownerId) : undefined;
  const hubspot = String(data.hubspot_company_id ?? '').trim();
  return {
    ok: true,
    kind: 'account',
    accountId,
    name: data.name as string,
    canAct,
    ownerName: owner?.name ?? null,
    // Quien puede abrir la ficha de siempre no necesita la vista corta.
    preview: canAct
      ? null
      : {
          id: accountId,
          name: data.name as string,
          legalName: (data.legal_name as string | null) ?? null,
          domain: (data.domain as string | null) ?? null,
          website: (data.website as string | null) ?? null,
          countryCode: (data.country_code as string | null) ?? null,
          city: (data.city as string | null) ?? null,
          industry: (data.industry as string | null) ?? null,
          hubspotCompanyId: /^\d{1,20}$/.test(hubspot) ? hubspot : null,
        },
  };
}
