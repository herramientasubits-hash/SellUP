/**
 * 173 — Dólares del teléfono revelado en el candidato.
 *
 * Corre la migración 173 en PostgreSQL REAL sobre tablas mínimas y comprueba la regla:
 * créditos × tarifa activa por crédito del proveedor, 0 ⇒ 0, sin tarifa o sin créditos ⇒ NULL.
 * El caso de Prod del 02-12-2026 (Apollo, 8 créditos ⇒ US$0,069373) es el primero.
 *
 * Arnés opcional como el resto de suites `-postgres` (`npm install --no-save
 * embedded-postgres@17.6.0-beta.15`); con `SELLUP_REQUIRE_POSTGRES_HARNESS=1` (CI) no
 * resolverlo es un error, no un skip.
 */

import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, '..', '..', '..', '..');
const MIGRATION = join(repoRoot, 'supabase/migrations/173_candidate_phone_reveal_cost_usd.sql');

type PgLikeClient = {
  connect: () => Promise<void>;
  query: (sql: string, values?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>;
  end: () => Promise<void>;
};
type EmbeddedPostgresLike = {
  initialise: () => Promise<void>;
  start: () => Promise<void>;
  stop: () => Promise<void>;
  getPgClient: () => PgLikeClient;
};

let EmbeddedPostgresCtor: (new (options: Record<string, unknown>) => EmbeddedPostgresLike) | null = null;
let harnessSkipReason: string | false = false;
try {
  const require = createRequire(import.meta.url);
  const mod = require('embedded-postgres') as {
    default?: new (options: Record<string, unknown>) => EmbeddedPostgresLike;
  };
  const ctor = mod.default ?? (mod as unknown as new (o: Record<string, unknown>) => EmbeddedPostgresLike);
  if (typeof ctor === 'function') EmbeddedPostgresCtor = ctor;
  else harnessSkipReason = 'embedded-postgres resolvió sin constructor utilizable';
} catch {
  harnessSkipReason =
    'embedded-postgres no está instalado (`npm install --no-save embedded-postgres@17.6.0-beta.15`)';
}
if (harnessSkipReason && process.env.SELLUP_REQUIRE_POSTGRES_HARNESS === '1') {
  throw new Error(`SELLUP_REQUIRE_POSTGRES_HARNESS=1 y el arnés no resolvió: ${harnessSkipReason}`);
}

const APOLLO_RATE = 0.00867168;
const LUSHA_RATE = 0.06821193;

describe('173 — dólares del teléfono revelado en el candidato', { skip: harnessSkipReason }, () => {
  let postgres: EmbeddedPostgresLike;
  let client: PgLikeClient;
  let dataDir = '';

  before(async () => {
    if (!EmbeddedPostgresCtor) return;
    dataDir = mkdtempSync(join(tmpdir(), 'sellup-173-'));
    postgres = new EmbeddedPostgresCtor({
      databaseDir: dataDir,
      user: 'postgres',
      password: 'postgres',
      port: 54473,
      persistent: false,
    });
    await postgres.initialise();
    await postgres.start();
    client = postgres.getPgClient();
    await client.connect();
    await client.query(`
      CREATE TABLE public.provider_pricing_config (
        id serial PRIMARY KEY,
        provider_key text NOT NULL,
        operation_key text NOT NULL,
        unit text NOT NULL,
        unit_cost_usd numeric(12,8) NOT NULL DEFAULT 0,
        effective_from date NOT NULL DEFAULT current_date,
        is_active boolean NOT NULL DEFAULT true
      );
      CREATE TABLE public.contact_enrichment_candidates (
        id text PRIMARY KEY,
        phone_reveal_provider text,
        phone_reveal_cost_credits integer,
        phone_reveal_cost_usd numeric
      );
      INSERT INTO provider_pricing_config (provider_key, operation_key, unit, unit_cost_usd, effective_from, is_active) VALUES
        ('apollo', 'credit', 'per_credit', ${APOLLO_RATE}, '2026-10-01', true),
        ('apollo', 'credit', 'per_credit', 0.5,           '2026-01-01', false),
        ('lusha',  'credit', 'per_credit', ${LUSHA_RATE},  '2026-10-01', true),
        ('apollo', 'person_match', 'per_request', 0.9,   '2026-10-01', true);`);
    await client.query(readFileSync(MIGRATION, 'utf8'));
  });

  after(async () => {
    await client?.end().catch(() => undefined);
    await postgres?.stop().catch(() => undefined);
    if (dataDir) rmSync(dataDir, { recursive: true, force: true });
  });

  async function usd(id: string): Promise<number | null> {
    const row = (await client.query('SELECT phone_reveal_cost_usd FROM contact_enrichment_candidates WHERE id = $1', [id])).rows[0];
    return row.phone_reveal_cost_usd === null ? null : Number(row.phone_reveal_cost_usd);
  }

  it('el caso de Prod: Apollo cobra 8 al terminar el reveal ⇒ US$0,069373 (misma cifra que el usage log)', async () => {
    await client.query(`INSERT INTO contact_enrichment_candidates VALUES ('c-apollo', 'apollo', NULL, NULL)`);
    assert.equal(await usd('c-apollo'), null, 'al iniciar el reveal no hay créditos ⇒ sin dólares');
    await client.query(`UPDATE contact_enrichment_candidates SET phone_reveal_cost_credits = 8 WHERE id = 'c-apollo'`);
    assert.equal(await usd('c-apollo'), 0.069373);
  });

  it('Lusha usa su propia tarifa', async () => {
    await client.query(`INSERT INTO contact_enrichment_candidates VALUES ('c-lusha', 'lusha', 5, NULL)`);
    assert.equal(await usd('c-lusha'), Number((5 * LUSHA_RATE).toFixed(6)));
  });

  it('0 créditos ⇒ US$0 aunque no haya tarifa', async () => {
    await client.query(`INSERT INTO contact_enrichment_candidates VALUES ('c-zero', 'otro', 0, NULL)`);
    assert.equal(await usd('c-zero'), 0);
  });

  it('proveedor sin tarifa activa o sin proveedor ⇒ NULL, nunca 0', async () => {
    await client.query(`INSERT INTO contact_enrichment_candidates VALUES ('c-none', 'otro', 8, NULL)`);
    await client.query(`INSERT INTO contact_enrichment_candidates VALUES ('c-noprov', NULL, 8, NULL)`);
    assert.equal(await usd('c-none'), null);
    assert.equal(await usd('c-noprov'), null);
  });

  it('un valor escrito a mano que no cuadra con los créditos se recalcula', async () => {
    await client.query(`INSERT INTO contact_enrichment_candidates VALUES ('c-hand', 'apollo', 8, 99)`);
    assert.equal(await usd('c-hand'), 0.069373);
  });

  it('créditos NULL no tocan lo que escribió el camino', async () => {
    await client.query(`INSERT INTO contact_enrichment_candidates VALUES ('c-null', 'apollo', NULL, NULL)`);
    assert.equal(await usd('c-null'), null);
  });

  it('si la tarifa cambia después, editar OTRA columna no reescribe el costo ya fijado', async () => {
    await client.query(`ALTER TABLE contact_enrichment_candidates ADD COLUMN note text`);
    await client.query(`UPDATE provider_pricing_config SET unit_cost_usd = 1 WHERE provider_key = 'apollo' AND is_active`);
    await client.query(`UPDATE contact_enrichment_candidates SET note = 'x' WHERE id = 'c-apollo'`);
    assert.equal(await usd('c-apollo'), 0.069373);
  });
});
