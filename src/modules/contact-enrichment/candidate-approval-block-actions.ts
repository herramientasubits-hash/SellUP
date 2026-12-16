'use server';

// FEEDBACK 14-12 (Heber · Grupo Arcor → ARCOR Chile) — la ficha del contacto dice ANTES de
// pulsar «Aprobar» si la empresa está a cargo de alguien fuera del equipo, con su nombre y qué
// hacer. Sólo lee; la aprobación sigue comprobando lo mismo en el servidor.

import { createClient } from '@/lib/supabase/server';
import { createSupabaseAdminClient } from '@/lib/supabase/admin';
import { canActOnAccountFollowingHubSpot, explainAccountOutOfScope } from '@/modules/access/record-scope.server';
import { canSeeContactCandidate } from './candidate-scope.server';
import { applyCandidateCompanyReassignment } from './candidate-company-reassignment-core';
import { isNextControlFlowSignal } from './next-control-flow-signal';

/** Texto del bloqueo por empresa ajena, o `null` si se puede aprobar (o no se pudo saber). */
export async function getContactCandidateApprovalBlockAction(candidateId: string): Promise<string | null> {
  try {
    const id = typeof candidateId === 'string' ? candidateId.trim() : '';
    if (!id) return null;
    const supabase = await createClient();
    if (!(await canSeeContactCandidate(supabase, id))) return null;
    const { data } = await createSupabaseAdminClient()
      .from('contact_enrichment_candidates')
      .select('enrichment_metadata, run:contact_enrichment_runs ( account_id, hubspot_company_id, company_name, company_domain, company_country_code )')
      .eq('id', id)
      .maybeSingle();
    if (!data) return null;
    const row = data as { enrichment_metadata: unknown; run: unknown };
    const runRaw = Array.isArray(row.run) ? row.run[0] : row.run;
    const run = (runRaw ?? {}) as Record<string, string | null>;
    const effective = applyCandidateCompanyReassignment(
      {
        account_id: run.account_id ?? null,
        hubspot_company_id: run.hubspot_company_id ?? null,
        company_name: run.company_name ?? null,
        company_domain: run.company_domain ?? null,
        country_code: run.company_country_code ?? null,
      },
      row.enrichment_metadata,
    );
    if (!effective.account_id) return null;
    if (await canActOnAccountFollowingHubSpot(effective.account_id)) return null;
    return explainAccountOutOfScope(effective.account_id, 'approve_contact');
  } catch (err) {
    if (isNextControlFlowSignal(err)) throw err;
    return null;
  }
}
