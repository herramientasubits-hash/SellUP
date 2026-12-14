import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  describeLlamatonAccountNotice,
  describeLlamatonPreviousPending,
  readLlamatonPreviousOwner,
} from '../llamaton-account-notice';
import { buildLlamatonNotices } from '../llamaton-notices';
import { llamatonPendingTotal, type LlamatonApplyResult } from '../llamaton-apply';

const ROOT = join(__dirname, '..', '..', '..', '..');
const read = (path: string) => readFileSync(join(ROOT, path), 'utf8');

function reassigned(name: string, pending: LlamatonApplyResult['previousPending']): LlamatonApplyResult {
  return {
    hubspotCompanyId: name, name, accountId: `acc-${name}`, status: 'done', outcome: 'ready', created: false, restored: false,
    owner: { action: 'reassign', toUserId: 'u-ana', toName: 'Ana', fromUserId: 'u-luis', fromName: 'Luis' },
    filled: [], stillMissing: [], contactsWithReach: 1, contactSearch: 'not_needed', candidates: 0,
    previousPending: pending, hubspotStatus: 'off', error: null,
  };
}

describe('llamatón · pendientes del responsable anterior (decisión 5)', () => {
  it('total = por revisar + primeros contactos + alertas (los contactos creados no son pendientes)', () => {
    assert.equal(llamatonPendingTotal({ candidates: 2, firstCalls: 1, alerts: 1, contacts: 9 }), 4);
    assert.equal(llamatonPendingTotal(null), 0);
  });

  it('el texto del banner los nombra con su plural', () => {
    assert.equal(
      describeLlamatonPreviousPending({ candidates: 2, firstCalls: 1, alerts: 1 }),
      '2 contactos por revisar, 1 primer contacto preparado y 1 alerta sin resolver',
    );
    assert.equal(describeLlamatonPreviousPending({ candidates: 0, firstCalls: 0, alerts: 0 }), null);
  });

  it('el banner dice qué dejó y cómo encontrarlo', () => {
    const notice = describeLlamatonAccountNotice({
      llamaton: { label: 'Llamatón 14/12', outcome: 'ready', previous_owner: { id: 'u-luis', name: 'Luis', pending: { candidates: 1, firstCalls: 0, alerts: 0, total: 1 } } },
    });
    assert.ok(notice!.lines.some((line) => /Era de Luis\. Te dejó 1 contacto por revisar: lo ves marcado «De Luis»/.test(line)));
    const empty = describeLlamatonAccountNotice({
      llamaton: { label: 'Llamatón 14/12', outcome: 'ready', previous_owner: { id: 'u-luis', name: 'Luis', pending: null } },
    });
    assert.ok(empty!.lines.some((line) => /no dejó trabajo pendiente/.test(line)));
  });

  it('la ficha sabe quién era el anterior (para «De X»)', () => {
    assert.deepEqual(readLlamatonPreviousOwner({ llamaton: { previous_owner: { id: 'u-luis', name: 'Luis' } } }), { id: 'u-luis', name: 'Luis' });
    assert.equal(readLlamatonPreviousOwner({ llamaton: { previous_owner: null } }), null);
    assert.equal(readLlamatonPreviousOwner(null), null);
  });

  it('Slack: el vendedor sabe que hereda pendientes y el anterior cuántos dejó', () => {
    const notices = buildLlamatonNotices('Llamatón 14/12', [
      reassigned('Acme', { candidates: 2, firstCalls: 1, alerts: 0, contacts: 0 }),
      reassigned('Beta', { candidates: 0, firstCalls: 0, alerts: 0, contacts: 2 }),
    ]);
    assert.match(notices.sellers[0]!.input.message, /1 trae trabajo pendiente de Luis \(3\)/);
    assert.match(notices.previousOwners[0]!.input.message, /\(3 pendientes\)\.$/);
  });

  it('la ficha y la lista conectan las piezas', () => {
    const page = read('src/app/(sellup)/accounts/[accountId]/page.tsx');
    assert.match(page, /readLlamatonPreviousOwner\(safeMetadata\)/);
    assert.equal((page.match(/previousOwner=\{llamatonPreviousOwner\}/g) ?? []).length, 2, 'contactos y primer contacto');
    assert.match(read('src/components/contacts/contacts-tab.tsx'), /contact\.created_by === previousOwner\.id/);
    assert.match(read('src/components/first-call/first-call-pack-card.tsx'), /pack\.createdBy === previousOwner\.id/);
    const actions = read('src/modules/accounts/actions.ts');
    assert.match(actions, /llamaton_previous_pending:metadata->llamaton->previous_owner->pending->>total/);
    assert.match(read('src/components/accounts/accounts-data-table-client.tsx'), /id: 'llamaton_previous'/);
  });

  it('el conteo sólo cuenta (head) y no escribe', () => {
    const server = read('src/modules/llamaton/llamaton-apply.server.ts');
    const fn = server.slice(server.indexOf('export async function countLlamatonPreviousPending'));
    assert.equal((fn.match(/head: true/g) ?? []).length, 4);
    assert.doesNotMatch(fn, /\.(insert|update|upsert|delete|rpc)\(/);
  });
});
