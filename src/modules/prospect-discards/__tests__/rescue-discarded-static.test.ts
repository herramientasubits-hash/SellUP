// Dueña 14-11 — la IA revisa todo lo rescatable de Descartadas, aunque la búsqueda
// ya tenga sus 10, y un administrador puede lanzarlo a mano para lo que ya estaba.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(__dirname, '../../../..');
const read = (p: string) => fs.readFileSync(path.join(root, p), 'utf8');

describe('rescatar descartadas con IA', () => {
  const action = read('src/modules/prospect-discards/rescue-discarded-actions.ts');
  const sweep = read('src/server/agents/prospecting-toolkit/claude-classifier/rescue/rescue-pending-sweep.server.ts');

  it('🔴 sólo un administrador activo, con el rescate encendido, antes de leer nada', () => {
    const flag = action.indexOf('isAgent1ClaudeRescueEnabled()');
    const admin = action.indexOf('!isAdmin');
    const run = action.indexOf('schedulePendingDiscardRescues(');
    assert.ok(flag > 0 && admin > flag && run > admin);
  });

  it('elige las filas con la misma regla del rescate y lanza cada búsqueda en su función', () => {
    assert.match(sweep, /needsDispositionRescue\(row, now, domainSearchEnabled\)/);
    assert.match(sweep, /triggerRescueContinuation\(\{ batchId, continuation: 1, spentUsd: 0, triggeredBy: options\.triggeredBy \}\)/);
    // Dueña 11-12 — la consulta vive en el lector por páginas (la API corta en 1.000 filas).
    const reader = read('src/server/agents/prospecting-toolkit/claude-classifier/rescue/rescue-dispositions-read.server.ts');
    assert.match(reader, /\.eq\('status', 'discarded'\)/);
    assert.match(sweep, /readRescuableDispositionRows\(/);
  });

  it('🔴 dueña 16-11: el cron diario barre las descartadas de los últimos 3 días sin revisar', () => {
    const cron = read('src/app/api/cron/apollo-round-continuation/route.ts');
    assert.match(cron, /schedulePendingDiscardRescues\(\{ triggeredBy: null, sinceHours: 72 \}\)/);
    // Antes de la bandera de Apollo: corre aunque la continuación esté apagada.
    assert.ok(cron.indexOf('schedulePendingDiscardRescues') < cron.indexOf('isAgent1ApolloCronContinuationEnabled()) {'));
  });

  it('🔴 dueña 16-11: con la búsqueda larga, la segunda vuelta se pide ANTES de responder', () => {
    const schedule = read('src/server/agents/prospecting-toolkit/claude-classifier/rescue/schedule-rescue.server.ts');
    assert.match(
      schedule,
      /if \(computeBackgroundRescueDeadlineMs\(actionStartedAtMs, Date\.now\(\)\) === null\) \{[\s\S]*?await triggerRescueContinuation\(/,
    );
    const wizard = read('src/modules/prospect-batches/chat-wizard-execution/wizard-execution-actions.ts');
    assert.match(wizard, /await scheduleClaudeRescueAfterWizardRun\(result, deps\.getActiveUserId, actionStartedAtMs\);/);
  });

  it('🔴 dueña 16-11: la capa gratuita de la cascada descuenta lo que el lote ya entregó', () => {
    const lusha = read('src/modules/prospect-batches/lusha-pending-review-actions.ts');
    assert.match(lusha, /runPrePaidNoveltyDiscovery\(await createClient\(\), \{\s*alreadyDeliveredInBatch,/);
  });

  it('el botón sólo lo ve un administrador', () => {
    const table = read('src/components/prospects/discarded-prospects-data-table-client.tsx');
    assert.match(table, /\{isAdmin && rows\.length > 0 && <RescueDiscardedButton \/>\}/);
  });

  it('🔴 sin lugar libre en la búsqueda, la descartada igual se revisa y lo que pasa va al banco', () => {
    const core = read('src/server/agents/prospecting-toolkit/claude-classifier/rescue/rescue-batch.ts');
    assert.match(core, /if \(!\(await reserveDeliverySlot\(ctx\.slots\)\)\) return rescueDisposition\(row, ctx, deps, admittedIds, \{ overCap: true \}\);/);
    assert.match(core, /if \(goesBack && options\.overCap && decision\.kind === 'admit'\) \{\s*return bankOverCapDisposition\(/);
    const server = read('src/server/agents/prospecting-toolkit/claude-classifier/rescue/rescue-batch.server.ts');
    assert.match(server, /depositToBank: async \(item\) => \{[\s\S]*?port\.store\.deposit\(\[item\]\)/);
  });

  it('la que se fue al banco no aparece en Descartadas', () => {
    const queries = read('src/modules/prospect-discards/queries.ts');
    assert.match(queries, /\.or\('evidence->claude_rescue->>banked\.is\.null,evidence->claude_rescue->>banked\.neq\.true'\)/);
  });
  it('🔴 dueña 16-11: al terminar una continuación de Apollo (búsqueda o ronda de la masiva) se pide el rescate', () => {
    const action = read('src/modules/prospect-batches/apollo-continuation-actions.ts');
    assert.match(action, /if \(resolution === 'completed'\) await requestRescueAfterContinuation\(batchId, internalUserId\);/);
    assert.match(action, /triggerRescueContinuation\(\{ batchId, continuation: 1, spentUsd: 0, triggeredBy \}\)/);
    const cron = read('src/app/api/cron/apollo-round-continuation/route.ts');
    assert.match(cron, /if \(resolution === 'completed' \|\| resolution === 'exhausted'\) \{[\s\S]*?triggerRescueContinuation\(\{ batchId, continuation: 1, spentUsd: 0, triggeredBy: null \}\)/);
    assert.match(action, /if \(resolution === 'exhausted'\) \{\s*\/\/[^\n]*\n\s*await requestRescueAfterContinuation\(batchId, internalUserId\);/);
  });
  it('🔴 revisión 16-11: la guardada en el banco no se puede mandar también a revisión', () => {
    const core = read('src/modules/prospect-discards/send-to-review-core.ts');
    assert.match(core, /if \(disp\.status === 'discarded' && isBankedByRescue\(disp\.evidence\)\) \{\s*return \{ outcome: 'reject', reason: 'status_conflict' \};/);
  });

  it('🔴 revisión 16-11: la filial sin web no pasa del tope y nunca hereda la web rechazada', () => {
    const rb = read('src/server/agents/prospecting-toolkit/claude-classifier/rescue/rescue-batch.ts');
    assert.match(rb, /if \(options\.overCap \|\| \(await batchIsFullNow\(ctx, deps\)\)\) \{\s*return stays\(/);
    assert.match(rb, /columns: \{ \.\.\.columns, name: displayName, domain: null, website: null \}/);
  });

  it('🔴 revisión 16-11: el barrido no lanza vueltas en paralelo ni sobre lotes sin presupuesto', () => {
    const sweep = read('src/server/agents/prospecting-toolkit/claude-classifier/rescue/rescue-pending-sweep.server.ts');
    assert.match(sweep, /for \(const batchId of busy\) perBatch\.delete\(batchId\);/);
    assert.match(sweep, /spent >= RESCUE_BATCH_MAX_COST_USD\) perBatch\.delete\(batchId\)/);
    const reader = read('src/server/agents/prospecting-toolkit/claude-classifier/rescue/rescue-dispositions-read.server.ts');
    assert.match(reader, /\.order\('created_at', \{ ascending: false \}\)/);
  });

  it('🔴 revisión 16-11: sin poder contar la búsqueda con tope, no hay lugar', () => {
    const server = read('src/server/agents/prospecting-toolkit/claude-classifier/rescue/rescue-batch.server.ts');
    assert.match(server, /if \(error \|\| count === null\) return 0;/);
  });
  it('🔴 revisión 16-11: la migración 167 toma el candado con UNA sentencia atómica y sólo para el servicio', () => {
    const sql = read('supabase/migrations/167_claude_rescue_batch_lease.sql');
    assert.match(sql, /jsonb_set\(\s*COALESCE\(metadata, '\{\}'::jsonb\),\s*'\{claude_rescue_lease_until\}'/);
    assert.match(sql, /metadata->>'claude_rescue_lease_until' IS NULL\s*OR \(metadata->>'claude_rescue_lease_until'\)::timestamptz < now\(\)/);
    assert.match(sql, /SET metadata = metadata - 'claude_rescue_lease_until'/);
    assert.match(sql, /REVOKE ALL ON FUNCTION public\.agent1_try_claude_rescue_lease\(uuid, integer\) FROM PUBLIC, anon, authenticated;/);
    assert.match(sql, /GRANT EXECUTE ON FUNCTION public\.agent1_try_claude_rescue_lease\(uuid, integer\) TO service_role;/);
    assert.doesNotMatch(sql, /SET metadata = \$|SET metadata = '\{/, 'nunca reescribe toda la metadata');
  });

  it('🔴 revisión 16-11: la búsqueda de web reusada no se relanza por los nombres oficiales (EC/BO)', () => {
    const ds = read('src/server/agents/prospecting-toolkit/claude-classifier/rescue/domain-search.ts');
    assert.match(ds, /if \(typeof search\?\.skipped === 'string'\) return false;/);
  });

  it('revisión 16-11: hasta 5 redirecciones (cada salto con control anti-SSRF)', () => {
    assert.match(read('src/server/agents/prospecting-toolkit/website-verifier.ts'), /const MAX_REDIRECTS = 5;/);
  });
});
