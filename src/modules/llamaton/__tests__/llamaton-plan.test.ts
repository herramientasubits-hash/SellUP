import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  hasReach,
  llamatonRunLabel,
  planLlamatonCompany,
  summarizeLlamatonRun,
  type LlamatonCompanyInput,
  type LlamatonExistingAccount,
} from '../llamaton-plan';

const company = { hubspotCompanyId: '101', name: 'Acme', domain: 'acme.com', hubspotOwnerId: '9', associatedContacts: 2 };
const seller = { kind: 'sellup_user' as const, userId: 'u-ana', userName: 'Ana', hubspotOwnerName: 'Ana HS' };

function existing(over: Partial<LlamatonExistingAccount> = {}): LlamatonExistingAccount {
  return {
    id: 'acc-1',
    name: 'Acme SA',
    matchedBy: 'hubspot_id',
    linkedToOtherHubSpotId: null,
    ownerId: null,
    ownerName: null,
    archivedAt: null,
    salesStatus: null,
    salesStatusReason: null,
    salesStatusAt: null,
    snapshot: {
      owner_id: null,
      tax_identifier: '900',
      legal_name: 'Acme SA',
      country: 'CO',
      industry: 'Retail',
      company_size: '51-200',
      website: 'https://acme.com',
      linkedin_url: null,
    },
    ...over,
  };
}

function input(over: Partial<LlamatonCompanyInput> = {}): LlamatonCompanyInput {
  return { company, owner: seller, existing: null, discarded: null, contacts: { sellup: 0, hubspotOnly: 0 }, ...over };
}

describe('llamatón · plan por empresa', () => {
  it('nueva en SellUp con dueño usuario: se crea, se asigna, se busca 1 contacto y se avisa al vendedor', () => {
    const plan = planLlamatonCompany(input());
    assert.deepEqual(plan.account, { action: 'create' });
    assert.deepEqual(plan.owner, { action: 'assign', toUserId: 'u-ana', toName: 'Ana' });
    assert.equal(plan.outcome, 'ready');
    assert.equal(plan.contacts.willSearch, true);
    assert.deepEqual(plan.notices, ['seller_new_company']);
    assert.equal(plan.missingFields.length, 7);
  });

  it('ya es del mismo vendedor: sigue con él y no se le avisa de nuevo', () => {
    const plan = planLlamatonCompany(input({ existing: existing({ ownerId: 'u-ana', ownerName: 'Ana' }) }));
    assert.deepEqual(plan.owner, { action: 'keep', userId: 'u-ana', name: 'Ana' });
    assert.deepEqual(plan.notices, []);
    assert.deepEqual(plan.missingFields, ['linkedin_url']);
  });

  it('🔴 decisión 5: de otra persona ⇒ pasa al dueño de HubSpot y se avisa al anterior', () => {
    const plan = planLlamatonCompany(input({ existing: existing({ ownerId: 'u-luis', ownerName: 'Luis' }) }));
    assert.deepEqual(plan.owner, { action: 'reassign', toUserId: 'u-ana', toName: 'Ana', fromUserId: 'u-luis', fromName: 'Luis' });
    assert.deepEqual(plan.notices, ['seller_new_company', 'previous_owner_reassigned']);
  });

  it('🔴 decisión 7: dueño sin usuario ⇒ pendiente de usuario, sin buscar contactos, aviso a Growth', () => {
    const plan = planLlamatonCompany(
      input({ owner: { kind: 'owner_without_user', hubspotOwnerId: '9', hubspotOwnerName: 'Pepe', hubspotOwnerEmail: 'p@x.co' } }),
    );
    assert.equal(plan.outcome, 'pending_user');
    assert.deepEqual(plan.owner, { action: 'none' });
    assert.equal(plan.contacts.willSearch, false);
    assert.deepEqual(plan.notices, ['growth_owner_without_user']);
    assert.equal(plan.hubspotOwnerName, 'Pepe');
  });

  it('🔴 decisión 13: sin dueño en HubSpot ⇒ grupo «Sin owner» y aviso a Growth', () => {
    const plan = planLlamatonCompany(input({ owner: { kind: 'no_owner' } }));
    assert.equal(plan.outcome, 'no_owner');
    assert.deepEqual(plan.notices, ['growth_no_owner']);
    assert.equal(plan.contacts.willSearch, false);
  });

  it('🔴 decisión 6: archivada o con estado ⇒ vuelve a la lista con su estado previo', () => {
    const plan = planLlamatonCompany(
      input({ existing: existing({ archivedAt: '2026-11-01T00:00:00Z', salesStatus: 'not_interested', salesStatusReason: 'Sin presupuesto' }) }),
    );
    assert.deepEqual(plan.restore, {
      archivedAt: '2026-11-01T00:00:00Z',
      salesStatus: 'not_interested',
      reason: 'Sin presupuesto',
      at: '2026-11-01T00:00:00Z',
    });
    assert.equal(planLlamatonCompany(input({ existing: existing() })).restore, null);
  });

  it('la descartada de «Por revisar» sólo cuenta cuando no hay ficha', () => {
    const discarded = { name: 'Acme', reasonCode: 'missing_domain_final', discardedAt: null, searchOwnerName: 'Ana' };
    assert.deepEqual(planLlamatonCompany(input({ discarded })).previouslyDiscarded, discarded);
    assert.equal(planLlamatonCompany(input({ discarded, existing: existing() })).previouslyDiscarded, null);
  });

  it('🔴 decisión 10: con 1 contacto con correo o teléfono (SellUp o HubSpot) no se busca', () => {
    assert.equal(planLlamatonCompany(input({ contacts: { sellup: 1, hubspotOnly: 0 } })).contacts.willSearch, false);
    assert.equal(planLlamatonCompany(input({ contacts: { sellup: 0, hubspotOnly: 1 } })).contacts.willSearch, false);
  });

  it('por dominio y sin vínculo a HubSpot ⇒ se vincula; con vínculo a OTRA ficha, no', () => {
    const free = planLlamatonCompany(input({ existing: existing({ matchedBy: 'domain' }) }));
    assert.equal(free.account.action === 'use_existing' && free.account.linkHubSpotId, true);
    const other = planLlamatonCompany(input({ existing: existing({ matchedBy: 'domain', linkedToOtherHubSpotId: '555' }) }));
    assert.equal(other.account.action === 'use_existing' && other.account.linkHubSpotId, false);
  });
});

describe('llamatón · resumen y utilidades', () => {
  it('resume por resultado y por vendedor', () => {
    const plans = [
      planLlamatonCompany(input()),
      planLlamatonCompany(input({ company: { ...company, hubspotCompanyId: '102' }, existing: existing({ ownerId: 'u-ana', ownerName: 'Ana' }) })),
      planLlamatonCompany(input({ company: { ...company, hubspotCompanyId: '103' }, owner: { kind: 'no_owner' } })),
    ];
    const summary = summarizeLlamatonRun(plans);
    assert.equal(summary.total, 3);
    assert.deepEqual(summary.byOutcome, { ready: 2, pending_user: 0, no_owner: 1 });
    assert.equal(summary.toCreate, 2);
    assert.equal(summary.contactSearches, 2);
    assert.deepEqual(summary.perSeller, [{ userId: 'u-ana', name: 'Ana', companies: 2 }]);
  });

  it('hasReach: correo o algún teléfono', () => {
    assert.equal(hasReach({ email: ' ' , phone: null }), false);
    assert.equal(hasReach({ email: null, mobilePhone: '+57 300' }), true);
    assert.equal(hasReach({ email: 'a@b.co' }), true);
  });

  it('etiqueta en hora de Bogotá', () => {
    // 03:00 UTC del 12-12 es todavía 11-12 en Bogotá.
    assert.equal(llamatonRunLabel(new Date('2026-12-12T03:00:00Z')), 'Llamatón 11/12');
  });
});
