import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { applyLlamatonPlan, existingAccountPatch, llamatonMetadata, LLAMATON_HISTORY_MAX, type LlamatonApplyContext, type LlamatonApplyDeps } from '../llamaton-apply';
import { planLlamatonCompany, type LlamatonCompanyInput, type LlamatonExistingAccount } from '../llamaton-plan';
import type { LlamatonSwitches } from '../llamaton-flags';

const NOW = new Date('2026-12-12T13:00:00Z');
const company = { hubspotCompanyId: '101', name: 'Acme', domain: 'acme.com', hubspotOwnerId: '9', associatedContacts: 0 };
const ana = { kind: 'sellup_user' as const, userId: 'u-ana', userName: 'Ana', hubspotOwnerName: 'Ana HS' };

const OFF: LlamatonSwitches = { enabled: true, contactSearch: false, hubspotStatus: false, hubspotData: false, partialValueLabel: null, completeValueLabel: null };

function existing(over: Partial<LlamatonExistingAccount> = {}): LlamatonExistingAccount {
  return {
    id: 'acc-1', name: 'Acme SA', matchedBy: 'hubspot_id', linkedToOtherHubSpotId: null, ownerId: null, ownerName: null,
    archivedAt: null, salesStatus: null, salesStatusReason: null, salesStatusAt: null,
    snapshot: { owner_id: null, tax_identifier: null, legal_name: null, country: null, industry: null, company_size: null, website: null, linkedin_url: null },
    ...over,
  };
}

function plan(over: Partial<LlamatonCompanyInput> = {}) {
  return planLlamatonCompany({ company, owner: ana, existing: null, discarded: null, contacts: { sellup: 0, hubspotOnly: 0 }, ...over });
}

function ctx(over: Partial<LlamatonApplyContext> = {}): LlamatonApplyContext {
  return { label: 'Llamatón 12/12', runId: 'run-1', now: NOW, switches: OFF, statusValues: null, ...over };
}

function deps(over: Partial<LlamatonApplyDeps> = {}) {
  const calls: Array<[string, unknown]> = [];
  const d: LlamatonApplyDeps = {
    createAccount: async (input) => { calls.push(['create', input.ownerId]); return 'acc-new'; },
    updateAccount: async (id, patch) => { calls.push(['update', { id, patch }]); },
    readMetadata: async () => ({ otra: 1 }),
    insertAudit: async (row) => { calls.push(['audit', row.actionType]); },
    enrich: async (input) => { calls.push(['enrich', input]); return { filled: ['country'], stillMissing: ['linkedin_url'] }; },
    searchContact: async () => { calls.push(['contact', null]); return { status: 'searched', candidates: 1 }; },
    writeHubSpotStatus: async (id, prop, value) => { calls.push(['hubspot', { id, prop, value }]); return true; },
    countPreviousPending: async (input) => { calls.push(['pending', input]); return { candidates: 2, firstCalls: 1, alerts: 1, contacts: 3 }; },
    ...over,
  };
  return { d, calls, names: () => calls.map(([n]) => n) };
}

describe('llamatón · modo real por empresa', () => {
  it('nueva con dueño usuario: crea con ese responsable, audita, enriquece sin escribir HubSpot y guarda el bloque', async () => {
    const { d, calls, names } = deps();
    const result = await applyLlamatonPlan(plan(), ctx(), d);
    assert.equal(result.status, 'done');
    assert.equal(result.created, true);
    assert.equal(result.accountId, 'acc-new');
    assert.deepEqual(names(), ['create', 'audit', 'enrich', 'update']);
    assert.equal(calls[0]![1], 'u-ana');
    assert.equal((calls[2]![1] as { writeHubSpot: boolean }).writeHubSpot, false);
    const meta = (calls[3]![1] as { patch: { metadata: { otra: number; llamaton: { label: string; processed_at: string } } } }).patch.metadata;
    assert.equal(meta.otra, 1);
    assert.equal(meta.llamaton.label, 'Llamatón 12/12');
    assert.equal(meta.llamaton.processed_at, NOW.toISOString());
    // Bandera de contactos apagada ⇒ no se busca.
    assert.equal(result.contactSearch, 'off');
  });

  it('🔴 decisión 7 + #691: sin usuario y sin ficha ⇒ no se crea, queda en espera', async () => {
    const { d, names } = deps();
    const result = await applyLlamatonPlan(plan({ owner: { kind: 'no_owner' } }), ctx(), d);
    assert.equal(result.status, 'held');
    assert.deepEqual(names(), []);
  });

  it('sin usuario pero con ficha: se enriquece sin responsable y sin contacto; al día siguiente no se repite', async () => {
    const pendingOwner = { kind: 'owner_without_user' as const, hubspotOwnerId: '9', hubspotOwnerName: 'Pepe', hubspotOwnerEmail: null };
    const { d, calls, names } = deps();
    const result = await applyLlamatonPlan(plan({ owner: pendingOwner, existing: existing() }), ctx(), d);
    assert.equal(result.status, 'done');
    assert.equal(result.contactSearch, 'pending_owner');
    assert.equal((calls.find(([n]) => n === 'enrich')![1] as { ownerId: string | null }).ownerId, null);
    assert.ok(!names().includes('audit'));
    const again = await applyLlamatonPlan(
      plan({ owner: pendingOwner, existing: existing({ llamatonPendingSince: '2026-12-11T13:00:00Z' }) }),
      ctx(),
      deps().d,
    );
    assert.equal(again.status, 'held');
  });

  it('ya la tomó un llamatón hace menos de 14 días ⇒ no se repite', async () => {
    const { d, names } = deps();
    const result = await applyLlamatonPlan(plan({ existing: existing({ ownerId: 'u-ana', lastLlamatonAt: '2026-12-01T13:00:00Z' }) }), ctx(), d);
    assert.equal(result.status, 'recent');
    assert.deepEqual(names(), []);
  });

  it('🔴 decisiones 5 y 6: de otra persona y archivada ⇒ vuelve, cambia de responsable y se audita', async () => {
    const p = plan({ existing: existing({ ownerId: 'u-luis', ownerName: 'Luis', archivedAt: '2026-11-01T00:00:00Z', salesStatus: 'no_answer' }) });
    const patch = existingAccountPatch(p, NOW.toISOString());
    assert.equal(patch.owner_id, 'u-ana');
    assert.equal(patch.archived_at, null);
    assert.equal(patch.pipeline_status, 'new');
    for (const key of ['sales_status', 'sales_status_source', 'sales_status_reason', 'sales_status_retry_at', 'sales_status_at', 'sales_status_by']) {
      assert.equal(patch[key], null, key);
    }
    const { d, names, calls } = deps();
    const result = await applyLlamatonPlan(p, ctx(), d);
    assert.equal(result.restored, true);
    assert.deepEqual(names().filter((n) => n === 'audit').length, 2);
    // Decisión 5: lo que dejó Luis se cuenta y queda en la ficha (banner, lista, aviso).
    assert.deepEqual(calls.find(([n]) => n === 'pending')![1], { accountId: 'acc-1', previousOwnerId: 'u-luis' });
    assert.deepEqual(result.previousPending, { candidates: 2, firstCalls: 1, alerts: 1, contacts: 3 });
    const meta = (calls.filter(([n]) => n === 'update').at(-1)![1] as {
      patch: { metadata: { llamaton: { previous_owner: { id: string; name: string; pending: { total: number } } } } };
    }).patch.metadata;
    assert.equal(meta.llamaton.previous_owner.name, 'Luis');
    assert.equal(meta.llamaton.previous_owner.pending.total, 4, 'los contactos creados no son «pendientes»');
  });

  it('sin cambio de responsable no se cuenta nada del anterior', async () => {
    const { d, names } = deps();
    const result = await applyLlamatonPlan(plan({ existing: existing({ ownerId: 'u-ana', ownerName: 'Ana' }) }), ctx(), d);
    assert.equal(result.previousPending, null);
    assert.ok(!names().includes('pending'));
  });

  it('cliente o negocio abierto (estado de HubSpot) no se quita', () => {
    const p = plan({ existing: existing({ ownerId: 'u-ana', salesStatus: 'customer' }) });
    assert.equal(p.restore, null);
    assert.equal(existingAccountPatch(p, NOW.toISOString()).sales_status, undefined);
  });

  it('con la bandera de contactos: busca 1 sólo si no tiene contacto con correo o teléfono', async () => {
    const on = ctx({ switches: { ...OFF, contactSearch: true } });
    const searched = await applyLlamatonPlan(plan(), on, deps().d);
    assert.deepEqual([searched.contactSearch, searched.candidates], ['searched', 1]);
    const { d, names } = deps();
    const withContact = await applyLlamatonPlan(plan({ contacts: { sellup: 0, hubspotOnly: 1 } }), on, d);
    assert.equal(withContact.contactSearch, 'not_needed');
    assert.ok(!names().includes('contact'));
  });

  it('estado en HubSpot: sólo con bandera Y valores; «Completa» si no falta nada y tiene contacto, si no «parcial»', async () => {
    const values = { propertyName: 'enrichment_status', partial: 'v_partial', complete: 'v_complete' };
    const flagOnly = deps();
    await applyLlamatonPlan(plan(), ctx({ switches: { ...OFF, hubspotStatus: true }, statusValues: values }), flagOnly.d);
    assert.ok(!flagOnly.names().includes('hubspot'), 'sin etiquetas definidas no se escribe');
    const ready = { ...OFF, hubspotStatus: true, partialValueLabel: 'Enriquecido parcial', completeValueLabel: 'Completa' };
    const partial = deps();
    const r1 = await applyLlamatonPlan(plan(), ctx({ switches: ready, statusValues: values }), partial.d);
    assert.equal(r1.hubspotStatus, 'written');
    assert.equal((partial.calls.find(([n]) => n === 'hubspot')![1] as { value: string }).value, 'v_partial');
    const complete = deps({ enrich: async () => ({ filled: [], stillMissing: [] }) });
    await applyLlamatonPlan(plan({ contacts: { sellup: 1, hubspotOnly: 0 } }), ctx({ switches: ready, statusValues: values }), complete.d);
    assert.equal((complete.calls.find(([n]) => n === 'hubspot')![1] as { value: string }).value, 'v_complete');
    // Los 7 datos pero ningún contacto con correo o teléfono ⇒ «parcial» (dueña 14-12).
    const noContact = deps({ enrich: async () => ({ filled: [], stillMissing: [] }) });
    await applyLlamatonPlan(plan({ contacts: { sellup: 0, hubspotOnly: 0 } }), ctx({ switches: ready, statusValues: values }), noContact.d);
    assert.equal((noContact.calls.find(([n]) => n === 'hubspot')![1] as { value: string }).value, 'v_partial');
  });

  it('un error no lanza: queda en el resultado (se reintenta mañana)', async () => {
    const result = await applyLlamatonPlan(plan(), ctx(), deps({ createAccount: async () => { throw new Error('crear ficha: caída'); } }).d);
    assert.deepEqual([result.status, result.error], ['error', 'crear ficha: caída']);
  });

  it('historial en la ficha: el último primero y con tope', () => {
    const history = Array.from({ length: LLAMATON_HISTORY_MAX }, (_, i) => ({ label: `L${i}` }));
    const meta = llamatonMetadata({ llamaton_history: history }, plan(), ctx());
    const list = meta.llamaton_history as Array<{ label: string }>;
    assert.equal(list.length, LLAMATON_HISTORY_MAX);
    assert.equal(list[0]!.label, 'Llamatón 12/12');
  });
});
