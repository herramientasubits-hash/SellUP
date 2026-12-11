// 🔴 Decisión 1 (10-12): el contacto del llamatón es sólo Apollo People Search, sin revelar,
// sin Lusha, sin búsqueda extendida y sin resolver la organización. Y todo el modo real
// cuelga de ENABLE_LLAMATON. Esta guarda falla si alguien lo afloja.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(__dirname, '../../../..');
const code = (p: string) =>
  fs.readFileSync(path.join(root, p), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

describe('llamatón · modo real blindado', () => {
  const apply = code('src/modules/llamaton/llamaton-apply.server.ts');

  it('contacto: sin revelar, sin Lusha, sin organización, ≤1 candidato', () => {
    assert.match(apply, /completeContact:\s*llamatonNoReveal/);
    assert.match(apply, /fillMissingEmails:\s*llamatonNoLusha/);
    assert.match(apply, /resolveOrganization:\s*async\s*\(\)\s*=>\s*null/);
    assert.match(apply, /LLAMATON_MAX_CONTACT_CANDIDATES = 1;/);
    for (const banned of ['matchApolloPerson', 'completeContactWithApollo', 'fillMissingEmailsWithLusha', 'extended-search', 'extendedSearch', 'reveal_phone_number']) {
      assert.ok(!apply.includes(banned), `no debe usar ${banned}`);
    }
  });

  it('completar datos no escribe HubSpot salvo con su bandera', () => {
    assert.match(apply, /completeAccountProfile\(admin, \{ accountId, actorUserId: ownerId, nowIso, writeHubSpot \}\)/);
    assert.match(code('src/modules/llamaton/llamaton-apply.ts'), /writeHubSpot: ctx\.switches\.hubspotData/);
  });

  it('la ruta y el cron sólo corren con ENABLE_LLAMATON', () => {
    const route = code('src/app/api/cron/llamaton/route.ts');
    assert.match(route, /if \(!readLlamatonSwitches\(\)\.enabled\)/);
    const cron = code('src/app/api/cron/phone-reveal-recovery/route.ts');
    assert.match(cron, /if \(!dryRun && readLlamatonSwitches\(\)\.enabled\)/);
    assert.match(code('src/modules/llamaton/llamaton-run.ts'), /if \(!switches\.enabled\) return \{ status: 'disabled' \}/);
  });

  it('ninguna pieza toca presupuesto ni créditos', () => {
    for (const file of ['llamaton-apply.server.ts', 'llamaton-run.server.ts', 'llamaton-apply.ts', 'llamaton-run.ts']) {
      const source = code(`src/modules/llamaton/${file}`);
      for (const banned of ['budget_credits', 'credit_reservations', 'budget-credits']) {
        assert.ok(!source.includes(banned), `${file} no debe tocar ${banned}`);
      }
    }
  });
});
