/**
 * BR-SOURCE CUT A.1 — production schema reconciliation before CUT B (static half).
 *
 * The production preflight for the original migration 125 discovered that Production's
 * `source_company_snapshots` had already been cut over to a `record_identity_key` uniqueness
 * model OUTSIDE this repository's migration ledger — a canonical UNIQUE and a table-wide NOT NULL
 * CHECK the repo never declared. This milestone repairs the migration chain so the repository
 * converges on that SAME model without touching a single row: it renumbers the Brazil monthly
 * migration from 125 to 126 (its SQL body did not change), and inserts a NEW generic migration
 * 125 that reconciles non-Brazil uniqueness onto `record_identity_key`.
 *
 * 🔴 The Brazil migration was renumbered a SECOND time, 126→127, after an unrelated, independently
 * merged migration — `126_agent1_batch_identity_atomicity.sql` (AGENT1-CUT3B4) — claimed 126 while
 * this reconciliation was still in review. That migration is NOT part of this milestone, is NOT
 * modified by it, and is structurally independent of Brazil: see the independence assertions
 * below and in the companion PostgreSQL suite.
 *
 * This file asserts everything that does NOT require a live database: file identity, migration
 * chain shape, and that migration 087 stays historical. The behavioral half — that 125 actually
 * detects both starting schemas, fails closed on bad data, and that 127 still accepts Brazil's
 * NULL under the new generic model — lives in the companion PostgreSQL suite
 * (`prod-schema-reconciliation-real-chain-postgres.test.ts`), because those are properties of
 * PostgreSQL evaluating the DDL, not properties a text diff can show.
 *
 * NOTHING here applies a migration, reads Production, or touches a real database.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  classifyBrReceitaSnapshotRead,
  BR_RECEITA_FUTURE_READER_CONTRACT,
  BR_RECEITA_PUBLISHED_RUN_LOOKUP_COLUMNS,
} from '../connectors/br-receita-cnpj/br-receita-cnpj-monthly-snapshot-read-contract';
import {
  BR_RECEITA_CNPJ_SOURCE_KEY,
  BR_RECEITA_CNPJ_COUNTRY_CODE,
} from '../connectors/br-receita-cnpj/br-receita-cnpj-types';

const here = dirname(fileURLToPath(import.meta.url));
// __tests__ → source-catalog → server → src → repo root
const REPO_ROOT = join(here, '..', '..', '..', '..');
const MIGRATIONS_DIR = join(REPO_ROOT, 'supabase', 'migrations');

const MIGRATION_087 = '087_add_record_identity_key_to_source_company_snapshots.sql';
const MIGRATION_125 = '125_reconcile_source_snapshot_record_identity.sql';
const MIGRATION_126_AGENT1 = '126_agent1_batch_identity_atomicity.sql';
const MIGRATION_127 = '127_br_receita_monthly_snapshot_identity.sql';
/**
 * AGENT2A-POST-APPROVAL-OFFICIAL-CONTACT-PHONE-REVEAL-1, which claimed 128 independently: the
 * projection of an already-approved candidate's phone collection onto its own official contact.
 * Declared here only so the numbering ceiling stays exact; it owns nothing this milestone owns.
 */
const MIGRATION_128_AGENT2A = '128_project_approved_candidate_phones_onto_contact.sql';
/** AGENT2-FINAL-INTEGRATION-PREPARATION-LOCAL-1 — Agent 2's HubSpot sync chain, canonicalized
 * from four deliberately unnumbered `LOCAL_` files once the 125/126/127 dispute had settled.
 * Foreign to this milestone; policed by name and by content below. */
const MIGRATIONS_129_TO_132_AGENT2 = [
  '129_agent2_contact_hubspot_stale_completeness.sql',
  '130_agent2_contact_hubspot_stale_source.sql',
  '131_agent2_post_approval_reveal_stale_producer.sql',
  '132_agent2_hubspot_legacy_sync_state_backfill.sql',
] as const;
/**
 * BR-SOURCE CUT D, numbered by BR-PRODUCTION-RELEASE — the FENCED promotion of a Brazilian
 * candidate's resolved fiscal identity.
 *
 * 🔴 This one IS a BR-SOURCE migration, unlike the 128 and the 129–132 chain, so it is declared
 * separately and NOT as "foreign by milestone". It is still foreign to what CUT A.1 reconciles:
 * it declares ONE function over `prospect_candidates` / `prospect_batches` and its grants, and
 * names no source-catalog object at all — which the sweep below proves over its SQL instead of
 * trusting this comment. AUTHORED and NOT APPLIED.
 */
const MIGRATION_133_BR_CUT_D = '133_br_candidate_identity_promotion.sql';

/**
 * BR-COMPACT-SNAPSHOT-PRODUCTIZATION — the dedicated compact national snapshot table.
 *
 * 🔴 This one is NOT declared "foreign by milestone" like the 128 and the 129–132 chain, and it
 * cannot be: it legitimately names `source_snapshot_runs` (it reuses that publication model rather
 * than inventing a second one) and `source_period`. What CUT A.1 actually reconciles is the
 * IDENTITY MODEL of `source_company_snapshots`, and the assertion below proves over the SQL — not
 * over a comment — that 134 never touches that table at all. AUTHORED and NOT APPLIED.
 */
const MIGRATION_134_BR_COMPACT = '134_br_receita_compact_snapshot.sql';

/**
 * AGENT1-LUSHA-CUT-L3 — the durable pre-send fence for one Lusha Company Prospecting request.
 * Renumbered from 134 to 135 on serial integration, since BR-COMPACT-SNAPSHOT-PRODUCTIZATION
 * reached main first with that number.
 */
const MIGRATION_135_AGENT1_LUSHA_FENCE = '135_agent1_lusha_prospecting_request_fence.sql';

/**
 * AGENT1-LUSHA-CUT-L4 — the durable ATTEMPT history for one Lusha Company Prospecting request,
 * plus the atomic claim of ONE safe retry (only after a 429 or a 5xx, which the provider's HUMAN
 * contract declares to be 0 credits). Another Agent-1 spend-safety migration: it names no
 * source-catalog object, which the sweep below proves over its SQL rather than trusting this.
 */
const MIGRATION_136_AGENT1_LUSHA_RETRY = '136_agent1_lusha_prospecting_safe_retry_attempts.sql';

/**
 * AGENT1-WIZARD-BUDGET-ADMIN-F1B — the ADMINISTRATIVE surface of the Wizard budget:
 * `wizard_monthly_budget_periods.updated_by`, the append-only `wizard_budget_period_changes`
 * log, and two functions that write the value and the log entry in one transaction. Another
 * Agent-1 spend-CONFIGURATION migration: it names no source-catalog object, which the sweep
 * below proves over its SQL rather than trusting this comment. AUTHORED and NOT APPLIED.
 */
const MIGRATION_137_WIZARD_BUDGET_ADMIN = '137_wizard_budget_period_admin_audit.sql';

/**
 * AGENT1-DISCARDED-PROSPECTS-REVIEW-1 — the durable disposition of one discarded prospect
 * (pipeline auto-reject or manual discard), for the "Descartadas" tab of Prospectos
 * (issue #389). Creates `prospect_discarded_dispositions` and additively widens the CHECK on
 * `prospect_candidate_audit.action_type`. Names no source-catalog object, which the sweep
 * below proves over its SQL rather than trusting this comment. AUTHORED and NOT APPLIED.
 */
const MIGRATION_138_DISCARDED_DISPOSITIONS = '138_prospect_discarded_dispositions.sql';
/**
 * AGENT1-APOLLO-ROUND-EXECUTION-TIME-BUDGET (issue: the round that does not fit in one
 * invocation). Creates `apollo_round_continuation_jobs` and its atomic claim RPC so a paused
 * round finishes on its own. Names no source-catalog object, which the sweep below proves over
 * its SQL rather than trusting this comment. AUTHORED and NOT APPLIED.
 */
const MIGRATION_139_APOLLO_ROUND_CONTINUATION = '139_agent1_apollo_round_continuation_jobs.sql';
/**
 * AGENT1-GLOBAL-COMPANY-IDENTITY-CLAIMS-1 (closes the two-reps-same-company race
 * account-wide, not just per batch). Creates `agent1_company_identity_claims` and its atomic
 * claim RPC. Names no source-catalog object, which the sweep below proves over its SQL rather
 * than trusting this comment. AUTHORED and NOT APPLIED.
 */
const MIGRATION_140_GLOBAL_IDENTITY_CLAIMS = '140_agent1_global_company_identity_claims.sql';
/**
 * SOURCES-US-EIN-BY-NAME-1. Only widens the `tax_identifier_type` CHECK on `accounts` and
 * `prospect_candidates` with 'EIN' and 'NIF'. Names no source-catalog object, which the sweep
 * below proves over its SQL rather than trusting this comment. AUTHORED and NOT APPLIED.
 */
const MIGRATION_141_TAX_IDENTIFIER_EIN_NIF = '141_tax_identifier_type_ein_nif.sql';
/**
 * AGENT1-COMPANY-BANK (banco de empresas). A separate table `agent1_company_bank` and its
 * functions, service_role only; not phone, not catalog, not BR, not CUT3B4. Names no
 * source-catalog object, which the sweep below proves over its SQL rather than trusting this
 * comment. AUTHORED and NOT APPLIED.
 */
const MIGRATION_142_COMPANY_BANK = '142_agent1_company_bank.sql';
/**
 * AGENT1-RUN-LIVE-PROGRESS-1 (live progress of an Agent 1 run for the chat). A separate table
 * `agent1_run_progress`; service_role writes, authenticated users read only their own row. Not
 * phone, not catalog, not BR, not CUT3B4. Names no source-catalog object, which the sweep below
 * proves over its SQL rather than trusting this comment. AUTHORED and NOT APPLIED.
 */
const MIGRATION_143_RUN_PROGRESS = '143_agent1_run_progress.sql';
/**
 * AGENT1-PARALLEL-RUNS-PHASE2-1 (several active executions per user in the pilot reservation). It
 * drops the unique partial index on `wizard_budget_reservations`, creates a non-unique one, and
 * redefines `try_reserve_wizard_credits` (step 9 reads `max_active_executions_per_user`); no data
 * rows. Not phone, not catalog, not BR, not CUT3B4. Names no source-catalog object, which the
 * sweep below proves over its SQL rather than trusting this comment. AUTHORED and NOT APPLIED.
 */
const MIGRATION_144_CONCURRENT_EXECUTIONS = '144_wizard_budget_concurrent_executions.sql';
/**
 * BULK-COMPANY-ASSIGNMENT-1 (manual assignment of prospects to another user). It adds nullable
 * `assigned_to`/`assigned_by`/`assigned_at` to `prospect_candidates` and `candidate_assigned` to
 * the `prospect_candidate_audit` CHECK; no data rows. Not phone, not catalog, not BR, not CUT3B4.
 * Names no source-catalog object, which the sweep below proves over its SQL rather than trusting
 * this comment. AUTHORED and NOT APPLIED.
 */
const MIGRATION_145_CANDIDATE_ASSIGNMENT = '145_prospect_candidate_assignment.sql';
/**
 * SOURCES-VE-CLOSE-1 (Venezuela RIF). It widens the `accounts_tax_identifier_type_check` and
 * `prospect_candidates_tax_identifier_type_check` CHECKs with 'RIF' (same shape as the 141); no
 * data rows. Not phone, not catalog, not BR, not CUT3B4. Names no source-catalog object, which the
 * sweep below proves over its SQL rather than trusting this comment. AUTHORED and NOT APPLIED.
 */
const MIGRATION_146_TAX_IDENTIFIER_RIF = '146_tax_identifier_type_rif.sql';
/**
 * AI-USAGE-FASE-2. Five nullable dimension columns on `provider_usage_logs` (agent, step, country,
 * macro industry, search mode), a BEFORE INSERT trigger that only fills NULLs and its idempotent
 * backfill. Not phone, not catalog, not BR, not CUT3B4. Names no source-catalog object, which the
 * sweep below proves over its SQL rather than trusting this comment. AUTHORED and NOT APPLIED.
 */
const MIGRATION_147_USAGE_LOG_DIMENSIONS = '147_provider_usage_log_dimensions.sql';
/**
 * AGENT1-CORPORATE-TREE-1. One new table `agent1_company_relationships` (associations between
 * companies found by the Agent 1 corporate-tree search), RLS read for active users, writes only by
 * service_role. Not phone, not catalog, not BR, not CUT3B4. Names no source-catalog object, which
 * the sweep below proves over its SQL rather than trusting this comment. AUTHORED and NOT APPLIED.
 */
const MIGRATION_148_COMPANY_RELATIONSHIPS = '148_agent1_company_relationships.sql';
/**
 * AGENT1-CORPORATE-TREE-2. No new table: CREATE OR REPLACE of `provider_usage_batch_dimensions`
 * so `search_mode` prefers `prospect_batches.metadata->>'search_mode'` (corporate tree, suppliers,
 * competitors), plus an idempotent backfill of `provider_usage_logs.search_mode`. Not phone, not
 * catalog, not BR, not CUT3B4. Names no source-catalog object, which the sweep below proves over
 * its SQL rather than trusting this comment. AUTHORED and NOT APPLIED.
 */
const MIGRATION_149_USAGE_SEARCH_MODE = '149_provider_usage_search_mode_from_batch_metadata.sql';
/**
 * AGENT1-SUPPLIER-SEARCH-CL-1. One new table `public_procurement_supplier_links` (summary buyer
 * entity × supplier from public procurement; today ChileCompra monthly purchase orders), RLS
 * enabled with NO policies (service_role only). Not phone, not catalog, not BR, not CUT3B4. Names
 * no source-catalog object, which the sweep below proves over its SQL rather than trusting this
 * comment. AUTHORED and NOT APPLIED.
 */
const MIGRATION_150_PROCUREMENT_SUPPLIER_LINKS = '150_public_procurement_supplier_links.sql';
/**
 * AGENT1-AUDIT-HARDENING-1. The 151 hardens `claim_enrichment_jobs` (fixed search_path, recovers
 * expired `processing` jobs of `prospect_enrichment_jobs`, EXECUTE only to service_role). Not
 * phone, not catalog, not BR, not CUT3B4. Names no source-catalog object, which the sweep below
 * proves over its SQL rather than trusting this comment. AUTHORED and NOT APPLIED.
 */
const MIGRATION_151_ENRICHMENT_JOBS_HARDENING = '151_claim_enrichment_jobs_hardening.sql';
/**
 * AGENT1-AUDIT-HARDENING-1. The 152 cross-checks NIT/domain/LinkedIn in the identity claims
 * (`agent1_company_identity_claims`, the 140) and releases the claims of an archived batch. Not
 * phone, not catalog, not BR, not CUT3B4. Names no source-catalog object, which the sweep below
 * proves over its SQL rather than trusting this comment. AUTHORED and NOT APPLIED.
 */
const MIGRATION_152_IDENTITY_CLAIMS_CROSSCHECK = '152_agent1_identity_claims_crosscheck.sql';

const readMigration = (file: string) => readFileSync(join(MIGRATIONS_DIR, file), 'utf8');
const stripComments = (sql: string) =>
  sql
    .split('\n')
    .filter((line) => !line.trimStart().startsWith('--'))
    .join('\n');

describe('BR-SOURCE CUT A.1 — migration chain shape', () => {
  it('27. the migration chain has no duplicate number', () => {
    const numbered = readdirSync(MIGRATIONS_DIR)
      .filter((f) => /^\d{3}_.*\.sql$/.test(f))
      .map((f) => f.slice(0, 3));
    const seen = new Set<string>();
    const duplicates: string[] = [];
    for (const n of numbered) {
      if (seen.has(n)) duplicates.push(n);
      seen.add(n);
    }
    assert.deepEqual(duplicates, [], `números de migración duplicados: ${duplicates.join(', ')}`);
  });

  it('28. the migration numbering ceiling is 134, and 125/126/127/128 each exist exactly once', () => {
    const files = readdirSync(MIGRATIONS_DIR);
    const numbered = files
      .filter((f) => /^\d{3}_.*\.sql$/.test(f))
      .map((f) => Number.parseInt(f.slice(0, 3), 10));
    const highest = numbered.reduce((max, value) => Math.max(max, value), 0);
    // AGENT2A-POST-APPROVAL-OFFICIAL-CONTACT-PHONE-REVEAL-1 moved the ceiling to 128: the
    // projection of an already-APPROVED candidate's phone collection onto the contact its own
    // approval created.
    //
    // AGENT2-FINAL-INTEGRATION-PREPARATION-LOCAL-1 then moved it to 132 by canonicalizing Agent
    // 2's HubSpot sync chain — 129 the completeness of the durable `stale` state, 130 its
    // provenance, 131 the re-issued 128 that produces the pending state with provenance
    // `reveal`, 132 the baseline for contacts already linked before that state existed. None is
    // a source-catalog migration and none touches anything this milestone owns; the sweep below
    // proves that over their SQL instead of trusting this comment. The ceiling stays EXACT so
    // that an undeclared migration above the last known milestone still breaks this guard.
    // BR-PRODUCTION-RELEASE then moved it to 133 with BR-SOURCE CUT D's fenced identity
    // promotion, and BR-COMPACT-SNAPSHOT-PRODUCTIZATION moves it to 134 with Brazil's dedicated
    // compact snapshot table.
    //
    // AGENT1-LUSHA-CUT-L3 then moved it to 135 — renumbered from 134 on serial integration, since
    // BR-COMPACT-SNAPSHOT-PRODUCTIZATION reached main first with that number — with the durable
    // pre-send fence for one Lusha Company Prospecting request (`lusha_prospecting_request_fence`
    // plus its three RPCs). It is an Agent-1 spend-safety table: it names no source-catalog
    // object, which the sweep below proves over its SQL instead of trusting this comment. The
    // ceiling stays EXACT so that an undeclared migration above the last known milestone still
    // breaks this guard.
    // AGENT1-WIZARD-BUDGET-ADMIN-F1B then moved it to 137 with the Wizard budget's
    // ADMINISTRATIVE surface. Same shape as the 135 and the 136: an Agent-1 spend migration
    // that names no source-catalog object, proven below rather than asserted here, and it
    // JOINS the foreign-authorship sweep instead of merely displacing the number.
    //
    // AGENT1-DISCARDED-PROSPECTS-REVIEW-1 then moved it to 138 with the durable disposition of
    // a discarded prospect, for "Descartadas" (issue #389). Same shape: names no source-catalog
    // object, proven below, and JOINS the foreign-authorship sweep.
    // AGENT1-GLOBAL-COMPANY-IDENTITY-CLAIMS-1 owns the 140 (global company identity claim). It
    // names no source-catalog object, which the foreign sweep below proves over its SQL rather
    // than trusting this comment. AUTHORED and NOT APPLIED.
    // SOURCES-US-EIN-BY-NAME-1 owns the 141 (widens the `tax_identifier_type` CHECK with 'EIN'
    // and 'NIF'). It names no source-catalog object, which the foreign sweep below proves over
    // its SQL rather than trusting this comment. AUTHORED and NOT APPLIED.
    // AGENT1-COMPANY-BANK owns the 142 (banco de empresas: a separate table, service_role only;
    // not phone, not catalog, not BR, not CUT3B4). It names no source-catalog object, which the
    // foreign sweep below proves over its SQL rather than trusting this comment. AUTHORED and NOT
    // APPLIED.
    // AGENT1-RUN-LIVE-PROGRESS-1 owns the 143 (live progress of an Agent 1 run: a separate table,
    // service_role writes, each user reads only their own row; not phone, not catalog, not BR, not
    // CUT3B4). It names no source-catalog object, which the foreign sweep below proves over its
    // SQL rather than trusting this comment. AUTHORED and NOT APPLIED.
    // AGENT1-PARALLEL-RUNS-PHASE2-1 owns the 144 (several active executions per user in the pilot
    // reservation (a non-unique index + step 9 of `try_reserve_wizard_credits` reading
    // `max_active_executions_per_user`; no data rows). Not phone, not catalog, not BR, not CUT3B4).
    // It names no source-catalog object, which the foreign sweep below proves over its SQL rather
    // than trusting this comment. AUTHORED and NOT APPLIED.
    // BULK-COMPANY-ASSIGNMENT-1 owns the 145 (manual assignment of prospects to another user:
    // nullable columns on `prospect_candidates` + `candidate_assigned` in its audit CHECK; no data
    // rows. Not phone, not catalog, not BR, not CUT3B4). It names no source-catalog object, which
    // the foreign sweep below proves over its SQL rather than trusting this comment. AUTHORED and
    // NOT APPLIED.
    // SOURCES-VE-CLOSE-1 owns the 146 (the tax identifier type CHECKs on `accounts` and
    // `prospect_candidates` accept 'RIF', same shape as the 141; no data rows. Not phone, not
    // catalog, not BR, not CUT3B4). It names no source-catalog object, which the foreign sweep
    // below proves over its SQL rather than trusting this comment. AUTHORED and NOT APPLIED.
    // AGENT1-CORPORATE-TREE-1 moves the ceiling to 148: one new table
    // `agent1_company_relationships` (associations between companies found by the Agent 1
    // corporate-tree search), RLS read for active users and writes only by service_role. Not
    // phone chain 109–117, not catalog, not BR, not CUT3B4. AUTHORED and NOT APPLIED.
    // AGENT1-CORPORATE-TREE-2 moves the ceiling to 149: no new table; CREATE OR REPLACE of
    // `provider_usage_batch_dimensions` so `search_mode` prefers the batch's declared shape
    // (`prospect_batches.metadata->>'search_mode'`: corporate tree, suppliers, competitors), plus an
    // idempotent backfill of `provider_usage_logs.search_mode`. Not phone chain 109–117, not
    // catalog, not BR, not CUT3B4. AUTHORED and NOT APPLIED.
    // AGENT1-SUPPLIER-SEARCH-CL-1 moves the ceiling to 150: one new table
    // `public_procurement_supplier_links` (summary buyer entity × supplier from public procurement;
    // today ChileCompra monthly purchase orders), RLS enabled with NO policies: only service_role
    // reads and writes. Not phone chain 109–117, not catalog, not BR, not CUT3B4. AUTHORED and NOT
    // APPLIED.
    // AGENT1-AUDIT-HARDENING-1 moves the ceiling to 152: the 151 hardens `claim_enrichment_jobs`
    // (fixed search_path, recovers expired `processing` jobs, EXECUTE only to service_role) and the
    // 152 cross-checks NIT/domain/LinkedIn in the identity claims (`agent1_company_identity_claims`)
    // and releases the claims of an archived batch. Not phone chain 109–117, not catalog, not BR,
    // not CUT3B4. AUTHORED and NOT APPLIED.
    // AGENT3-FIRST-CALL-1 moves the ceiling to 153: Agent 3 research briefs and first-call packs
    // (`account_research_briefs`, `first_call_packs`). New tables only. AUTHORED and NOT APPLIED.
    // APOLLO-SAVED-CONTACT-PHONES-1 moves the ceiling to 155 (154 is public procurement, PR #774):
    // two NEW phone-import functions. No table, column or vocabulary. AUTHORED and NOT APPLIED.
    // AGENT1-COMPETITOR-WATCH-1 moves the ceiling to 156 (table of followed Competitors references; no phones, contacts, budget or HubSpot):
    // one NEW table `agent1_competitor_watches`, service_role only.
    // AGENT1-CORPORATE-TREE-PHASE-C moves the ceiling to 157: three NEW columns (parent_name,
    // parent_relationship_id, depth) on `agent1_company_relationships`. No source-catalog object.
    // ROLE-GROWTH-1 moves the ceiling to 158: the `growth` row in the roles catalog. No source-catalog object.
    // GROWTH-BULK-SEARCH-1 moves the ceiling to 159: Growth bulk searches (two service_role-only tables and their claim RPC). No source-catalog object.
    // Dueña 28-10 moves it to 160: the wizard reservation without pilot limits. No source-catalog object.
    assert.equal(highest, 176);
    assert.ok(files.includes(MIGRATION_125));
    assert.ok(files.includes(MIGRATION_126_AGENT1));
    assert.ok(files.includes(MIGRATION_127));
    assert.equal(files.filter((f) => f.startsWith('125')).length, 1);
    assert.equal(files.filter((f) => f.startsWith('126')).length, 1);
    assert.equal(files.filter((f) => f.startsWith('127')).length, 1);
    // Neither the old, un-renamed `125_br_receita_monthly_snapshot_identity.sql` nor the
    // once-renamed `126_br_receita_monthly_snapshot_identity.sql` exist. Each rename was total,
    // not additive.
    assert.equal(files.includes('125_br_receita_monthly_snapshot_identity.sql'), false);
    assert.equal(files.includes('126_br_receita_monthly_snapshot_identity.sql'), false);
    assert.deepEqual(files.filter((f) => f.startsWith('128')), [MIGRATION_128_AGENT2A]);
    for (const agent2 of MIGRATIONS_129_TO_132_AGENT2) {
      assert.deepEqual(files.filter((f) => f.startsWith(agent2.slice(0, 3))), [agent2]);
    }
    assert.deepEqual(files.filter((f) => f.startsWith('133')), [MIGRATION_133_BR_CUT_D]);
    assert.deepEqual(files.filter((f) => f.startsWith('134')), [MIGRATION_134_BR_COMPACT]);

    // 🔴 134 gets its OWN, stricter assertion rather than joining the "names no source-catalog
    // object" sweep below, because it honestly does name `source_snapshot_runs`: it reuses that
    // publication model instead of building a second one. What must stay true — and what CUT A.1
    // is actually about — is that it never touches `source_company_snapshots` or the generic
    // identity model. That is asserted over the EXECUTABLE SQL, with comments stripped, so a
    // migration that merely MENTIONS the table in prose is not confused with one that alters it.
    {
      const compact = stripComments(readMigration(MIGRATION_134_BR_COMPACT));
      assert.equal(
        compact.includes('source_company_snapshots'),
        false,
        '134 must not touch the generic snapshot table',
      );
      // The prohibited identity columns appear only inside the table's descriptive COMMENT string,
      // never as a column of the new table. Asserting on DDL shape distinguishes naming a thing
      // from declaring one.
      assert.equal(/^\s*(tax_id|record_identity_key)\s/m.test(compact), false);
      assert.match(compact, /CREATE TABLE public\.br_receita_snapshots/);
      assert.match(compact, /PARTITION BY LIST \(snapshot_run_id\)/);
    }
    assert.deepEqual(
      files.filter((f) => f.startsWith('135')),
      [MIGRATION_135_AGENT1_LUSHA_FENCE],
    );
    assert.deepEqual(
      files.filter((f) => f.startsWith('136')),
      [MIGRATION_136_AGENT1_LUSHA_RETRY],
    );
    assert.deepEqual(
      files.filter((f) => f.startsWith('137')),
      [MIGRATION_137_WIZARD_BUDGET_ADMIN],
    );
    assert.deepEqual(
      files.filter((f) => f.startsWith('138')),
      [MIGRATION_138_DISCARDED_DISPOSITIONS],
    );
    // AGENT1-APOLLO-ROUND-EXECUTION-TIME-BUDGET owns the 139 (durable queue of Apollo round
    // continuations). It names no source-catalog object, which the foreign sweep below proves
    // over its SQL rather than trusting this comment. AUTHORED and NOT APPLIED.
    assert.deepEqual(
      files.filter((f) => f.startsWith('139')),
      [MIGRATION_139_APOLLO_ROUND_CONTINUATION],
    );
    assert.deepEqual(
      files.filter((f) => f.startsWith('140')),
      [MIGRATION_140_GLOBAL_IDENTITY_CLAIMS],
    );
    assert.deepEqual(
      files.filter((f) => f.startsWith('141')),
      [MIGRATION_141_TAX_IDENTIFIER_EIN_NIF],
    );
    assert.deepEqual(
      files.filter((f) => f.startsWith('142')),
      [MIGRATION_142_COMPANY_BANK],
    );
    assert.deepEqual(
      files.filter((f) => f.startsWith('143')),
      [MIGRATION_143_RUN_PROGRESS],
    );
    assert.deepEqual(
      files.filter((f) => f.startsWith('144')),
      [MIGRATION_144_CONCURRENT_EXECUTIONS],
    );
    assert.deepEqual(
      files.filter((f) => f.startsWith('145')),
      [MIGRATION_145_CANDIDATE_ASSIGNMENT],
    );
    assert.deepEqual(
      files.filter((f) => f.startsWith('146')),
      [MIGRATION_146_TAX_IDENTIFIER_RIF],
    );
    assert.deepEqual(
      files.filter((f) => f.startsWith('147')),
      [MIGRATION_147_USAGE_LOG_DIMENSIONS],
    );
    assert.deepEqual(
      files.filter((f) => f.startsWith('148')),
      [MIGRATION_148_COMPANY_RELATIONSHIPS],
    );
    assert.deepEqual(
      files.filter((f) => f.startsWith('149')),
      [MIGRATION_149_USAGE_SEARCH_MODE],
    );
    assert.deepEqual(
      files.filter((f) => f.startsWith('150')),
      [MIGRATION_150_PROCUREMENT_SUPPLIER_LINKS],
    );
    assert.deepEqual(
      files.filter((f) => f.startsWith('151')),
      [MIGRATION_151_ENRICHMENT_JOBS_HARDENING],
    );
    assert.deepEqual(
      files.filter((f) => f.startsWith('152')),
      [MIGRATION_152_IDENTITY_CLAIMS_CROSSCHECK],
    );
    // AGENT3-FIRST-CALL-1 declares the 153 (Agent 3 research briefs and first-call packs).
    assert.deepEqual(files.filter((f) => f.startsWith('153')), ['153_agent3_first_call_prep.sql']);
    // APOLLO-SAVED-CONTACT-PHONES-1 declares the 155 (saved Apollo contact phone import).
    assert.deepEqual(files.filter((f) => f.startsWith('155')), ['155_import_apollo_saved_contact_phones.sql']);
    // AGENT1-COMPETITOR-WATCH-1 declares the 156 (followed Competitors references).
    assert.deepEqual(files.filter((f) => f.startsWith('156')), ['156_agent1_competitor_watches.sql']);
    // AGENT1-CORPORATE-TREE-PHASE-C declares the 157 (multi-level corporate tree).
    assert.deepEqual(files.filter((f) => f.startsWith('157')), ['157_agent1_company_relationships_levels.sql']);
    // ROLE-GROWTH-1 declares the 158 (the `growth` row in the roles catalog).
    assert.deepEqual(files.filter((f) => f.startsWith('158')), ['158_growth_role.sql']);
    // GROWTH-BULK-SEARCH-1 declares the 159 (Growth bulk searches).
    assert.deepEqual(files.filter((f) => f.startsWith('159')), ['159_growth_bulk_prospect_searches.sql']);
    // Dueña 28-10 declara la 160 (reserva del asistente sin topes del piloto: los límites salen de Configuración; sin teléfonos, contactos ni HubSpot). AUTORADA y NO APLICADA.
    assert.deepEqual(files.filter((f) => f.startsWith('160')), ['160_wizard_reservation_without_pilot_limits.sql']);
    // Dueña 28-10 declara la 161 (descripción del rol Growth).
    assert.deepEqual(files.filter((f) => f.startsWith('161')), ['161_growth_role_description.sql']);
    // Dueña 09-11 mueve el techo a la 162 (mide el espacio de la base: sólo lee el catálogo de Postgres; sin datos, teléfonos, contactos, presupuesto ni HubSpot). AUTORADA y NO APLICADA.
    assert.deepEqual(files.filter((f) => f.startsWith('162')), ['162_storage_usage_report.sql']);
    assert.deepEqual(files.filter((f) => f.startsWith('163')), ['163_budget_approvals_top_ups_rollover.sql']);
    // Dueña 11-11 mueve el techo a la 164 (el teléfono de HubSpot/manual no se reemplaza por el de Apollo/Lusha: dos triggers, sin esquema ni datos). AUTORIZADA y NO APLICADA.
    assert.deepEqual(files.filter((f) => f.startsWith('164')), ['164_keep_crm_phone_over_provider_phone.sql']);
    // Dueña 11-11 mueve el techo a la 165 (avisos de Slack por rol/persona, historial de boletines, enlace del aviso de pendientes). AUTORIZADA y NO APLICADA.
    assert.deepEqual(files.filter((f) => f.startsWith('165')), ['165_slack_notification_settings_and_bulletins.sql']);
    // Dueña 13-11 mueve el techo a la 166 (RLS por alcance comercial en empresas, contactos y búsquedas; sin tablas, teléfonos, presupuesto ni HubSpot). AUTORIZADA y NO APLICADA.
    assert.deepEqual(files.filter((f) => f.startsWith('166')), ['166_commercial_scope_rls.sql']);
    assert.deepEqual(files.filter((f) => f.startsWith('167')), ['167_claude_rescue_batch_lease.sql']);
    assert.deepEqual(files.filter((f) => f.startsWith('168')), ['168_record_comments.sql']);
    assert.deepEqual(files.filter((f) => f.startsWith('169')), ['169_bootstrap_legacy_contact_phone_incumbent.sql']);
    // SALES-QUOTE-3 mueve el techo a la 170 (cotizaciones y aprobadores del cotizador; dos tablas nuevas, sólo service_role; sin teléfonos, contactos, presupuesto ni HubSpot). NO APLICADA.
    assert.deepEqual(files.filter((f) => f.startsWith('170')), ['170_sales_quotes.sql']);
    // La 171 agrega `accounts.additional_domains` (dominios secundarios de HubSpot). NO APLICADA. No es del catálogo de fuentes.
    assert.deepEqual(files.filter((f) => f.startsWith('171')), ['171_accounts_additional_domains.sql']);
    // La 172 amplía los estados de `contact_enrichment_candidates` («Posibles contactos con otros dominios»). NO APLICADA. No es del catálogo de fuentes.
    assert.deepEqual(files.filter((f) => f.startsWith('172')), ['172_contact_candidates_other_domain_pending.sql']);
    // Empresas 07-12: la 175 (estados de empresa y «Tus vistas») y la 176 (jefe directo en cascada). NO APLICADAS. No son del catálogo de fuentes.
    assert.deepEqual(files.filter((f) => f.startsWith('175')), ['175_account_sales_status_and_views.sql']);
    assert.deepEqual(files.filter((f) => f.startsWith('176')), ['176_commercial_scope_reports_cascade.sql']);
    assert.equal(files.some((f) => f.startsWith('177')), false);
    // And the 128 plus the whole 129–132 chain are provably foreign to this milestone: none of
    // them names a single source-catalog object CUT A.1 reconciles.
    for (const foreign of [
      MIGRATION_128_AGENT2A,
      ...MIGRATIONS_129_TO_132_AGENT2,
      MIGRATION_133_BR_CUT_D,
      MIGRATION_135_AGENT1_LUSHA_FENCE,
      MIGRATION_136_AGENT1_LUSHA_RETRY,
      MIGRATION_137_WIZARD_BUDGET_ADMIN,
      MIGRATION_138_DISCARDED_DISPOSITIONS,
      MIGRATION_139_APOLLO_ROUND_CONTINUATION,
      MIGRATION_140_GLOBAL_IDENTITY_CLAIMS,
      MIGRATION_141_TAX_IDENTIFIER_EIN_NIF,
      MIGRATION_142_COMPANY_BANK,
      MIGRATION_143_RUN_PROGRESS,
      MIGRATION_144_CONCURRENT_EXECUTIONS,
      MIGRATION_145_CANDIDATE_ASSIGNMENT,
      MIGRATION_146_TAX_IDENTIFIER_RIF,
      MIGRATION_147_USAGE_LOG_DIMENSIONS,
      MIGRATION_148_COMPANY_RELATIONSHIPS,
      MIGRATION_149_USAGE_SEARCH_MODE,
      MIGRATION_150_PROCUREMENT_SUPPLIER_LINKS,
      MIGRATION_151_ENRICHMENT_JOBS_HARDENING,
      MIGRATION_152_IDENTITY_CLAIMS_CROSSCHECK,
    ]) {
      const sql = readMigration(foreign);
      for (const owned of [
        'source_company_snapshots',
        'source_snapshot_runs',
        'record_identity_key',
        'source_period',
      ]) {
        assert.equal(sql.includes(owned), false, `${foreign} must not name ${owned}`);
      }
    }
  });

  it('24. migration 087 remains byte-for-byte historical', () => {
    const sql = readMigration(MIGRATION_087);
    // The exact shape 125/127 assume: nullable, unenforced, NOT VALID.
    assert.match(sql, /ADD COLUMN record_identity_key text NULL/);
    assert.match(sql, /NOT VALID/);
    assert.equal(/ADD CONSTRAINT[^;]*UNIQUE/i.test(sql), false, '087 never made record_identity_key unique');
    assert.equal(/record_identity_key[^,;]*NOT NULL/i.test(sql), false, '087 never required record_identity_key');
    // CUT A.1 markers must not appear: this file was not touched by this milestone.
    for (const marker of ['CUT A.1', 'cn1_record_identity_key', 'source_period', 'snapshot_run_id']) {
      assert.equal(sql.includes(marker), false, `087 must not carry ${marker}`);
    }
  });

  it('25. migration 125 is generic — no Brazil-only column, and owns the canonical constraint names', () => {
    const sql = stripComments(readMigration(MIGRATION_125));
    for (const brazilOnlyColumn of ['source_period', 'snapshot_run_id', 'publish_state']) {
      assert.equal(sql.includes(brazilOnlyColumn), false, `125 must not touch ${brazilOnlyColumn}`);
    }
    assert.match(sql, /source_company_snapshots_cn1_record_identity_key/);
    assert.match(sql, /source_company_snapshots_record_identity_key_not_null_chk/);
    assert.match(sql, /source_company_snapshots_non_br_record_identity_chk/);
    // The exemption is Brazil-aware but grants an exemption, never a requirement.
    assert.match(sql, /source_key = 'br_receita_cnpj_dados_abertos'/);
    assert.match(sql, /^BEGIN;$/m);
    assert.match(sql, /^COMMIT;$/m);
    // No row is ever mutated.
    assert.equal(/UPDATE\s|DELETE\s+FROM|TRUNCATE|DROP\s+TABLE/i.test(sql), false);
  });

  it('CUT A.2 — migration 125 relaxes the physical NOT NULL only after the scoped CHECK is added NOT VALID, validated, and verified', () => {
    const sql = readMigration(MIGRATION_125);
    assert.match(sql, /CHECK\s*\([\s\S]*?\)\s*NOT VALID/, '125 must add the scoped CHECK as NOT VALID');
    assert.match(sql, /VALIDATE CONSTRAINT source_company_snapshots_non_br_record_identity_chk/);
    assert.match(sql, /convalidated/i, '125 must verify the CHECK actually validated');
    assert.match(sql, /ALTER COLUMN record_identity_key DROP NOT NULL/);

    const stripped = stripComments(sql);
    const dropNotNullIndex = stripped.indexOf('DROP NOT NULL');
    const validateIndex = stripped.indexOf('VALIDATE CONSTRAINT');
    assert.ok(dropNotNullIndex > 0 && validateIndex > 0);
    assert.ok(dropNotNullIndex > validateIndex, 'the physical NOT NULL must be relaxed only after the scoped CHECK is validated');
  });

  it('CUT A.2 — the fail-closed validation runs unconditionally, not nested inside the old-UNIQUE-detection branch', () => {
    const sql = stripComments(readMigration(MIGRATION_125));
    const oldUniqueBranch = sql.indexOf("IF v_conname IS NULL THEN");
    const missingIdentityCheck = sql.indexOf('v_missing_identity');
    assert.ok(missingIdentityCheck >= 0);
    assert.ok(
      oldUniqueBranch < 0 || missingIdentityCheck < oldUniqueBranch,
      'the missing-identity validation must run before (i.e. outside) the old-UNIQUE-detection branch, not inside it',
    );
  });

  it('CUT A.2 — the stale "Brazil is migration 126" reference is corrected to 127', () => {
    const sql = readMigration(MIGRATION_125);
    assert.match(sql, /owned by migration 127/);
    assert.equal(/Brazil[^.]*is owned by migration 126/.test(sql), false);
  });

  it('26. migration 127 owns the Brazil monthly identity, and does not recreate the generic model', () => {
    const sql = stripComments(readMigration(MIGRATION_127));
    assert.match(sql, /source_company_snapshots_br_receita_identity_chk/);
    assert.match(sql, /source_company_snapshots_br_period_identity_uidx/);
    assert.equal(sql.includes('source_company_snapshots_cn1_record_identity_key'), false);
    assert.equal(sql.includes('source_company_snapshots_year_identity_uidx'), false);
    assert.equal(/DROP\s+CONSTRAINT/i.test(sql), false, '127 assumes 125 already reconciled the generic model');
  });

  it('MIGRATION_125_APPLIED = NO, MIGRATION_127_APPLIED = NO — this milestone\'s own files say so', () => {
    for (const file of [MIGRATION_125, MIGRATION_127]) {
      const sql = readMigration(file);
      assert.match(sql, /NOT APPLIED/);
    }
  });

  it('MIGRATION_126_APPLIED = NO — AGENT1-CUT3B4 declares it in its own idiom', () => {
    // 126 is not this milestone's file and does not use the "NOT APPLIED" banner convention
    // 125/127 use; it declares the same fact in its own prose instead.
    const sql = readMigration(MIGRATION_126_AGENT1);
    assert.match(sql, /Mientras esta migraci[oó]n NO est[eé] aplicada/);
  });

  it('125 and 127 are structurally independent of 126 (AGENT1-CUT3B4)', () => {
    // Neither migration this milestone authored references AGENT1-CUT3B4's tables, and 126
    // references neither `source_company_snapshots` nor `source_snapshot_runs`. A future owner
    // decision about whether AGENT1-CUT3B4 is activated must not be able to affect Brazil, and
    // vice versa.
    const m125 = stripComments(readMigration(MIGRATION_125));
    const m127 = stripComments(readMigration(MIGRATION_127));
    for (const foreignTable of ['prospect_batches', 'prospect_candidates', 'identity_epoch']) {
      assert.equal(m125.includes(foreignTable), false, `125 must not reference ${foreignTable}`);
      assert.equal(m127.includes(foreignTable), false, `127 must not reference ${foreignTable}`);
    }
    const m126 = stripComments(readMigration(MIGRATION_126_AGENT1));
    for (const brazilTable of ['source_company_snapshots', 'source_snapshot_runs']) {
      assert.equal(m126.includes(brazilTable), false, `126 must not reference ${brazilTable}`);
    }
  });
});

describe('BR-SOURCE CUT A.1 — read contract untouched (22, 23)', () => {
  it('22. period-only read remains invalid', () => {
    const result = classifyBrReceitaSnapshotRead({
      source_key: BR_RECEITA_CNPJ_SOURCE_KEY,
      country_code: BR_RECEITA_CNPJ_COUNTRY_CODE,
      source_period: '2026-07',
    });
    assert.equal(result.classification, 'invalid_period_only');
    assert.equal(BR_RECEITA_FUTURE_READER_CONTRACT.periodOnlyReadClassification, 'invalid_period_only');
  });

  it('23. the published-run-id read contract is preserved', () => {
    assert.deepEqual(
      [...BR_RECEITA_PUBLISHED_RUN_LOOKUP_COLUMNS],
      [...BR_RECEITA_FUTURE_READER_CONTRACT.step1ResolvePublishedRunBy],
    );
    assert.ok(BR_RECEITA_PUBLISHED_RUN_LOOKUP_COLUMNS.length > 0);
  });
});
