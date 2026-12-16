// ============================================================
// Propuesta 09-12 (árbol → ficha, Parte A) — ¿quién puede VER una empresa de
// un árbol que no es suya? Solo lectura del servidor, con el cliente de
// servicio, DESPUÉS de comprobar el alcance. Sin 'use server': no es una acción.
//
// Un árbol (lote de búsqueda en árbol) se puede ver si:
//   · la búsqueda es de la persona o de su equipo (`canActOnBatch`), o
//   · alguna empresa del árbol es de la persona o de su equipo: la empresa de
//     partida, una relacionada o una del lote (su asignado o el dueño/creador
//     de su búsqueda), o una cuenta (su responsable o quien la creó).
// Fuera de eso, la regla de hoy: no se entrega la ficha.
// Propuesta 15-12 (regla final): un lote de Árbol, Competidores o Proveedores lo ve
// cualquier persona activa.
// Ver no da permiso de actuar: eso lo siguen decidiendo `canReviewCandidate`,
// `canActOnCandidate` y `canActOnAccount`.
// ============================================================

import { createSupabaseAdminClient } from '@/lib/supabase/admin';
import { anyInScope, currentScopeUserIds } from '@/modules/access/record-scope.server';

const MAX_ROWS = 300;

/** Las búsquedas de Rumbo que parten de una empresa: las ve cualquier persona activa. */
const RUMBO_COMPANY_SEARCH_MODES: ReadonlySet<string> = new Set(['corporate_tree', 'competitors', 'suppliers']);

type Admin = ReturnType<typeof createSupabaseAdminClient>;

type TreeRelationshipRow = {
  root_candidate_id: string | null;
  root_account_id: string | null;
  related_candidate_id: string | null;
};

async function loadTreeRelationships(admin: Admin, batchId: string): Promise<TreeRelationshipRow[] | null> {
  const { data, error } = await admin
    .from('agent1_company_relationships')
    .select('root_candidate_id, root_account_id, related_candidate_id')
    .eq('batch_id', batchId)
    .limit(MAX_ROWS);
  if (error) return null;
  return (data ?? []) as TreeRelationshipRow[];
}

function ids(values: ReadonlyArray<string | null | undefined>): string[] {
  return [...new Set(values.filter((v): v is string => typeof v === 'string' && v.length > 0))];
}

/** ¿La persona puede ver este árbol? Falla cerrado ante cualquier error. */
export async function isTreeBatchVisible(batchId: string): Promise<boolean> {
  try {
    const scopeIds = await currentScopeUserIds();
    if (scopeIds === null) return true;
    if (!batchId || scopeIds.length === 0) return false;
    const admin = createSupabaseAdminClient();

    const { data: batch } = await admin
      .from('prospect_batches')
      .select('owner_id, created_by, search_mode:metadata->>search_mode')
      .eq('id', batchId)
      .maybeSingle();
    if (!batch) return false;
    // Propuesta 15-12 (regla final de Bryan) — el árbol, los competidores y los proveedores
    // de CUALQUIER empresa los ve cualquier persona activa (ya comprobada por quien llama),
    // sea o no su dueña. Ver no da permiso de actuar.
    if (RUMBO_COMPANY_SEARCH_MODES.has(String((batch as { search_mode?: unknown }).search_mode ?? ''))) return true;
    if (anyInScope(scopeIds, [batch.owner_id as string | null, batch.created_by as string | null])) return true;

    const relationships = await loadTreeRelationships(admin, batchId);
    if (relationships === null) return false;

    // Las empresas del árbol que tienen ficha: las del lote y las que las asociaciones nombran.
    const referenced = ids(relationships.flatMap((r) => [r.root_candidate_id, r.related_candidate_id]));
    const [inBatch, named] = await Promise.all([
      admin.from('prospect_candidates').select('assigned_to, batch_id, converted_account_id').eq('batch_id', batchId).limit(MAX_ROWS),
      referenced.length > 0
        ? admin.from('prospect_candidates').select('assigned_to, batch_id, converted_account_id').in('id', referenced)
        : Promise.resolve({ data: [] as unknown[], error: null }),
    ]);
    const candidates = [...((inBatch.data ?? []) as CandidateFacts[]), ...((named.data ?? []) as CandidateFacts[])];
    if (anyInScope(scopeIds, candidates.map((c) => c.assigned_to))) return true;

    const otherBatches = ids(candidates.map((c) => c.batch_id)).filter((id) => id !== batchId);
    if (otherBatches.length > 0) {
      const { data } = await admin.from('prospect_batches').select('owner_id, created_by').in('id', otherBatches);
      if (anyInScope(scopeIds, (data ?? []).flatMap((b) => [b.owner_id as string | null, b.created_by as string | null]))) {
        return true;
      }
    }

    const accountIds = ids([...relationships.map((r) => r.root_account_id), ...candidates.map((c) => c.converted_account_id)]);
    if (accountIds.length > 0) {
      const { data } = await admin.from('accounts').select('owner_id, created_by').in('id', accountIds.slice(0, MAX_ROWS));
      if (anyInScope(scopeIds, (data ?? []).flatMap((a) => [a.owner_id as string | null, a.created_by as string | null]))) {
        return true;
      }
    }
    return false;
  } catch {
    return false;
  }
}

type CandidateFacts = { assigned_to: string | null; batch_id: string | null; converted_account_id: string | null };

/** ¿Esta ficha de «Por revisar» es una empresa de este árbol? */
export async function isCandidateInTree(batchId: string, candidateId: string): Promise<boolean> {
  try {
    const admin = createSupabaseAdminClient();
    const { data: candidate } = await admin.from('prospect_candidates').select('batch_id').eq('id', candidateId).maybeSingle();
    if (!candidate) return false;
    // Entró al lote del árbol (también la que el rescate trajo después, sin id en la asociación).
    if (candidate.batch_id === batchId) return true;
    const { data } = await admin
      .from('agent1_company_relationships')
      .select('batch_id')
      .eq('batch_id', batchId)
      .or(`related_candidate_id.eq.${candidateId},root_candidate_id.eq.${candidateId}`)
      .limit(1);
    return (data ?? []).length > 0;
  } catch {
    return false;
  }
}

/** ¿Esta cuenta es una empresa de este árbol (la de partida, o en la que se convirtió una del árbol)? */
export async function isAccountInTree(batchId: string, accountId: string): Promise<boolean> {
  try {
    const admin = createSupabaseAdminClient();
    const relationships = await loadTreeRelationships(admin, batchId);
    if (relationships === null) return false;
    if (relationships.some((r) => r.root_account_id === accountId)) return true;
    const { data: fromBatch } = await admin
      .from('prospect_candidates')
      .select('id')
      .eq('batch_id', batchId)
      .or(`converted_account_id.eq.${accountId},matched_account_id.eq.${accountId}`)
      .limit(1);
    if ((fromBatch ?? []).length > 0) return true;
    const referenced = ids(relationships.flatMap((r) => [r.root_candidate_id, r.related_candidate_id]));
    if (referenced.length === 0) return false;
    const { data } = await admin
      .from('prospect_candidates')
      .select('id')
      .in('id', referenced)
      .or(`converted_account_id.eq.${accountId},matched_account_id.eq.${accountId}`)
      .limit(1);
    return (data ?? []).length > 0;
  } catch {
    return false;
  }
}
