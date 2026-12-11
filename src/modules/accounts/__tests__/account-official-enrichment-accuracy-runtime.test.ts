/**
 * ENRICH-ACCURACY-1 — completado con fuentes oficiales: nombre limpio y número fiscal
 * del sitio confirmado en el registro. Sin red ni base: dobles inyectados.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  enrichAccountWithOfficialSources,
  type OfficialEnrichmentDeps,
} from '../account-official-enrichment.server';
import type { ImportOfficialSourceOutcome } from '@/server/prospect-batches/import-official-source-enrichment';
import type { WebsiteTaxIdDeps } from '../account-website-tax-id.server';

type Row = Record<string, unknown>;
const NOW = '2026-12-11T10:00:00.000Z';

function fakeAdmin(account: Row) {
  const state = { account: { ...account } };
  const from = () => {
    let patch: Row | null = null;
    const builder = {
      select: () => builder,
      update: (values: Row) => {
        patch = values;
        return builder;
      },
      eq: () => {
        if (patch) {
          state.account = { ...state.account, ...patch };
          return Promise.resolve({ error: null });
        }
        return builder;
      },
      maybeSingle: async () => ({ data: { ...state.account }, error: null }),
    };
    return builder;
  };
  return { client: { from } as unknown as SupabaseClient, state };
}

function account(overrides: Row = {}): Row {
  return {
    id: 'acc-1',
    name: 'TOYOTA CH',
    domain: 'toyota.cl',
    website: 'https://toyota.cl',
    country_code: 'CL',
    tax_identifier: null,
    tax_identifier_type: null,
    legal_name: null,
    company_size: '500',
    metadata: {},
    ...overrides,
  };
}

function strong(taxId: string, legalName: string): ImportOfficialSourceOutcome {
  return {
    strongIdentityAvailable: true,
    typedColumns: { tax_identifier: taxId, tax_identifier_type: 'RUT', legal_name: legalName },
    metadata: { status: 'matched', sourceKey: 'cl_sii_registry' },
  } as unknown as ImportOfficialSourceOutcome;
}

const NOT_FOUND = {
  strongIdentityAvailable: false,
  typedColumns: { tax_identifier: null, tax_identifier_type: null, legal_name: null },
  metadata: { status: 'not_found', sourceKey: 'cl_sii_registry' },
} as unknown as ImportOfficialSourceOutcome;

function site(pages: Record<string, string>, registry: Record<string, string>) {
  const calls = { fetched: [] as string[], lookups: [] as string[] };
  const deps: WebsiteTaxIdDeps = {
    fetchPage: async (url) => {
      calls.fetched.push(url);
      const key = Object.keys(pages).find((p) => url.replace(/\/$/, '') === p.replace(/\/$/, ''));
      return key ? { html: pages[key], finalUrl: url } : { html: null, finalUrl: null };
    },
    lookupRegistry: async (_country, taxId) => {
      calls.lookups.push(taxId);
      return registry[taxId] ? { sourceKey: 'cl_sii_registry', taxId, legalName: registry[taxId] } : null;
    },
  };
  return { deps, calls };
}

describe('enrichAccountWithOfficialSources · ENRICH-ACCURACY-1', () => {
  it('sin coincidencia con el nombre original, busca con el nombre limpio', async () => {
    const admin = fakeAdmin(account());
    const searched: string[] = [];
    const deps: OfficialEnrichmentDeps = {
      searchRegistryByName: async ({ name }) => {
        searched.push(name);
        return name === 'TOYOTA' ? strong('86740500-3', 'TOYOTA CHILE S A') : NOT_FOUND;
      },
      websiteTaxId: null,
    };
    const result = await enrichAccountWithOfficialSources(admin.client, { accountId: 'acc-1', actorUserId: null, nowIso: NOW }, deps);
    assert.deepEqual(searched, ['TOYOTA CH', 'TOYOTA']);
    assert.equal(result.status, 'updated');
    assert.equal(admin.state.account.tax_identifier, '86740500-3');
    const meta = (admin.state.account.metadata as Row).official_source_enrichment as Row;
    assert.equal(meta.name_variant, 'cleaned');
  });

  it('si el registro no la encuentra, toma el RUT del sitio confirmado en el registro', async () => {
    const admin = fakeAdmin(account());
    const { deps: websiteTaxId } = site(
      { 'https://toyota.cl': '<footer>Toyota Chile S.A. · RUT 86.740.500-3</footer>' },
      { '86740500-3': 'TOYOTA CHILE S A' },
    );
    const deps: OfficialEnrichmentDeps = { searchRegistryByName: async () => NOT_FOUND, websiteTaxId };
    await enrichAccountWithOfficialSources(admin.client, { accountId: 'acc-1', actorUserId: null, nowIso: NOW }, deps);
    assert.equal(admin.state.account.tax_identifier, '86740500-3');
    assert.equal(admin.state.account.tax_identifier_type, 'RUT');
    assert.equal(admin.state.account.legal_name, 'TOYOTA CHILE S A');
    const meta = (admin.state.account.metadata as Row).official_source_enrichment as Row;
    assert.equal(meta.status, 'website_tax_id_confirmed');
    assert.deepEqual((meta.website_tax_id as Row).status, 'confirmed');
  });

  it('busca también en términos y privacidad, y descarta el RUT de otra empresa (Pollo Rey → Justo)', async () => {
    const admin = fakeAdmin(account({ name: 'Pollo Rey', domain: 'pollorey.cl', website: 'https://pollorey.cl' }));
    const { deps: websiteTaxId, calls } = site(
      {
        'https://pollorey.cl': '<p>Sitio por Justo · RUT 76.942.953-0</p><a href="/terminos">Términos</a>',
        'https://pollorey.cl/terminos': '<p>Empresas Pollo Rey Limitada, RUT 86.740.500-3</p>',
      },
      { '76942953-0': 'JUSTO SPA', '86740500-3': 'EMPRESAS POLLO REY LIMITADA' },
    );
    await enrichAccountWithOfficialSources(
      admin.client,
      { accountId: 'acc-1', actorUserId: null, nowIso: NOW },
      { searchRegistryByName: async () => NOT_FOUND, websiteTaxId },
    );
    assert.deepEqual(calls.lookups, ['76942953-0', '86740500-3']);
    assert.equal(admin.state.account.legal_name, 'EMPRESAS POLLO REY LIMITADA');
  });

  it('si sólo encuentra RUT de otras empresas no completa nada, y deja anotado qué descartó', async () => {
    const admin = fakeAdmin(account({ name: 'Pollo Rey', domain: 'pollorey.cl', website: 'https://pollorey.cl' }));
    const { deps: websiteTaxId } = site(
      { 'https://pollorey.cl': '<p>Sitio por Justo · RUT 76.942.953-0</p>' },
      { '76942953-0': 'JUSTO SPA' },
    );
    const result = await enrichAccountWithOfficialSources(
      admin.client,
      { accountId: 'acc-1', actorUserId: null, nowIso: NOW },
      { searchRegistryByName: async () => NOT_FOUND, websiteTaxId },
    );
    assert.equal(result.status, 'unchanged');
    assert.equal(admin.state.account.tax_identifier, null);
    const website = ((admin.state.account.metadata as Row).official_source_enrichment as Row).website_tax_id as Row;
    assert.equal(website.status, 'not_this_company');
    assert.deepEqual(website.rejected, ['76942953-0']);
  });

  it('no vuelve a leer el sitio antes de 30 días', async () => {
    const admin = fakeAdmin(
      account({ metadata: { official_source_enrichment: { website_tax_id: { checked_at: '2026-12-01T00:00:00.000Z' } } } }),
    );
    const { deps: websiteTaxId, calls } = site({}, {});
    await enrichAccountWithOfficialSources(
      admin.client,
      { accountId: 'acc-1', actorUserId: null, nowIso: NOW },
      { searchRegistryByName: async () => NOT_FOUND, websiteTaxId },
    );
    assert.equal(calls.fetched.length, 0);
  });

  it('con identidad fuerte por nombre no lee el sitio', async () => {
    const admin = fakeAdmin(account());
    const { deps: websiteTaxId, calls } = site({}, {});
    await enrichAccountWithOfficialSources(
      admin.client,
      { accountId: 'acc-1', actorUserId: null, nowIso: NOW },
      { searchRegistryByName: async () => strong('86740500-3', 'TOYOTA CHILE S A'), websiteTaxId },
    );
    assert.equal(calls.fetched.length, 0);
  });
});
