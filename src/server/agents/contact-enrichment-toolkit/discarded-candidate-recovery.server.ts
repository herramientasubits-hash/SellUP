// Agente 2A — busca a la misma persona descartada en OTRA empresa (6.6) y lo que ya estaba
// revelado de ella. Lectura sola: no escribe, no llama a proveedores, no cobra.
//
// Misma persona = mismo ID de Lusha, mismo ID de Apollo, mismo perfil de LinkedIn (`/in/<nombre>` EXACTO, sin
// importar `http`/`https`/`www`/barra final) o mismo correo (exacto). Sólo cuentan los
// candidatos `discarded` cuya búsqueda es de OTRA empresa (account_id distinto): en la misma
// empresa el descarte se respeta (6.5) y la persona no vuelve a salir. Los descartes cuyo motivo
// dice que el contacto no existe no se recuperan.
// Falla abierto: si la lectura falla, se sigue como si no hubiera registro anterior.

import type { SupabaseClient } from '@supabase/supabase-js';
import {
  isRecoverableDiscard,
  linkedinProfileKey,
  type PreviousDiscardedCandidate,
} from './discarded-candidate-recovery';

const SELECT =
  'id, title, department, seniority, linkedin_url, email, phone, source, source_contact_id, apollo_person_id, review_notes, reviewed_at, updated_at, enrichment_metadata, run:contact_enrichment_runs!inner ( account_id, company_name )';

/** La búsqueda por LinkedIn es amplia (`%linkedin.com/in/<nombre>%`) y se afina en memoria. */
const QUERY_LIMIT = 20;

interface Row {
  id: string;
  title: string | null;
  department: string | null;
  seniority: string | null;
  linkedin_url: string | null;
  email: string | null;
  phone: string | null;
  source: string | null;
  source_contact_id: string | null;
  apollo_person_id: string | null;
  review_notes: string | null;
  reviewed_at: string | null;
  updated_at: string | null;
  enrichment_metadata: Record<string, unknown> | null;
  run: { account_id: string | null; company_name: string | null } | Array<{ account_id: string | null; company_name: string | null }> | null;
}

/** Escapa los comodines de LIKE (`%`, `_`, `\`) para que el texto se compare literal. */
export function escapeLikePattern(value: string): string {
  return value.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

function runOf(row: Row) {
  return Array.isArray(row.run) ? row.run[0] ?? null : row.run;
}

export async function findDiscardedCandidateElsewhere(
  admin: SupabaseClient,
  input: {
    accountId: string | null;
    lushaContactId?: string | null;
    /** ID de persona de Apollo (`apollo_person_id`, o `source_contact_id` de un candidato Apollo). */
    apolloPersonId?: string | null;
    linkedinUrl?: string | null;
    email?: string | null;
  },
): Promise<PreviousDiscardedCandidate | null> {
  // Sin empresa de SellUp no hay «otra empresa» que comparar: no se recupera.
  if (!input.accountId) return null;
  const lushaId = input.lushaContactId?.trim() || null;
  // Sólo IDs con forma de ID de Apollo (se usan en un filtro `eq`, nunca en un patrón).
  const rawApolloId = input.apolloPersonId?.trim() || null;
  const apolloId = rawApolloId && /^[A-Za-z0-9_-]{6,64}$/.test(rawApolloId) ? rawApolloId : null;
  const lKey = linkedinProfileKey(input.linkedinUrl);
  const eKey = input.email?.trim().toLowerCase() || null;
  const rows: Row[] = [];
  try {
    const queries: Array<PromiseLike<{ data: unknown; error: unknown }>> = [];
    const base = () =>
      admin
        .from('contact_enrichment_candidates')
        .select(SELECT)
        .eq('status', 'discarded')
        .neq('run.account_id', input.accountId as string)
        .order('updated_at', { ascending: false })
        .limit(QUERY_LIMIT);
    if (lushaId) queries.push(base().eq('source', 'lusha').eq('source_contact_id', lushaId));
    if (apolloId) {
      queries.push(base().eq('apollo_person_id', apolloId));
      queries.push(base().eq('source', 'apollo').eq('source_contact_id', apolloId));
    }
    if (lKey) queries.push(base().ilike('linkedin_url', `%linkedin.com/in/${escapeLikePattern(lKey)}%`));
    if (eKey) queries.push(base().ilike('email', escapeLikePattern(eKey)));
    for (const result of await Promise.all(queries)) {
      if (result.error || !Array.isArray(result.data)) continue;
      rows.push(...(result.data as Row[]));
    }
  } catch {
    return null;
  }
  const valid = rows.filter((row) => {
    const run = runOf(row);
    if (!run?.account_id || run.account_id === input.accountId) return false;
    if (!isRecoverableDiscard(row.review_notes)) return false;
    // Coincidencia EXACTA (la consulta por LinkedIn también trae `…/in/ana-maria` para `ana`).
    const sameLusha = !!lushaId && row.source === 'lusha' && row.source_contact_id === lushaId;
    const sameApollo =
      !!apolloId &&
      (row.apollo_person_id === apolloId || (row.source === 'apollo' && row.source_contact_id === apolloId));
    const sameLinkedin = !!lKey && linkedinProfileKey(row.linkedin_url) === lKey;
    const sameEmail = !!eKey && row.email?.trim().toLowerCase() === eKey;
    return sameLusha || sameApollo || sameLinkedin || sameEmail;
  });
  if (valid.length === 0) return null;
  valid.sort((a, b) => String(b.updated_at ?? '').localeCompare(String(a.updated_at ?? '')));
  const best = valid[0];
  const run = runOf(best);

  // Teléfonos vivos ya revelados del descartado (sin los suprimidos).
  let phones: string[] = [];
  try {
    const { data } = await admin
      .from('contact_enrichment_candidate_phones')
      .select('normalized_phone, display_phone, is_primary')
      .eq('candidate_id', best.id)
      .is('suppressed_at', null);
    phones = ((data ?? []) as Array<{ normalized_phone: string | null; display_phone: string | null }>)
      .map((p) => p.normalized_phone ?? p.display_phone)
      .filter((p): p is string => typeof p === 'string' && p.trim().length > 0);
  } catch {
    phones = [];
  }

  const metadata = best.enrichment_metadata ?? {};
  const secondaryEmails = Array.isArray(metadata['secondary_emails'])
    ? (metadata['secondary_emails'] as unknown[]).filter((e): e is string => typeof e === 'string')
    : [];

  return {
    id: best.id,
    account_id: run?.account_id ?? null,
    account_name: run?.company_name ?? null,
    discarded_at: best.reviewed_at ?? best.updated_at ?? null,
    title: best.title,
    department: best.department,
    seniority: best.seniority,
    linkedin_url: best.linkedin_url,
    email: best.email,
    phone: best.phone,
    phones,
    secondary_emails: secondaryEmails,
    source_contact_id: best.source === 'lusha' ? best.source_contact_id : null,
    apollo_person_id: best.apollo_person_id,
  };
}
