import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { parseLlamatonRoundRequest, runLlamatonRound, type LlamatonRunDeps } from '../llamaton-run';
import type { LlamatonApplyResult } from '../llamaton-apply';
import { planLlamatonCompany } from '../llamaton-plan';
import { buildLlamatonNotices } from '../llamaton-notices';
import { groupLlamatonRounds } from '../llamaton-history';
import { readLlamatonSwitches, canWriteLlamatonStatus } from '../llamaton-flags';

const CHAIN = '11111111-2222-3333-4444-555555555555';

function plans(n: number) {
  return Array.from({ length: n }, (_, i) =>
    planLlamatonCompany({
      company: { hubspotCompanyId: String(i + 1), name: `E${i + 1}`, domain: null, hubspotOwnerId: '9', associatedContacts: 0 },
      owner: { kind: 'sellup_user', userId: 'u-ana', userName: 'Ana', hubspotOwnerName: null },
      existing: null, discarded: null, contacts: { sellup: 1, hubspotOnly: 0 },
    }),
  );
}

function result(id: string, status: LlamatonApplyResult['status'] = 'done'): LlamatonApplyResult {
  return {
    hubspotCompanyId: id, name: `E${id}`, accountId: `acc-${id}`, status, outcome: 'ready', created: true, restored: false,
    owner: { action: 'assign', toUserId: 'u-ana', toName: 'Ana' }, filled: [], stillMissing: [], contactsWithReach: 1, contactSearch: 'not_needed',
    candidates: 0, previousPending: null, hubspotStatus: 'off', error: status === 'error' ? 'x' : null,
  };
}

function deps(over: Partial<LlamatonRunDeps> & { total?: number; tickMs?: number } = {}) {
  let clock = 0;
  const log = { records: [] as unknown[], triggers: [] as unknown[], notices: [] as Array<{ ids: string[]; title: string }> };
  const d: LlamatonRunDeps = {
    switches: () => ({ enabled: true, contactSearch: false, hubspotStatus: false, hubspotData: false, assignedValueLabel: 'Asignado', failedValueLabel: 'Fallido' }),
    buildReport: async () => ({
      status: 'ok', generatedAt: '', label: 'Llamatón 12/12',
      filter: { propertyName: 'p', propertyLabel: 'P', value: 'v', valueLabel: 'V' },
      truncated: false, plans: plans(over.total ?? 3).map((p) => ({ ...p, error: null })),
      summary: { total: 0, byOutcome: { ready: 0, pending_user: 0, no_owner: 0 }, toCreate: 0, restored: 0, reassigned: 0, contactSearches: 0, perSeller: [] },
      failed: [],
    }),
    resolveStatusValues: async () => null,
    apply: async (plan) => { clock += over.tickMs ?? 10; return result(plan.hubspotCompanyId, plan.hubspotCompanyId === '1' ? 'error' : 'done'); },
    writeHubSpotStatus: async () => true,
    recordRound: async (record) => { log.records.push(record); return record.chainId ? 'round-x' : CHAIN; },
    loadChainResults: async () => [result('9')],
    triggerNextRound: async (req) => { log.triggers.push(req); return true; },
    loadErrorStreaks: async () => new Map(),
    growthRecipients: async () => ['u-growth'],
    notify: async (ids, input) => { log.notices.push({ ids, title: input.title }); return ids.length; },
    now: () => new Date('2026-12-12T13:00:00Z'),
    nowMs: () => clock,
    ...over,
  };
  return { d, log };
}

describe('llamatón · corrida por rondas', () => {
  it('apagado ⇒ no hace nada', async () => {
    const { d, log } = deps({ switches: () => ({ ...readLlamatonSwitches({}), enabled: false }) });
    assert.deepEqual(await runLlamatonRound({ round: 0, chainId: null, label: null, skipIds: [] }, { deadlineMs: 1000 }, d), { status: 'disabled' });
    assert.equal(log.records.length, 0);
  });

  it('HubSpot no disponible ⇒ queda registrado el fallo, sin avisos', async () => {
    const { d, log } = deps({ buildReport: async () => ({ status: 'unavailable', failure: { stage: 'option', httpStatus: null, message: 'falta' } }) });
    const out = await runLlamatonRound({ round: 0, chainId: null, label: null, skipIds: [] }, { deadlineMs: 1000 }, d);
    assert.equal(out.status, 'unavailable');
    assert.equal(log.records.length, 1);
    assert.equal(log.notices.length, 0);
  });

  it('se acaba el plazo ⇒ pide la siguiente ronda con los errores para no reintentarlos hoy, y no avisa todavía', async () => {
    const { d, log } = deps({ total: 5, tickMs: 50 });
    const out = await runLlamatonRound({ round: 0, chainId: null, label: null, skipIds: [] }, { deadlineMs: 100 }, d);
    assert.equal(out.status === 'ok' && out.processed, 2);
    assert.equal(out.status === 'ok' && out.remaining, 3);
    assert.deepEqual(log.triggers, [{ round: 1, chainId: CHAIN, label: 'Llamatón 12/12', skipIds: ['1'] }]);
    assert.equal(log.notices.length, 0);
  });

  it('última ronda ⇒ un aviso por persona con lo de todas las rondas', async () => {
    const { d, log } = deps({ total: 3 });
    const out = await runLlamatonRound({ round: 2, chainId: CHAIN, label: 'Llamatón 12/12', skipIds: ['1'] }, { deadlineMs: 10_000 }, d);
    assert.equal(out.status === 'ok' && out.notified, true);
    assert.equal(log.triggers.length, 0);
    const seller = log.notices.find((n) => n.ids[0] === 'u-ana');
    // E2, E3 (esta ronda) + E9 (ronda anterior).
    assert.match(seller!.title, /3 empresas/);
    assert.ok(log.notices.some((n) => n.ids.includes('u-growth')));
  });

  it('si no se puede pedir la siguiente ronda, avisa con lo que hay', async () => {
    const { d, log } = deps({ total: 5, tickMs: 50, triggerNextRound: async () => false });
    await runLlamatonRound({ round: 0, chainId: null, label: null, skipIds: [] }, { deadlineMs: 100 }, d);
    assert.ok(log.notices.length > 0);
  });

  it('una ronda sin tiempo para ninguna empresa no pide otra', async () => {
    const { d, log } = deps({ total: 3, tickMs: 50 });
    await runLlamatonRound({ round: 0, chainId: null, label: null, skipIds: [] }, { deadlineMs: 0 }, d);
    assert.equal(log.triggers.length, 0);
  });

  it('valida el pedido de ronda (id de corrida, números de HubSpot, tope de rondas)', () => {
    assert.deepEqual(parseLlamatonRoundRequest({ round: 0 }), { round: 0, chainId: null, label: null, skipIds: [] });
    assert.equal(parseLlamatonRoundRequest({ round: 1 }), null);
    assert.equal(parseLlamatonRoundRequest({ round: 1, chainId: "x'),id.neq.(" }), null);
    assert.equal(parseLlamatonRoundRequest({ round: 99, chainId: CHAIN }), null);
    assert.deepEqual(parseLlamatonRoundRequest({ round: 1, chainId: CHAIN, skipIds: ['12', 'a,b', 3] })?.skipIds, ['12']);
  });
});

describe('llamatón · avisos y banderas', () => {
  it('reasignada ⇒ aviso al nuevo y al anterior; en espera y errores al resumen de Growth', () => {
    const moved: LlamatonApplyResult = { ...result('1'), owner: { action: 'reassign', toUserId: 'u-ana', toName: 'Ana', fromUserId: 'u-luis', fromName: 'Luis' } };
    const held: LlamatonApplyResult = { ...result('2', 'held'), outcome: 'pending_user', owner: { action: 'none' } };
    const notices = buildLlamatonNotices('Llamatón 12/12', [moved, held, result('3', 'error')]);
    assert.deepEqual(notices.sellers.map((s) => s.userId), ['u-ana']);
    assert.deepEqual(notices.previousOwners.map((s) => s.userId), ['u-luis']);
    assert.match(notices.previousOwners[0]!.input.message, /E1 → Ana/);
    assert.match(notices.growth!.message, /1 tiene dueño sin usuario en SellUp\. Cuando lo invites, vuelve a marcar «Envío SellUp» en HubSpot/);
    assert.match(notices.growth!.message, /1 falló/);
  });

  it('todo apagado por defecto; el estado sólo necesita su bandera («Asignado»/«Fallido» por defecto)', () => {
    const none = readLlamatonSwitches({});
    assert.deepEqual([none.enabled, none.contactSearch, none.hubspotStatus, none.hubspotData], [false, false, false, false]);
    assert.equal(canWriteLlamatonStatus(none), false);
    assert.deepEqual([none.assignedValueLabel, none.failedValueLabel], ['Asignado', 'Fallido']);
    assert.equal(canWriteLlamatonStatus(readLlamatonSwitches({ ENABLE_LLAMATON_HUBSPOT_STATUS: 'true' })), true);
    // Las variables viejas ya no cuentan; las nuevas sólo renombran.
    const renamed = readLlamatonSwitches({ LLAMATON_HUBSPOT_ASSIGNED_VALUE_LABEL: ' Asignada ', LLAMATON_HUBSPOT_FAILED_VALUE_LABEL: '' });
    assert.deepEqual([renamed.assignedValueLabel, renamed.failedValueLabel], ['Asignada', 'Fallido']);
  });
});


describe('llamatón · reintentos con tope de 3 días', () => {
  it('3 días seguidos con error ⇒ no se aplica, queda «gave_up», no se repite en la siguiente ronda y Growth lo ve', async () => {
    const applied: string[] = [];
    const { d, log } = deps({
      total: 3,
      loadErrorStreaks: async () => new Map([['2', 3]]),
      apply: async (plan) => { applied.push(plan.hubspotCompanyId); return result(plan.hubspotCompanyId); },
    });
    const out = await runLlamatonRound({ round: 0, chainId: null, label: null, skipIds: [] }, { deadlineMs: 1000 }, d);
    assert.deepEqual(applied, ['1', '3']);
    const record = log.records[0] as { results: LlamatonApplyResult[] };
    const gave = record.results.find((r) => r.hubspotCompanyId === '2');
    assert.equal(gave?.status, 'gave_up');
    assert.equal(out.status === 'ok' && out.processed, 3);
    const growth = log.notices.find((n) => n.ids.includes('u-growth'));
    assert.ok(growth);
  });

  it('3 días con error ⇒ escribe «Fallido» (sin pasar por apply); los demás siguen su curso', async () => {
    const writes: Array<[string, string, string]> = [];
    const { d, log } = deps({
      total: 3,
      switches: () => ({ ...readLlamatonSwitches({}), enabled: true, hubspotStatus: true }),
      resolveStatusValues: async () => ({ propertyName: 'enrichment_status', assigned: 'v_assigned', failed: 'v_failed' }),
      loadErrorStreaks: async () => new Map([['2', 3]]),
      writeHubSpotStatus: async (id, prop, value) => { writes.push([id, prop, value]); return true; },
    });
    await runLlamatonRound({ round: 0, chainId: null, label: null, skipIds: [] }, { deadlineMs: 1000 }, d);
    assert.deepEqual(writes, [['2', 'enrichment_status', 'v_failed']]);
    const gave = (log.records[0] as { results: LlamatonApplyResult[] }).results.find((r) => r.hubspotCompanyId === '2');
    assert.deepEqual([gave?.status, gave?.hubspotStatus], ['gave_up', 'written']);
  });

  it('3 días con error pero sin la bandera o sin las opciones en HubSpot ⇒ no escribe', async () => {
    let writes = 0;
    const off = deps({ total: 2, loadErrorStreaks: async () => new Map([['2', 3]]), writeHubSpotStatus: async () => { writes += 1; return true; } });
    await runLlamatonRound({ round: 0, chainId: null, label: null, skipIds: [] }, { deadlineMs: 1000 }, off.d);
    const noOptions = deps({
      total: 2,
      switches: () => ({ ...readLlamatonSwitches({}), enabled: true, hubspotStatus: true }),
      resolveStatusValues: async () => null,
      loadErrorStreaks: async () => new Map([['2', 3]]),
      writeHubSpotStatus: async () => { writes += 1; return true; },
    });
    await runLlamatonRound({ round: 0, chainId: null, label: null, skipIds: [] }, { deadlineMs: 1000 }, noOptions.d);
    assert.equal(writes, 0);
  });

  it('2 días con error ⇒ se reintenta', async () => {
    const applied: string[] = [];
    const { d } = deps({
      total: 2,
      loadErrorStreaks: async () => new Map([['2', 2]]),
      apply: async (plan) => { applied.push(plan.hubspotCompanyId); return result(plan.hubspotCompanyId); },
    });
    await runLlamatonRound({ round: 0, chainId: null, label: null, skipIds: [] }, { deadlineMs: 1000 }, d);
    assert.deepEqual(applied, ['1', '2']);
  });

  it('las rondas siguientes no vuelven a leer las rachas', async () => {
    let reads = 0;
    const { d } = deps({ total: 1, loadErrorStreaks: async () => { reads += 1; return new Map(); } });
    await runLlamatonRound({ round: 1, chainId: CHAIN, label: 'L', skipIds: [] }, { deadlineMs: 1000 }, d);
    assert.equal(reads, 0);
  });

  it('una ronda que sólo marcó «sin reintentos» y no alcanzó a aplicar ninguna no pide otra', async () => {
    const { d, log } = deps({ total: 3, loadErrorStreaks: async () => new Map([['1', 4]]) });
    await runLlamatonRound({ round: 0, chainId: null, label: null, skipIds: [] }, { deadlineMs: 0 }, d);
    assert.equal(log.triggers.length, 0);
  });

  it('el aviso a Growth nombra las que ya no se reintentan', () => {
    const notices = buildLlamatonNotices('Llamatón 14/12', [{ ...result('7', 'gave_up'), name: 'Acme' }]);
    assert.match(notices.growth?.message ?? '', /ya no se reintenta tras 3 días con error, revisar a mano: Acme/);
  });
});

describe('llamatón · una empresa hecha vuelve a aparecer en las rondas siguientes', () => {
  // Con el estado de HubSpot apagado la empresa sigue en «Envío SellUp»: cada ronda la lee otra
  // vez y `applyLlamatonPlan` responde «recent» (o «held» si espera usuario), ya sin reasignar.
  const again = (id: string, status: 'recent' | 'held'): LlamatonApplyResult => ({
    ...result(id, status), created: false, owner: { action: 'keep', userId: 'u-ana', name: 'Ana' },
  });

  it('🔴 el aviso final incluye lo de TODAS las rondas, también a quien la tenía antes', async () => {
    const rounds: LlamatonApplyResult[][] = [];
    const done = new Set<string>();
    const moved: LlamatonApplyResult['owner'] = { action: 'reassign', toUserId: 'u-ana', toName: 'Ana', fromUserId: 'u-luis', fromName: 'Luis' };
    let clock = 0;
    const { d, log } = deps({
      total: 5,
      nowMs: () => clock,
      apply: async (plan) => {
        const id = plan.hubspotCompanyId;
        if (done.has(id)) return again(id, 'recent');
        done.add(id);
        clock += 50;
        return id === '1' ? { ...result(id), created: false, owner: moved } : result(id);
      },
      recordRound: async (record) => { rounds.push(record.results); return record.chainId ? 'round-x' : CHAIN; },
      loadChainResults: async () => rounds.flat(),
    });
    for (let round = 0; round < 3; round += 1) {
      await runLlamatonRound({ round, chainId: round === 0 ? null : CHAIN, label: 'L', skipIds: [] }, { deadlineMs: 100 }, d);
    }
    assert.equal(done.size, 5);
    assert.match(log.notices.find((n) => n.ids[0] === 'u-ana')?.title ?? '', /5 empresas/);
    assert.match(log.notices.find((n) => n.ids[0] === 'u-luis')?.title ?? '', /1 empresa tuya/);
    assert.match(log.notices.find((n) => n.ids[0] === 'u-growth')?.title ?? '', /5 empresas listas/);
  });

  it('la pantalla cuenta como hechas las de rondas anteriores', () => {
    const row = (id: string, createdAt: string, results: LlamatonApplyResult[]) => ({
      id, createdAt, status: 'completed', errorMessage: null, metadata: { chain_id: id === CHAIN ? null : CHAIN, results },
    });
    const [run] = groupLlamatonRounds([
      row(CHAIN, '2026-12-16T13:00:00Z', [result('1'), { ...result('2'), outcome: 'pending_user', owner: { action: 'none' } }]),
      row('r-2', '2026-12-16T13:04:00Z', [again('1', 'recent'), again('2', 'held'), result('3')]),
    ]);
    assert.deepEqual(run!.counts, { done: 3, held: 0, recent: 0, error: 0, gaveUp: 0 });
    assert.deepEqual(run!.results[0]!.owner, { action: 'assign', toUserId: 'u-ana', toName: 'Ana' });
  });

  it('una empresa trabajada en un llamatón anterior sigue como «recent»', () => {
    const notices = buildLlamatonNotices('L', [again('1', 'recent'), again('1', 'recent')]);
    assert.equal(notices.sellers.length, 0);
    assert.equal(notices.growth, null);
  });
});
