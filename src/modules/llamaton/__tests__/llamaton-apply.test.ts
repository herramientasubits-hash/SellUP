import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  applyLlamatonPlan,
  existingAccountPatch,
  llamatonFinalHubSpotStatus,
  llamatonMetadata,
  LLAMATON_HISTORY_MAX,
  type LlamatonApplyContext,
  type LlamatonApplyDeps,
  type LlamatonApplyResult,
} from '../llamaton-apply';
import { planLlamatonCompany, type LlamatonCompanyInput, type LlamatonExistingAccount } from '../llamaton-plan';
import type { LlamatonSwitches } from '../llamaton-flags';

const NOW = new Date('2026-12-12T13:00:00Z');
const company = { hubspotCompanyId: '101', name: 'Acme', domain: 'acme.com', hubspotOwnerId: '9', associatedContacts: 0 };
const ana = { kind: 'sellup_user' as const, userId: 'u-ana', userName: 'Ana', hubspotOwnerName: 'Ana HS' };

const OFF: LlamatonSwitches = { enabled: true, contactSearch: false, hubspotStatus: false, hubspotData: false, assignedValueLabel: 'Asignado', failedValueLabel: 'Fallido' };

function existing(over: Partial<LlamatonExistingAccount> = {}): LlamatonExistingAccount {
  return {
    id: 'acc-1', name: 'Acme SA', matchedBy: 'hubspot_id', ownerId: null, ownerName: null,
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

  it('estado en HubSpot: sólo con la bandera Y las opciones leídas de HubSpot', async () => {
    const values = { propertyName: 'enrichment_status', assigned: 'v_assigned', failed: 'v_failed' };
    const flagOff = deps();
    await applyLlamatonPlan(plan(), ctx({ statusValues: values }), flagOff.d);
    assert.ok(!flagOff.names().includes('hubspot'), 'bandera apagada ⇒ no se escribe');
    const noOptions = deps();
    const r = await applyLlamatonPlan(plan(), ctx({ switches: { ...OFF, hubspotStatus: true }, statusValues: null }), noOptions.d);
    assert.ok(!noOptions.names().includes('hubspot'), 'sin «Asignado»/«Fallido» en HubSpot ⇒ no se escribe');
    assert.equal(r.hubspotStatus, 'off');
  });

  it('«Asignado» si quedó a nombre de un usuario, completa o no (ST-1: ya no «Completa»/«parcial»)', async () => {
    const values = { propertyName: 'enrichment_status', assigned: 'v_assigned', failed: 'v_failed' };
    const on = ctx({ switches: { ...OFF, hubspotStatus: true }, statusValues: values });
    const partial = deps();
    const r1 = await applyLlamatonPlan(plan(), on, partial.d);
    assert.equal(r1.hubspotStatus, 'written');
    assert.deepEqual(partial.calls.find(([n]) => n === 'hubspot')![1], { id: '101', prop: 'enrichment_status', value: 'v_assigned' });
    assert.equal(partial.names().at(-1), 'hubspot', 'se escribe al final');
    const complete = deps({ enrich: async () => ({ filled: [], stillMissing: [] }) });
    await applyLlamatonPlan(plan({ contacts: { sellup: 1, hubspotOnly: 0 } }), on, complete.d);
    assert.equal((complete.calls.find(([n]) => n === 'hubspot')![1] as { value: string }).value, 'v_assigned');
    // Ya era suya (keep) y reasignada también cuentan como «Asignado».
    const kept = deps();
    await applyLlamatonPlan(plan({ existing: existing({ ownerId: 'u-ana', ownerName: 'Ana' }) }), on, kept.d);
    assert.equal((kept.calls.find(([n]) => n === 'hubspot')![1] as { value: string }).value, 'v_assigned');
  });

  it('«Fallido» si el dueño no tiene usuario o no hay dueño; sin fecha de enriquecimiento (ST-4)', async () => {
    const values = { propertyName: 'enrichment_status', assigned: 'v_assigned', failed: 'v_failed' };
    const on = ctx({ switches: { ...OFF, hubspotStatus: true }, statusValues: values });
    const noUser = { kind: 'owner_without_user' as const, hubspotOwnerId: '77', hubspotOwnerName: 'Pedro HS', hubspotOwnerEmail: null };
    // Con ficha: se enriquece igual y queda «Fallido».
    const withAccount = deps();
    const r1 = await applyLlamatonPlan(plan({ owner: noUser, existing: existing() }), on, withAccount.d);
    assert.equal(r1.status, 'done');
    const write = withAccount.calls.find(([n]) => n === 'hubspot')![1] as { prop: string; value: string };
    assert.deepEqual([write.prop, write.value], ['enrichment_status', 'v_failed']);
    assert.equal(withAccount.calls.filter(([n]) => n === 'hubspot').length, 1, 'sólo el estado: ninguna fecha');
    // Sin ficha y sin dueño: no se crea (held) y queda «Fallido».
    const held = deps();
    const r2 = await applyLlamatonPlan(plan({ owner: { kind: 'no_owner' } }), on, held.d);
    assert.equal(r2.status, 'held');
    assert.deepEqual(held.names(), ['hubspot']);
    assert.equal((held.calls[0]![1] as { value: string }).value, 'v_failed');
  });

  it('ya tomada por un llamatón (< 14 días) ⇒ «Asignado»; esperando usuario y ya enriquecida ⇒ «Fallido»', async () => {
    const values = { propertyName: 'enrichment_status', assigned: 'v_assigned', failed: 'v_failed' };
    const on = ctx({ switches: { ...OFF, hubspotStatus: true }, statusValues: values });
    const recent = deps();
    const r1 = await applyLlamatonPlan(plan({ existing: existing({ ownerId: 'u-ana', lastLlamatonAt: '2026-12-01T13:00:00Z' }) }), on, recent.d);
    assert.equal(r1.status, 'recent');
    assert.deepEqual(recent.names(), ['hubspot'], 'no se vuelve a procesar: sólo el estado');
    assert.equal((recent.calls[0]![1] as { value: string }).value, 'v_assigned');
    const noUser = { kind: 'owner_without_user' as const, hubspotOwnerId: '77', hubspotOwnerName: 'Pedro HS', hubspotOwnerEmail: null };
    const waiting = deps();
    const r2 = await applyLlamatonPlan(plan({ owner: noUser, existing: existing({ llamatonPendingSince: '2026-12-11T13:00:00Z' }) }), on, waiting.d);
    assert.equal(r2.status, 'held');
    assert.deepEqual(waiting.names(), ['hubspot']);
    assert.equal((waiting.calls[0]![1] as { value: string }).value, 'v_failed');
  });

  it('error técnico: no escribe nada, sigue en «Envío SellUp» y se reintenta mañana (ST-5)', async () => {
    const values = { propertyName: 'enrichment_status', assigned: 'v_assigned', failed: 'v_failed' };
    const on = ctx({ switches: { ...OFF, hubspotStatus: true }, statusValues: values });
    const broken = deps({ enrich: async () => { throw new Error('Apollo caído'); } });
    const r = await applyLlamatonPlan(plan(), on, broken.d);
    assert.equal(r.status, 'error');
    assert.equal(r.hubspotStatus, 'off');
    assert.ok(!broken.names().includes('hubspot'));
  });

  it('si HubSpot rechaza la escritura, queda «failed» sin romper la empresa', async () => {
    const values = { propertyName: 'enrichment_status', assigned: 'v_assigned', failed: 'v_failed' };
    const on = ctx({ switches: { ...OFF, hubspotStatus: true }, statusValues: values });
    const rejected = await applyLlamatonPlan(plan(), on, deps({ writeHubSpotStatus: async () => false }).d);
    assert.deepEqual([rejected.status, rejected.hubspotStatus], ['done', 'failed']);
    const thrown = await applyLlamatonPlan(plan(), on, deps({ writeHubSpotStatus: async () => { throw new Error('429'); } }).d);
    assert.deepEqual([thrown.status, thrown.hubspotStatus], ['done', 'failed']);
  });

  it('tabla completa: caso → valor en «Enrichment status»', () => {
    const cases: Array<[LlamatonApplyResult['status'], LlamatonApplyResult['outcome'], ReturnType<typeof llamatonFinalHubSpotStatus>]> = [
      ['done', 'ready', 'assigned'],
      ['recent', 'ready', 'assigned'],
      ['done', 'pending_user', 'failed'],
      ['done', 'no_owner', 'failed'],
      ['held', 'pending_user', 'failed'],
      ['held', 'no_owner', 'failed'],
      ['gave_up', 'ready', 'failed'],
      ['gave_up', 'pending_user', 'failed'],
      ['error', 'ready', null],
      ['error', 'no_owner', null],
    ];
    for (const [status, outcome, expected] of cases) {
      assert.equal(llamatonFinalHubSpotStatus({ status, outcome }), expected, `${status}/${outcome}`);
    }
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
