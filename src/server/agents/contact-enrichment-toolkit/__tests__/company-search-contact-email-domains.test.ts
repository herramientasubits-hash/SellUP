// Dueña 02-12 — buscar contactos también con los dominios de correo de los contactos ya conocidos.
// Casos reales de la QA en Prod (Hunter Douglas, Reckitt, Visa, Herracruz). Sin red.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { SupabaseClient } from '@supabase/supabase-js';

import {
  buildCompanySearchIdentity,
  companySearchIdentityTrace,
  deriveContactEmailDomains,
  MAX_CONTACT_EMAIL_DOMAINS,
  snapshotEmailsFromRunSummary,
} from '../company-search-identity';
import { loadCompanySearchIdentity } from '../company-search-identity.server';

const HUNTER_EMAILS = [
  'ana.galarza@hunterdouglas.com', 'cverswyvel@hdlao.com', 'dpulido@hdlao.com', 'dlondono@hdlao.com',
  'e.nualart@hde.nl', 'gabriela.campos@hdlao.com', 'hector.rodriguez@hunterdouglas.com', 'i.squella@hde.nl',
  'javier.romero@hdlao.com', 'jangel@hdlao.com', 'jfcordoba@hdlao.com', 'karina.montenegro@hunterdouglasgroup.com',
  'mmerino@hdnv.nl', 'martha.pereira@hdlao.com', 'mariana.violante@hunterdouglas.com',
];

describe('deriveContactEmailDomains', () => {
  it('Hunter Douglas: marca o 2+ contactos entran; hdnv.nl (1, sin marca) no', () => {
    const out = deriveContactEmailDomains({ emails: HUNTER_EMAILS, companyName: 'Hunter Douglas', knownDomains: ['hunterdouglas.com.co'] });
    assert.deepEqual(out, ['hdlao.com', 'hunterdouglas.com', 'hde.nl', 'hunterdouglasgroup.com']);
  });

  it('Reckitt: reckitt.com entra por marca; rb.com ya está en la ficha', () => {
    const out = deriveContactEmailDomains({
      emails: ['alejandro@rb.com', 'diego.nunez@reckitt.com', 'isela@rb.com'],
      companyName: 'Reckitt',
      knownDomains: ['rb.com'],
    });
    assert.deepEqual(out, ['reckitt.com']);
  });

  it('Visa: visa.com entra por marca; un solo correo de otra empresa (yellowpepper.com) no', () => {
    const out = deriveContactEmailDomains({
      emails: ['santiago@visa.com', 'adriana@visa.com', 'carmen@yellowpepper.com'],
      companyName: 'Visa',
      knownDomains: ['visa.com.co'],
    });
    assert.deepEqual(out, ['visa.com']);
  });

  it('Herracruz: una consultora con un solo contacto no entra', () => {
    const out = deriveContactEmailDomains({
      emails: ['alguien@gestionhumana.com.sv', 'fherbas@herracruz.com'],
      companyName: 'Herracruz S.A.',
      knownDomains: ['herracruz.com'],
    });
    assert.deepEqual(out, []);
  });

  it('correos personales nunca entran, aunque sean muchos', () => {
    const out = deriveContactEmailDomains({
      emails: ['a@gmail.com', 'b@gmail.com', 'c@hotmail.com', 'd@hotmail.com', 'e@outlook.com', 'f@outlook.com'],
      companyName: 'Gmail Hot SA',
      knownDomains: ['empresa.com'],
    });
    assert.deepEqual(out, []);
  });

  it('dominios de OTRA ficha de SellUp quedan fuera', () => {
    const out = deriveContactEmailDomains({
      emails: HUNTER_EMAILS,
      companyName: 'Hunter Douglas',
      knownDomains: ['hunterdouglas.com.co'],
      excludeDomains: new Set(['hunterdouglas.com']),
    });
    assert.ok(!out.includes('hunterdouglas.com'));
  });

  it('tope de dominios extra', () => {
    const emails = Array.from({ length: 30 }, (_, i) => [`a@marca${i}.com`, `b@marca${i}.com`]).flat();
    const out = deriveContactEmailDomains({ emails, companyName: 'Otra', knownDomains: ['otra.com'] });
    assert.equal(out.length, MAX_CONTACT_EMAIL_DOMAINS);
  });
});

describe('identidad con dominios de contactos', () => {
  it('van DESPUÉS del principal y los secundarios, y quedan en la traza', () => {
    const identity = buildCompanySearchIdentity(
      { domain: 'hunterdouglas.com.co', additional_domains: [] },
      { company_domain: 'hunterdouglas.com.co' },
      ['hdlao.com', 'hunterdouglas.com'],
    );
    assert.deepEqual(identity.domains, ['hunterdouglas.com.co', 'hdlao.com', 'hunterdouglas.com']);
    assert.deepEqual(identity.contactEmailDomains, ['hdlao.com', 'hunterdouglas.com']);
    assert.deepEqual(companySearchIdentityTrace(identity).contact_email_domains, ['hdlao.com', 'hunterdouglas.com']);
  });

  it('sin dominios de contactos, la identidad y la traza no cambian', () => {
    const identity = buildCompanySearchIdentity({ domain: 'a.com' }, { company_domain: 'a.com' });
    assert.equal(identity.contactEmailDomains, undefined);
    assert.equal('contact_email_domains' in companySearchIdentityTrace(identity), false);
  });

  it('lee los correos del snapshot de la corrida', () => {
    assert.deepEqual(
      snapshotEmailsFromRunSummary({ existing_contacts_snapshot: { combined: { existing_emails: ['x@a.com', 3, null] } } }),
      ['x@a.com'],
    );
    assert.deepEqual(snapshotEmailsFromRunSummary(null), []);
  });
});

/** Cliente simulado: la cuenta y las fichas que ya usan algún dominio. */
function fakeAdmin(opts: { owner?: { id: string; domain: string } }): SupabaseClient {
  const builder = (table: string) => {
    const state: { select?: string; inDomain?: string[]; overlaps?: string[] } = {};
    const b: Record<string, unknown> = {};
    b.select = (cols: string) => ((state.select = cols), b);
    b.eq = () => b;
    b.is = () => b;
    b.limit = () => b;
    b.in = (_c: string, values: string[]) => ((state.inDomain = values), b);
    b.overlaps = (_c: string, values: string[]) => ((state.overlaps = values), b);
    b.maybeSingle = async () => ({ data: { domain: 'hunterdouglas.com.co', additional_domains: [], linkedin_url: null, country_code: 'CL', industry: null }, error: null });
    b.then = (resolve: (v: unknown) => void) => {
      if (table !== 'accounts') return resolve({ data: [], error: null });
      if (state.inDomain && opts.owner && state.inDomain.includes(opts.owner.domain)) return resolve({ data: [opts.owner], error: null });
      return resolve({ data: [], error: null });
    };
    return b;
  };
  return { from: builder } as unknown as SupabaseClient;
}

const RUN = {
  account_id: 'acc-hd',
  company_name: 'Hunter Douglas',
  company_domain: 'hunterdouglas.com.co',
  company_country_code: 'CL',
  summary: { existing_contacts_snapshot: { combined: { existing_emails: HUNTER_EMAILS } } },
};

describe('loadCompanySearchIdentity — con dominios de contactos', () => {
  it('suma los dominios de los contactos de la corrida', async () => {
    const identity = await loadCompanySearchIdentity(fakeAdmin({}), RUN);
    assert.deepEqual(identity.domains, ['hunterdouglas.com.co', 'hdlao.com', 'hunterdouglas.com', 'hde.nl', 'hunterdouglasgroup.com']);
  });

  it('quita los que son principal de OTRA ficha de SellUp (también con www)', async () => {
    const identity = await loadCompanySearchIdentity(fakeAdmin({ owner: { id: 'acc-matriz', domain: 'www.hunterdouglas.com' } }), RUN);
    assert.ok(!identity.domains.includes('hunterdouglas.com'));
    assert.ok(identity.domains.includes('hdlao.com'));
  });

  it('la propia ficha no se cuenta como «otra»', async () => {
    const identity = await loadCompanySearchIdentity(fakeAdmin({ owner: { id: 'acc-hd', domain: 'hdlao.com' } }), RUN);
    assert.ok(identity.domains.includes('hdlao.com'));
  });
});
