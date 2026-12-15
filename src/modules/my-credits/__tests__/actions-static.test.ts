/**
 * «Mis créditos» — candados estáticos de la server action.
 * Cualquiera con sesión puede invocarla desde el navegador: nunca debe aceptar un
 * usuario como parámetro ni leer otra identidad que la de la sesión.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const SRC = readFileSync(join(process.cwd(), 'src/modules/my-credits/actions.ts'), 'utf8');

describe('getMyCreditUsage — candados', () => {
  it('es una server action', () => {
    assert.match(SRC, /^'use server';/);
  });

  it('no recibe parámetros', () => {
    assert.match(SRC, /export async function getMyCreditUsage\(\): Promise</);
  });

  it('exporta solo getMyCreditUsage', () => {
    const exported = [...SRC.matchAll(/^export\s+(?:async\s+)?(?:function|const|let)\s+(\w+)/gm)].map((m) => m[1]);
    assert.deepEqual(exported, ['getMyCreditUsage']);
  });

  it('la identidad sale de la sesión activa', () => {
    assert.match(SRC, /getCurrentActiveUser\(\)/);
    assert.match(SRC, /checkBudget\(providerKey, subjectId\)/);
    assert.match(SRC, /\.eq\('triggered_by', subjectId\)/);
  });

  it('«Ver como…» sólo cambia de persona con la vista previa validada en el servidor', () => {
    assert.match(SRC, /const preview = await readRolePreview\(\);/);
    assert.match(SRC, /const subjectId = preview && preview\.realUserId === me\.id \? preview\.asUser\.id : me\.id;/);
  });

  it('muestra solo lo gastado: no suma lo reservado por revelados en curso', () => {
    assert.match(SRC, /poolCredits: check\.consumedCredits,/);
    assert.doesNotMatch(SRC, /reservedCredits\s*[+,]/);
    assert.doesNotMatch(SRC, /projectedCredits/);
  });

  it('el saldo de la cuenta lo ve cualquiera sin cupo propio en la fuente (con cupo, manda el cupo)', () => {
    assert.match(SRC, /!rule && \(ACCOUNT_QUOTA_PROVIDERS as readonly string\[\]\)\.includes\(providerKey\)/);
    assert.doesNotMatch(SRC, /isAdmin|isCurrentUserAdmin/);
    assert.match(SRC, /\.\.\.ACCOUNT_QUOTA_PROVIDERS\]/);
  });

  it('leer el saldo de la cuenta NO escribe presupuesto ni tool_catalog', () => {
    const quota = readFileSync(join(process.cwd(), 'src/modules/my-credits/account-quota.server.ts'), 'utf8');
    assert.doesNotMatch(quota, /\.update\(|\.insert\(|\.upsert\(|\.delete\(|\.rpc\(/);
    // La única tabla que lee directo es el registro de uso (lo gastado por SellUp este mes).
    const tables = [...quota.matchAll(/\.from\('([^']+)'\)/g)].map((m) => m[1]);
    assert.deepEqual(tables, ['provider_usage_logs']);
    assert.doesNotMatch(quota, /budget_credits|budget_rules|credit_reservations|budget_top_ups/);
    assert.match(quota, /fetchApolloQuota\(\)/);
    assert.match(quota, /fetchLushaQuota\(\)/);
    assert.match(quota, /fetchTavilyQuota\(\)/);
    assert.match(quota, /getActiveCatalogEntries\(admin\)/);
  });
});
