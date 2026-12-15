// El ensayo con dependencias falsas: sin base, sin HubSpot, sin red.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { SupabaseClient } from '@supabase/supabase-js';
import { buildLlamatonShadowReport, defaultLlamatonShadowDeps, type LlamatonShadowDeps } from '../llamaton-shadow.server';
import type { LlamatonExistingAccount, LlamatonHubSpotCompany } from '../llamaton-plan';

const FILTER = { propertyName: 'enrichment_status', propertyLabel: 'Enrichment status', value: 'envio', valueLabel: 'Envío SellUp' };

function companies(): LlamatonHubSpotCompany[] {
  return [
    { hubspotCompanyId: '1', name: 'Uno', domain: 'uno.com', hubspotOwnerId: '10', associatedContacts: 3 },
    { hubspotCompanyId: '2', name: 'Dos', domain: 'dos.com', hubspotOwnerId: '10', associatedContacts: 0 },
    { hubspotCompanyId: '3', name: 'Tres', domain: null, hubspotOwnerId: '20', associatedContacts: 1 },
    { hubspotCompanyId: '4', name: 'Cuatro', domain: 'cuatro.com', hubspotOwnerId: null, associatedContacts: 0 },
  ];
}

function deps(over: Partial<LlamatonShadowDeps> = {}): LlamatonShadowDeps & { calls: Record<string, number> } {
  const calls: Record<string, number> = { findUserByEmail: 0, readHubSpotContacts: 0 };
  return {
    calls,
    resolveToken: async () => 'tok',
    readStatusFilter: async () => ({ ok: true, filter: FILTER }),
    readOwners: async () => ({
      ok: true,
      owners: new Map([
        ['10', { id: '10', name: 'Ana HS', email: 'Ana@Ubits.co', archived: false }],
        ['20', { id: '20', name: 'Pepe', email: 'pepe@ubits.co', archived: true }],
      ]),
    }),
    searchCompanies: async () => ({ ok: true, companies: companies(), truncated: false }),
    findUserByEmail: async (email) => {
      calls.findUserByEmail += 1;
      return email === 'ana@ubits.co' ? { id: 'u-ana', name: 'Ana' } : null;
    },
    findAccount: async (company) => (company.hubspotCompanyId === '1'
      ? {
          id: 'acc-1', name: 'Uno SA', matchedBy: 'hubspot_id', ownerId: 'u-ana', ownerName: 'Ana',
          archivedAt: null, salesStatus: null, salesStatusReason: null, salesStatusAt: null,
          snapshot: { owner_id: 'u-ana', tax_identifier: null, legal_name: null, country: 'CO', industry: null, company_size: null, website: null, linkedin_url: null },
        }
      : null),
    findDiscarded: async (domain) => (domain === 'dos.com' ? { name: 'Dos', reasonCode: 'missing_domain_final', discardedAt: null, searchOwnerName: 'Luis' } : null),
    loadSellUpContacts: async () => ({ withReach: 0, hubspotContactIds: new Set(['hs-1']), emails: new Set(['ya@uno.com']) }),
    readHubSpotContacts: async () => {
      calls.readHubSpotContacts += 1;
      return [
        { id: 'hs-1', email: 'x@uno.com', phone: null, mobilePhone: null }, // ya está en SellUp (id)
        { id: 'hs-2', email: 'YA@uno.com', phone: null, mobilePhone: null }, // ya está en SellUp (correo)
        { id: 'hs-3', email: null, phone: null, mobilePhone: null }, // sin correo ni teléfono
        { id: 'hs-4', email: null, phone: '+57 1', mobilePhone: null }, // ésta cuenta
      ];
    },
    now: () => new Date('2026-12-11T13:00:00Z'),
    ...over,
  };
}

describe('llamatón · ensayo (modo sombra)', () => {
  it('arma el plan de cada empresa y el resumen', async () => {
    const d = deps();
    const report = await buildLlamatonShadowReport(d);
    assert.equal(report.status, 'ok');
    if (report.status !== 'ok') return;
    assert.equal(report.label, 'Llamatón 11/12');
    assert.deepEqual(report.plans.map((p) => p.outcome), ['ready', 'ready', 'pending_user', 'no_owner']);
    const uno = report.plans[0]!;
    assert.deepEqual(uno.owner, { action: 'keep', userId: 'u-ana', name: 'Ana' });
    // De los 4 de HubSpot sólo cuenta 1: los otros ya están en SellUp o no tienen cómo contactarlos.
    assert.deepEqual(uno.contacts, { sellup: 0, hubspotOnly: 1, withReach: 1, willSearch: false });
    const dos = report.plans[1]!;
    assert.equal(dos.previouslyDiscarded?.searchOwnerName, 'Luis');
    assert.equal(dos.contacts.willSearch, true);
    assert.equal(report.summary.contactSearches, 1);
  });

  it('el correo del dueño se busca una sola vez y sin distinguir mayúsculas', async () => {
    const d = deps();
    await buildLlamatonShadowReport(d);
    assert.equal(d.calls.findUserByEmail, 2); // ana@ubits.co y pepe@ubits.co
  });

  it('sólo lee contactos de HubSpot cuando hace falta (sin contactos en SellUp y con asociados)', async () => {
    const d = deps();
    await buildLlamatonShadowReport(d);
    // «Uno» (3 asociados) y «Tres» (1 asociado); «Dos» y «Cuatro» tienen 0.
    assert.equal(d.calls.readHubSpotContacts, 2);
  });

  it('una empresa que falla no tumba el ensayo: queda en «no se pudieron revisar»', async () => {
    const report = await buildLlamatonShadowReport(
      deps({ findAccount: async (c) => { if (c.hubspotCompanyId === '2') throw new Error('ficha: caída'); return null; } }),
    );
    assert.equal(report.status, 'ok');
    if (report.status !== 'ok') return;
    assert.equal(report.plans.length, 3);
    assert.deepEqual(report.failed, [{ hubspotCompanyId: '2', name: 'Dos', error: 'ficha: caída' }]);
  });

  it('sin HubSpot, sin la opción o con la búsqueda caída ⇒ «no disponible» con su causa', async () => {
    assert.deepEqual(await buildLlamatonShadowReport(deps({ resolveToken: async () => null })), {
      status: 'unavailable',
      failure: { stage: 'token', httpStatus: null, message: 'HubSpot no está conectado' },
    });
    const option = await buildLlamatonShadowReport(
      deps({ readStatusFilter: async () => ({ ok: false, failure: { stage: 'option', httpStatus: null, message: 'falta' } }) }),
    );
    assert.equal(option.status === 'unavailable' && option.failure.stage, 'option');
    const search = await buildLlamatonShadowReport(
      deps({ searchCompanies: async () => ({ ok: false, failure: { stage: 'search', httpStatus: 500, message: null } }) }),
    );
    assert.equal(search.status === 'unavailable' && search.failure.httpStatus, 500);
  });
});

type FakeAccount = { id: string; name: string; domain: string; hubspot_company_id: string | null; owner_id: string; archived_at: string | null };

/** Base falsa de `accounts`: aplica los filtros que usa `findAccount`. */
function fakeAccountsAdmin(rows: FakeAccount[]): SupabaseClient {
  const from = () => {
    let current = [...rows];
    const query = {
      select: () => query,
      eq: (column: keyof FakeAccount, value: string) => {
        current = current.filter((row) => row[column] === value);
        return query;
      },
      is: (column: keyof FakeAccount, value: null) => {
        current = current.filter((row) => row[column] === value);
        return query;
      },
      or: (filter: string) => {
        current = current.filter((row) => filter.includes(`(${row.domain},`));
        return query;
      },
      order: () => query,
      limit: () => query,
      maybeSingle: async () => ({ data: current[0] ?? null, error: null }),
    };
    return query;
  };
  return { from } as unknown as SupabaseClient;
}

describe('llamatón · empresas que comparten sitio web', () => {
  const heinekenMx: FakeAccount = {
    id: 'acc-mx', name: 'HEINEKEN MX', domain: 'heineken.com', hubspot_company_id: '900', owner_id: 'u-seb', archived_at: null,
  };
  const heinekenEc: LlamatonHubSpotCompany = {
    hubspotCompanyId: '901', name: 'Heineken Ecuador', domain: 'heineken.com', hubspotOwnerId: '10', associatedContacts: 0,
  };

  it('🔴 la ficha de OTRA empresa de HubSpot con el mismo sitio web no se toma (Heineken MX ≠ Ecuador)', async () => {
    const { findAccount } = defaultLlamatonShadowDeps(fakeAccountsAdmin([heinekenMx]));
    assert.equal(await findAccount(heinekenEc), null);
    assert.equal((await findAccount({ ...heinekenEc, hubspotCompanyId: '900' }))?.id, 'acc-mx');
  });

  it('si además hay una ficha sin vínculo con ese sitio web, se usa ésa', async () => {
    const free: FakeAccount = { ...heinekenMx, id: 'acc-libre', name: 'Heineken', hubspot_company_id: null };
    const { findAccount } = defaultLlamatonShadowDeps(fakeAccountsAdmin([heinekenMx, free]));
    const found = await findAccount(heinekenEc);
    assert.equal(found?.id, 'acc-libre');
    assert.equal(found?.matchedBy, 'domain');
  });

  it('🔴 dos empresas de la tanda no se quedan con la misma ficha: la segunda se crea (Alsea)', async () => {
    const alsea = (id: string, name: string): LlamatonHubSpotCompany => ({
      hubspotCompanyId: id, name, domain: 'alsea.net', hubspotOwnerId: '10', associatedContacts: 0,
    });
    const free: LlamatonExistingAccount = {
      id: 'acc-alsea', name: 'Alsea', matchedBy: 'domain', ownerId: 'u-otro', ownerName: 'Otro',
      archivedAt: null, salesStatus: null, salesStatusReason: null, salesStatusAt: null,
      snapshot: { owner_id: 'u-otro', tax_identifier: null, legal_name: null, country: null, industry: null, company_size: null, website: null, linkedin_url: null },
    };
    const report = await buildLlamatonShadowReport(
      deps({
        searchCompanies: async () => ({ ok: true, companies: [alsea('1', 'Alsea Uruguay'), alsea('2', 'Alsea Sudamérica')], truncated: false }),
        findAccount: async () => free,
        loadSellUpContacts: async () => ({ withReach: 5, hubspotContactIds: new Set(), emails: new Set() }),
      }),
    );
    assert.equal(report.status, 'ok');
    if (report.status !== 'ok') return;
    assert.deepEqual(report.plans.map((p) => p.name), ['Alsea Uruguay', 'Alsea Sudamérica']);
    assert.equal(report.plans[0]!.account.action, 'use_existing');
    assert.deepEqual(report.plans[1]!.account, { action: 'create' });
    assert.equal(report.plans[1]!.owner.action, 'assign');
    // Los contactos de la otra ficha no cuentan como suyos.
    assert.equal(report.plans[1]!.contacts.withReach, 0);
    assert.equal(report.summary.reassigned, 1);
  });
});
