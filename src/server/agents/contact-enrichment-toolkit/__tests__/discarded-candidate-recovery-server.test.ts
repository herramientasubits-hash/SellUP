// 6.6 — el lector de descartados en otra empresa compara EXACTO (LinkedIn por `/in/<nombre>`,
// correo literal) y no recupera descartes de contactos que no existen.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { SupabaseClient } from '@supabase/supabase-js';
import { escapeLikePattern, findDiscardedCandidateElsewhere } from '../discarded-candidate-recovery.server';

type Row = Record<string, unknown>;

function row(id: string, over: Row): Row {
  return {
    id,
    title: null,
    department: null,
    seniority: null,
    linkedin_url: null,
    email: null,
    phone: null,
    source: 'apollo',
    source_contact_id: null,
    apollo_person_id: null,
    review_notes: 'No pertenece a la empresa',
    reviewed_at: '2026-11-01T00:00:00Z',
    updated_at: '2026-11-01T00:00:00Z',
    enrichment_metadata: {},
    run: { account_id: 'acc-a', company_name: 'Empresa A' },
    ...over,
  };
}

/** Cliente simulado: la tabla de candidatos devuelve `rows` (como haría un ilike amplio). */
function fakeAdmin(rows: Row[], seen: string[] = []): SupabaseClient {
  const builder = (table: string) => {
    const b: Record<string, unknown> = {};
    const chain = (name: string) => (...args: unknown[]) => {
      if (name === 'ilike') seen.push(`${String(args[0])}:${String(args[1])}`);
      return b;
    };
    for (const m of ['select', 'eq', 'neq', 'order', 'limit', 'ilike', 'is']) b[m] = chain(m);
    b.then = (resolve: (v: unknown) => void) =>
      resolve({ data: table === 'contact_enrichment_candidates' ? rows : [], error: null });
    return b;
  };
  return { from: builder } as unknown as SupabaseClient;
}

describe('findDiscardedCandidateElsewhere', () => {
  it('LinkedIn: encuentra el mismo perfil guardado con otro formato', async () => {
    const admin = fakeAdmin([row('d1', { linkedin_url: 'http://www.linkedin.com/in/ana-perez', email: 'ana@a.com' })]);
    const r = await findDiscardedCandidateElsewhere(admin, { accountId: 'acc-b', linkedinUrl: 'https://linkedin.com/in/ana-perez/' });
    assert.equal(r?.id, 'd1');
  });

  it('LinkedIn: no confunde `ana` con `ana-maria` aunque la consulta amplia lo traiga', async () => {
    const admin = fakeAdmin([row('d2', { linkedin_url: 'https://www.linkedin.com/in/ana-maria', email: 'am@a.com' })]);
    const r = await findDiscardedCandidateElsewhere(admin, { accountId: 'acc-b', linkedinUrl: 'https://www.linkedin.com/in/ana' });
    assert.equal(r, null);
  });

  it('no recupera descartes con motivo «Contacto no existe»', async () => {
    const admin = fakeAdmin([
      row('d3', { linkedin_url: 'https://www.linkedin.com/in/ana', review_notes: 'Otro: Contacto no existe' }),
    ]);
    const r = await findDiscardedCandidateElsewhere(admin, { accountId: 'acc-b', linkedinUrl: 'https://www.linkedin.com/in/ana' });
    assert.equal(r, null);
  });

  it('respeta el descarte en la misma empresa', async () => {
    const admin = fakeAdmin([row('d4', { linkedin_url: 'https://www.linkedin.com/in/ana' })]);
    const r = await findDiscardedCandidateElsewhere(admin, { accountId: 'acc-a', linkedinUrl: 'https://www.linkedin.com/in/ana' });
    assert.equal(r, null);
  });

  it('correo: compara literal (el `_` no es comodín) y exacto', async () => {
    const seen: string[] = [];
    const admin = fakeAdmin([row('d5', { email: 'juanXperez@a.com' })], seen);
    const r = await findDiscardedCandidateElsewhere(admin, { accountId: 'acc-b', email: 'juan_perez@a.com' });
    assert.equal(r, null);
    assert.ok(seen.includes('email:juan\\_perez@a.com'), seen.join(' | '));
  });

  it('escapeLikePattern escapa %, _ y \\', () => {
    assert.equal(escapeLikePattern('a_b%c\\d'), 'a\\_b\\%c\\\\d');
  });
});
