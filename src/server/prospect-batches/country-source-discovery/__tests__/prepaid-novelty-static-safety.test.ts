/**
 * AGENT1-COUNTRY-SOURCE-PREPAID-NOVELTY-GATE-1 §§ 15, 25, 27, 28 — garantías
 * ESTÁTICAS sobre el orden y sobre lo que la capa gratuita no puede hacer.
 *
 * 🔴 Todo lo que se busca se busca sobre el código con los COMENTARIOS FUERA. Una
 * guarda que lea el cuerpo crudo convierte «citar el nombre de un módulo en la
 * prosa» en «importarlo», y ya produjo un falso positivo en este repo.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(__dirname, '../../../../..');

function read(rel: string): string {
  return readFileSync(path.join(ROOT, rel), 'utf8');
}

/** Quita comentarios de bloque y de línea: la prosa no es código. */
function stripTsComments(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .map((line) => {
      const idx = line.indexOf('//');
      return idx === -1 ? line : line.slice(0, idx);
    })
    .join('\n');
}

const PREPAID_DIR = 'src/server/prospect-batches/country-source-discovery';
const PURE_DIR = 'src/modules/prospect-batches/prepaid-novelty';
const LUSHA_ACTION = 'src/modules/prospect-batches/lusha-pending-review-actions.ts';
const WIZARD_ACTION = 'src/modules/prospect-batches/chat-wizard-execution/wizard-execution-actions.ts';

function listSources(dir: string): string[] {
  return readdirSync(path.join(ROOT, dir))
    .filter((f) => f.endsWith('.ts'))
    .map((f) => `${dir}/${f}`);
}

test('§ 27/§ 28 — la capa gratuita no puede llamar a ningún proveedor de pago', () => {
  const forbidden = [
    'lusha-client',
    'searchLushaCompaniesV3',
    'getLushaApiKey',
    'apollo-client',
    'runIncrementalProspectingSearch',
    'tavily',
  ];
  for (const rel of [...listSources(PREPAID_DIR), ...listSources(PURE_DIR)]) {
    const code = stripTsComments(read(rel));
    for (const needle of forbidden) {
      assert.ok(
        !code.includes(needle),
        `${rel} no debe poder alcanzar al proveedor (${needle})`,
      );
    }
  }
});

test('§ 15 — la capa gratuita no puede reservar, confirmar ni liberar créditos', () => {
  const forbidden = [
    'reserveWizardPilotCredits',
    'confirmWizardPilotCredits',
    'releaseWizardPilotCredits',
    'estimateLushaRunCredits',
    'estimateCreditsForProvider',
  ];
  for (const rel of [...listSources(PREPAID_DIR), ...listSources(PURE_DIR)]) {
    const code = stripTsComments(read(rel));
    for (const needle of forbidden) {
      assert.ok(!code.includes(needle), `${rel} no debe poder gastar (${needle})`);
    }
  }
});

test('§ 27 — la fuente de Colombia NO hace llamadas externas en vivo', () => {
  // El snapshot es local a Supabase. Ni `fetch`, ni datos.gov.co, ni Socrata.
  for (const rel of listSources(PREPAID_DIR)) {
    const code = stripTsComments(read(rel));
    assert.ok(!code.includes('datos.gov.co'), `${rel} no debe llamar a datos.gov.co`);
    assert.ok(!/\bfetch\s*\(/.test(code), `${rel} no debe hacer fetch`);
    assert.ok(
      !code.includes('runSocrataCandidateDryRun'),
      `${rel} no debe ejecutar el dry-run de Socrata`,
    );
  }
});

test('§ 28 — la capa gratuita no escribe en HubSpot', () => {
  for (const rel of [...listSources(PREPAID_DIR), ...listSources(PURE_DIR)]) {
    const code = stripTsComments(read(rel));
    for (const needle of ['hubspot-company-writer', 'createHubSpotCompany', 'updateHubSpotCompany']) {
      assert.ok(!code.includes(needle), `${rel} no debe escribir en HubSpot (${needle})`);
    }
  }
});

test('§ 15 — en la ruta Lusha, la capa gratuita corre ANTES de estimar y de reservar', () => {
  const code = stripTsComments(read(LUSHA_ACTION));
  const gateAt = code.indexOf('runPrePaidNoveltyDiscovery(');
  const estimateAt = code.indexOf('estimateLushaRunCredits(');
  const reserveAt = code.indexOf('guardLushaRunBudget(');

  assert.ok(gateAt > 0, 'la capa gratuita debe estar cableada');
  assert.ok(estimateAt > 0 && reserveAt > 0);
  assert.ok(gateAt < estimateAt, 'la capa gratuita va antes de la estimación');
  assert.ok(gateAt < reserveAt, 'la capa gratuita va antes de la reserva');
});

test('§ 15 — en la ruta Apollo/Tavily, la capa gratuita corre ANTES de estimar y de reservar', () => {
  const code = stripTsComments(read(WIZARD_ACTION));
  const gateAt = code.indexOf('deps.runPrePaidNoveltyDiscovery');
  const estimateAt = code.indexOf('estimateCreditsForProvider(discoveryProvider)');
  const reserveAt = code.indexOf('deps.reserveBudget(');

  assert.ok(gateAt > 0, 'la capa gratuita debe estar cableada');
  assert.ok(estimateAt > 0 && reserveAt > 0);
  assert.ok(gateAt < estimateAt, 'la capa gratuita va antes de la estimación');
  assert.ok(gateAt < reserveAt, 'la capa gratuita va antes de la reserva');
});

test('§ 25 — LAS DOS rutas consumen EL MISMO runner previo al pago', () => {
  const lusha = stripTsComments(read(LUSHA_ACTION));
  const wizard = stripTsComments(read(WIZARD_ACTION));
  const sharedRunnerModule = 'country-source-discovery/run-prepaid-novelty-discovery.server';

  assert.ok(lusha.includes(sharedRunnerModule), 'la ruta Lusha importa el runner compartido');
  assert.ok(wizard.includes(sharedRunnerModule), 'la ruta Apollo/Tavily importa el runner compartido');
});

test('🔴 § 5 — no existe una segunda taxonomía: la evidencia sale del catálogo canónico', () => {
  const files = listSources(PREPAID_DIR);
  const precision = files.find((f) => f.endsWith('country-source-macro-precision.ts'));
  const index = files.find((f) => f.endsWith('macro-ciiu-index.ts'));
  assert.ok(precision && index);

  for (const rel of [precision, index]) {
    const code = stripTsComments(read(rel));
    assert.ok(
      code.includes('assessDeclaredMacroIndustryEvidence'),
      `${rel} debe usar el evaluador canónico`,
    );
  }

  // Y ningún módulo de la capa declara términos macro propios.
  for (const rel of files) {
    const code = stripTsComments(read(rel));
    assert.ok(
      !code.includes('confirming:') && !code.includes('parentIndustries:'),
      `${rel} no debe declarar términos de evidencia propios`,
    );
  }
});

/**
 * 🔴 RATCHET INVERTIDO, NO BORRADO (AGENT1-PROVIDER-SEEN-MEMORY-2).
 *
 * La versión anterior medía el MÁXIMO GLOBAL de `supabase/migrations` y exigía que no
 * pasara de 122. Esa forma tenía dos problemas, y el repo ya los había diagnosticado en
 * `identity-key-repair-migration-static.test.ts`: un máximo global no dice nada sobre
 * ESTE hito —cualquier trabajo ajeno lo mueve— y, del otro lado, subir el número a 123
 * habría dejado pasar CUALQUIER migración nueva sin mirar qué hace.
 *
 * Lo que la capa gratuita prometió, y sigue cumpliendo, es que NO NECESITA ESQUEMA: lee
 * tablas que ya existían y no crea ninguna. Eso es lo que se mide ahora, más el hecho de
 * que la única migración por encima de la línea base es la de la memoria provider-seen,
 * que es un ADDENDUM distinto y que se declara NO aplicada.
 */
test('§ 28 — la capa gratuita no necesita esquema, y lo único por encima de 122 es la memoria provider-seen', () => {
  const MIGRATION_BASELINE = 122;
  const migrations = readdirSync(path.join(ROOT, 'supabase/migrations')).filter((f) =>
    f.endsWith('.sql'),
  );

  const above = migrations
    .filter((f) => Number.parseInt(f.slice(0, 3), 10) > MIGRATION_BASELINE)
    .sort();
  assert.deepEqual(
    above,
    [
      '123_provider_seen_entities.sql',
      // AGENT2A-CROSS-PROVIDER-PHONE-IDENTITY-RESOLUTION-1: identidad provider-native del
      // reveal de TELÉFONO (Agente 2A). No tiene nada que ver con la capa gratuita de
      // descubrimiento que esta guarda protege — no nombra `prospect_candidates`,
      // `provider_seen_entities` ni ninguna tabla de wizard— y trae su propia guarda
      // estática. Se declara NO aplicada en Producción.
      '124_cross_provider_phone_identity.sql',
      // BR-SOURCE CUT A.1: unicidad GENÉRICA de `record_identity_key` sobre
      // `source_company_snapshots` para fuentes NO brasileñas. Nada que ver con la capa gratuita
      // que esta guarda protege — no nombra `prospect_candidates` ni ninguna tabla de wizard — y
      // trae su propia guarda estática. Está AUTORADA y NO APLICADA.
      '125_reconcile_source_snapshot_record_identity.sql',
      // BR-SOURCE-FUNCTIONAL-CUT-A: identidad MENSUAL del snapshot de Receita (`source_period`
      // + unicidad period-aware sobre `source_company_snapshots`, estado de publicación en
      // `source_snapshot_runs`). Nada que ver con la capa gratuita que esta guarda protege — no
      // nombra `prospect_candidates` ni ninguna tabla de wizard — y trae su propia guarda
      // estática. Está AUTORADA y NO APLICADA.
      // AGENT1-CUT3B4-BATCH-IDENTITY-ATOMICITY reclamó el 126 de forma independiente mientras
      // esta reconciliación seguía en revisión: el vallado optimista de la admisión por
      // identidad de LOTE (Agente 1). Añade `prospect_batches.identity_epoch` y dos funciones
      // sobre `prospect_batches` y `prospect_candidates` — SÍ nombra `prospect_candidates`, pero
      // es su PROPIO esquema (el vallado), no una migración de la capa gratuita que este archivo
      // protege; lo que esta guarda vigila (líneas 230-235) es el código TypeScript de la capa,
      // no el contenido SQL de migraciones ajenas declaradas aquí por autoría. Trae su propia
      // guarda estática y NO edita ninguna migración anterior. NO aplicada en Producción.
      '126_agent1_batch_identity_atomicity.sql',
      // RENUMERADA de 125 a 127 (con una escala en 126) por BR-SOURCE CUT A.1: el primer salto
      // dejó sitio a la reconciliación genérica arriba; el segundo lo forzó AGENT1-CUT3B4 al
      // reclamar el 126 de forma independiente.
      '127_br_receita_monthly_snapshot_identity.sql',
      // AGENT2A-POST-APPROVAL-OFFICIAL-CONTACT-PHONE-REVEAL-1: la proyección de la colección de
      // teléfonos de un candidato ya APROBADO al contacto que su aprobación creó (Agente 2A).
      // Nada que ver con la capa gratuita de descubrimiento que esta guarda protege — no nombra
      // `prospect_candidates`, `provider_seen_entities` ni ninguna tabla de wizard — y trae su
      // propia guarda estática. Está AUTORADA y NO APLICADA.
      '128_project_approved_candidate_phones_onto_contact.sql',
      // AGENT2-FINAL-INTEGRATION-PREPARATION-LOCAL-1: el tramo 129–132 de la cadena de
      // sincronización con HubSpot de Agente 2, canonicalizado desde cuatro archivos que nacieron
      // sin número. Nada que ver con la capa gratuita de descubrimiento que esta guarda protege
      // —ninguna nombra `prospect_candidates`, `provider_seen_entities` ni una tabla de wizard— y
      // cada una trae su propia guarda estática. AUTORADAS y NO APLICADAS.
      '129_agent2_contact_hubspot_stale_completeness.sql',
      '130_agent2_contact_hubspot_stale_source.sql',
      '131_agent2_post_approval_reveal_stale_producer.sql',
      '132_agent2_hubspot_legacy_sync_state_backfill.sql',
      // BR-PRODUCTION-RELEASE: la promoción VALLADA de la identidad fiscal resuelta de una
      // candidata brasileña (BR-SOURCE CUT D). Toca `prospect_candidates` y `prospect_batches`,
      // pero NO es de la capa GRATUITA de descubrimiento que esta guarda protege: no crea ni
      // altera ninguna tabla, no nombra `provider_seen_entities` ni ninguna tabla de wizard, y
      // sólo declara UNA función más sus permisos. La capa gratuita sigue sin necesitar esquema,
      // que es lo único que esta guarda afirma. AUTORADA y NO APLICADA.
      '133_br_candidate_identity_promotion.sql',
      // BR-COMPACT-SNAPSHOT-PRODUCTIZATION: la tabla dedicada y particionada del snapshot
      // nacional de Brasil. CREA una tabla, a diferencia de la 133 — pero no una de la capa
      // GRATUITA de descubrimiento que esta guarda protege: no nombra `provider_seen_entities`
      // ni ninguna tabla de wizard, no altera `prospect_candidates` ni `prospect_batches`, y
      // reutiliza `source_snapshot_runs` sin tocarla. La capa gratuita sigue sin necesitar
      // esquema, que es lo único que esta guarda afirma. AUTORADA y NO APLICADA.
      '134_br_receita_compact_snapshot.sql',
      // 🔴 AGENT1-LUSHA-CUT-L3: la valla DURABLE de una petición de Lusha Prospecting —renumerada
      // de la 134 a la 135 al integrarse en serie después de que BR-COMPACT-SNAPSHOT-
      // PRODUCTIZATION llegara primero a main con ese número—. Es de Agente 1, pero NO de la capa
      // gratuita: se escribe antes de una petición PAGADA y no toca ninguna de las tablas que la
      // capa gratuita lee. AUTORADA y NO APLICADA.
      '135_agent1_lusha_prospecting_request_fence.sql',
      // AGENT1-LUSHA-CUT-L4 anade la 136: el historial DURABLE de INTENTOS de una peticion de
      // Lusha Prospecting y el reclamo atomico de UN reintento seguro (solo tras un 429 o un
      // 5xx, que el contrato HUMANO del proveedor declara a 0 creditos). Es de Agente 1 y de
      // seguridad de gasto. AUTORADA y NO APLICADA.
      '136_agent1_lusha_prospecting_safe_retry_attempts.sql',
      // AGENT1-WIZARD-BUDGET-ADMIN-F1B añade la 137: la superficie ADMINISTRATIVA del
      // presupuesto del Wizard —`wizard_monthly_budget_periods.updated_by`, la bitácora
      // append-only `wizard_budget_period_changes` y dos funciones que escriben valor y
      // bitácora en una transacción—. Es de Agente 1 y de CONFIGURACIÓN de gasto, no de la
      // capa GRATUITA de descubrimiento que esta guarda protege: no nombra
      // `provider_seen_entities`, no toca `prospect_candidates` ni `prospect_batches`, y no
      // redefine ninguna de las tres RPC de reserva. La capa gratuita sigue sin necesitar
      // esquema, que es lo único que esta guarda afirma. AUTORADA y NO APLICADA.
      '137_wizard_budget_period_admin_audit.sql',
      // AGENT1-DISCARDED-PROSPECTS-REVIEW-1 añade la 138: la disposición durable de una empresa
      // descartada, para "Descartadas" de Prospectos (issue #389). No es de la capa GRATUITA de
      // descubrimiento que esta guarda protege: no nombra `provider_seen_entities`, no toca
      // `prospect_batches`, y sólo referencia `prospect_candidates` como FK de su propia tabla
      // nueva (una disposición ya persistida, no una escritura de la capa gratuita). La capa
      // gratuita sigue sin necesitar esquema, que es lo único que esta guarda afirma. AUTORADA y
      // NO APLICADA.
      '138_prospect_discarded_dispositions.sql',
      // 🔴 AGENT1-APOLLO-ROUND-EXECUTION-TIME-BUDGET reclamó después la 139: la cola durable de continuaciones de ronda de Apollo. Ajena a este corte. AUTORADA y NO APLICADA.
      '139_agent1_apollo_round_continuation_jobs.sql',
      // 🔴 AGENT1-GLOBAL-COMPANY-IDENTITY-CLAIMS-1 añade la 140: el reclamo global de identidad
      // de empresa (`agent1_company_identity_claims`) que cierra la carrera de
      // dos-vendedores-misma-empresa a escala de TODA la cuenta. No es de la capa GRATUITA de
      // descubrimiento que esta guarda protege: no nombra `provider_seen_entities`, no altera
      // `prospect_batches`, y sólo referencia `prospect_candidates` como FK de su propia tabla
      // nueva (igual que la 138). La capa gratuita sigue sin necesitar esquema, que es lo único
      // que esta guarda afirma. AUTORADA y NO APLICADA.
      '140_agent1_global_company_identity_claims.sql',
      // 🔴 SOURCES-US-EIN-BY-NAME-1 añade la 141: sólo amplía el CHECK de `tax_identifier_type`
      // en `accounts` y `prospect_candidates` con 'EIN' y 'NIF'. No es de la capa GRATUITA de
      // descubrimiento que esta guarda protege: no crea tabla, función ni índice, no nombra
      // `provider_seen_entities`, no toca `prospect_batches`, y de `prospect_candidates` sólo
      // reemplaza esa restricción. La capa gratuita sigue sin necesitar esquema, que es lo único
      // que esta guarda afirma. AUTORADA y NO APLICADA.
      '141_tax_identifier_type_ein_nif.sql',
      // 🔴 AGENT1-COMPANY-BANK añade la 142: el banco de empresas (tabla aparte
      // `agent1_company_bank` y sus funciones, sólo service_role). No es de teléfono, ni del
      // catálogo, ni de BR, ni de CUT3B4, ni de la capa GRATUITA de descubrimiento que esta
      // guarda protege: no nombra `provider_seen_entities`, no altera `prospect_batches` ni
      // `prospect_candidates`, y sólo los referencia como FK de su propia tabla nueva (igual que
      // la 138 y la 140). La capa gratuita sigue sin necesitar esquema, que es lo único que esta
      // guarda afirma. AUTORADA y NO APLICADA.
      '142_agent1_company_bank.sql',
      // 🔴 AGENT1-RUN-LIVE-PROGRESS-1 añade la 143: el progreso en vivo de una corrida del
      // Agente 1 para el chat (tabla aparte `agent1_run_progress`; escribe service_role y cada
      // usuario autenticado lee sólo su propia fila). No es de teléfono, ni del catálogo, ni de
      // BR, ni de CUT3B4, ni de la capa GRATUITA de descubrimiento que esta guarda protege: no
      // nombra `provider_seen_entities`, no altera `prospect_batches` ni `prospect_candidates`
      // ni los referencia como FK. La capa gratuita sigue sin necesitar esquema, que es lo único
      // que esta guarda afirma. AUTORADA y NO APLICADA.
      '143_agent1_run_progress.sql',
      // 🔴 AGENT1-PARALLEL-RUNS-PHASE2-1 añade la 144: varias ejecuciones activas por usuario en la
      // reserva del piloto (índice no único + paso 9 de `try_reserve_wizard_credits` que lee
      // `max_active_executions_per_user`; ninguna fila de datos). A diferencia de la 137, SÍ
      // redefine una de las tres RPC de reserva (`try_reserve_wizard_credits`, igual que en la 064
      // salvo el paso 9) y cambia un índice de `wizard_budget_reservations`; es de Agente 1 y de la
      // reserva PAGADA del piloto, no de la capa GRATUITA de descubrimiento que esta guarda
      // protege: no nombra `provider_seen_entities`, no toca `prospect_batches` ni
      // `prospect_candidates`, y la capa gratuita sigue sin reservar (§ 15 arriba). La capa
      // gratuita sigue sin necesitar esquema, que es lo único que esta guarda afirma. AUTORADA y NO
      // APLICADA.
      '144_wizard_budget_concurrent_executions.sql',
      // BULK-COMPANY-ASSIGNMENT-1 reclamó la 145: asignar prospectos por revisar a otra persona
      // (columnas nulas `assigned_to`/`assigned_by`/`assigned_at` en `prospect_candidates` +
      // `candidate_assigned` en el CHECK de su auditoría; ninguna fila de datos). No reserva nada y
      // la capa gratuita sigue sin necesitar esquema. AUTORADA y NO APLICADA.
      '145_prospect_candidate_assignment.sql',
      // SOURCES-VE-CLOSE-1 reclamó la 146: los tipos de identificador fiscal aceptan 'RIF' (amplía
      // los CHECK `accounts_tax_identifier_type_check` y
      // `prospect_candidates_tax_identifier_type_check`, misma forma que la 141; ninguna fila de
      // datos). No reserva nada y la capa gratuita sigue sin necesitar esquema. AUTORADA y NO
      // APLICADA.
      '146_tax_identifier_type_rif.sql',
      // AI-USAGE-FASE-2 mueve el techo a la 147: cinco columnas nulas de dimensión en
      // `provider_usage_logs` (agente, paso, país, macro industria, forma de búsqueda), un disparador
      // BEFORE INSERT que sólo rellena lo que llega en NULL y su relleno idempotente. No es tabla ni
      // función de la cadena de teléfono 109–117, ni del catálogo, ni de BR, ni de CUT3B4. AUTORADA y
      // NO APLICADA.
      '147_provider_usage_log_dimensions.sql',
      // AGENT1-CORPORATE-TREE-1 mueve el techo a la 148: una tabla nueva
      // `agent1_company_relationships` (asociaciones entre empresas de la búsqueda en árbol del
      // Agente 1: grupo/matriz, filiales, la misma empresa en otros países), RLS de lectura para
      // usuarios activos y escritura sólo service_role. No es tabla ni función de la cadena de
      // teléfono 109–117, ni del catálogo, ni de BR, ni de CUT3B4. AUTORADA y NO APLICADA.
      '148_agent1_company_relationships.sql',
      // AGENT1-CORPORATE-TREE-2 mueve el techo a la 149: sin tabla nueva; CREATE OR REPLACE de
      // `provider_usage_batch_dimensions` para que `search_mode` prefiera la forma que declara el lote
      // (`prospect_batches.metadata->>'search_mode'`: árbol, proveedores, competidores) y su relleno
      // idempotente de `provider_usage_logs.search_mode`. No es tabla ni función de la cadena de
      // teléfono 109–117, ni del catálogo, ni de BR, ni de CUT3B4. AUTORADA y NO APLICADA.
      '149_provider_usage_search_mode_from_batch_metadata.sql',
      // AGENT1-SUPPLIER-SEARCH-CL-1 mueve el techo a la 150: una tabla nueva
      // `public_procurement_supplier_links` (resumen entidad compradora × proveedor de las compras
      // públicas; hoy las órdenes de compra mensuales de ChileCompra), RLS activada SIN políticas: sólo
      // service_role lee y escribe. No es tabla ni función de la cadena de teléfono 109–117, ni del
      // catálogo, ni de BR, ni de CUT3B4. AUTORADA y NO APLICADA.
      '150_public_procurement_supplier_links.sql',
      // AGENT1-AUDIT-HARDENING-1 mueve el techo a la 152: la 151 endurece `claim_enrichment_jobs`
      // (search_path fijo, recupera trabajos `processing` vencidos de `prospect_enrichment_jobs`,
      // EXECUTE sólo a service_role) y la 152 cruza NIT/dominio/LinkedIn en los reclamos de
      // identidad (`agent1_company_identity_claims`, la 140) y libera los reclamos de un lote al
      // archivarlo. Como la 133, la 152 toca `prospect_candidates` (marca la perdedora de un choque) y
      // `prospect_batches` (un disparador sobre `archived_at`), pero NO es de la capa GRATUITA de
      // descubrimiento que esta guarda protege: ninguna nombra `provider_seen_entities` ni ninguna
      // tabla de wizard, y ninguna crea tabla. La capa gratuita sigue sin necesitar esquema, que es
      // lo único que esta guarda afirma. AUTORADAS y NO APLICADAS.
      '151_claim_enrichment_jobs_hardening.sql',
      '152_agent1_identity_claims_crosscheck.sql',
      // AGENT3-FIRST-CALL-1 mueve el techo a la 153: la ficha de investigación y el paquete de
      // primera llamada del Agente 3 (`account_research_briefs`, `first_call_packs`). Tablas nuevas,
      // sin teléfono, catálogo, BR, CUT3B4 ni reclamos de identidad. AUTORADA y NO APLICADA.
      '153_agent3_first_call_prep.sql',
      // AGENT1-SUPPLIER-REFERENCE-SUGGEST-1 mueve el techo a la 154: la función de sólo lectura
      // `suggest_public_procurement_buyers` (entidades públicas sugeridas en «Proveedores»). Sin
      // tablas, sin teléfono, catálogo, BR, CUT3B4 ni reclamos de identidad. AUTORADA y NO APLICADA.
      '154_public_procurement_read_functions.sql',
      // APOLLO-SAVED-CONTACT-PHONES-1 mueve el techo a la 155 (la 154 es de compras públicas, PR #774):
      // dos funciones NUEVAS que importan a la cadena de teléfono los números que Apollo ya tiene
      // guardados (sin tabla, columna ni vocabulario nuevos). AUTORADA y NO APLICADA.
      '155_import_apollo_saved_contact_phones.sql',
      // AGENT1-COMPETITOR-WATCH-1 mueve el techo a la 156 (tabla de referencias seguidas de Competidores; sin teléfonos, contactos, presupuesto ni HubSpot):
      // una tabla nueva `agent1_competitor_watches` (sólo service_role). No nombra
      // `provider_seen_entities` ni ninguna tabla de wizard. AUTORADA y NO APLICADA.
      '156_agent1_competitor_watches.sql',
      // AGENT1-CORPORATE-TREE-PHASE-C mueve el techo a la 157 (columnas de nivel en agent1_company_relationships; sin teléfonos, contactos, presupuesto ni HubSpot):
      // tres columnas nuevas (`parent_name`, `parent_relationship_id`, `depth`) y un índice. No nombra
      // `provider_seen_entities` ni ninguna tabla de wizard. AUTORADA y NO APLICADA.
      '157_agent1_company_relationships_levels.sql',
      // ROLE-GROWTH-1 mueve el techo a la 158 (fila `growth` en el catálogo de roles; sin tablas, teléfonos, contactos, presupuesto ni HubSpot). AUTORADA y NO APLICADA.
      '158_growth_role.sql',
      // GROWTH-BULK-SEARCH-1 mueve el techo a la 159 (búsquedas masivas de Growth: dos tablas nuevas de sólo service_role y su RPC de reclamo; sin teléfonos, contactos, presupuesto ni HubSpot). AUTORADA y NO APLICADA.
      '159_growth_bulk_prospect_searches.sql',
      // Dueña 28-10 mueve el techo a la 160 (reserva del asistente sin topes del piloto: los límites salen de Configuración; sin teléfonos, contactos ni HubSpot). AUTORADA y NO APLICADA.
      '160_wizard_reservation_without_pilot_limits.sql',
      // Dueña 28-10 mueve el techo a la 161 (descripción del rol Growth; sólo un UPDATE de texto en roles; sin teléfonos, contactos, presupuesto ni HubSpot). AUTORADA y NO APLICADA.
      '161_growth_role_description.sql',
      // Dueña 09-11 mueve el techo a la 162 (mide el espacio de la base: sólo lee el catálogo de Postgres; sin datos, teléfonos, contactos, presupuesto ni HubSpot). AUTORADA y NO APLICADA.
      '162_storage_usage_report.sql',
      // Dueña 10-11 mueve el techo a la 163 (aprobadores, solicitudes y recargas de las reglas de presupuesto: tablas nuevas y una columna en budget_rules; sin teléfonos, contactos ni HubSpot). AUTORIZADA y NO APLICADA.
      '163_budget_approvals_top_ups_rollover.sql',
      // Dueña 11-11 mueve el techo a la 164 (el teléfono de HubSpot/manual no se reemplaza por el de Apollo/Lusha: dos triggers BEFORE UPDATE OF phone, sin esquema ni datos). AUTORIZADA y NO APLICADA.
      '164_keep_crm_phone_over_provider_phone.sql',
      // Dueña 11-11 mueve el techo a la 165 (avisos de Slack por rol/persona, historial de boletines y enlace del aviso de pendientes; tablas nuevas, sin tocar datos). AUTORIZADA y NO APLICADA.
      '165_slack_notification_settings_and_bulletins.sql',
      // Dueña 13-11 mueve el techo a la 166 (RLS por alcance comercial en empresas, contactos y búsquedas; sin tablas, teléfonos, presupuesto ni HubSpot). AUTORIZADA y NO APLICADA.
      '166_commercial_scope_rls.sql',
      // Revisión 16-11: candado por búsqueda del rescate con IA (sin tablas ni teléfonos). NO APLICADA.
      '167_claude_rescue_batch_lease.sql',
      // Comentarios y alertas (168): tabla nueva sólo de servidor; sin teléfonos, presupuesto ni HubSpot. NO APLICADA.
      '168_record_comments.sql',
      // Contacto legacy → colección oficial (169): UNA función nueva que mete el escalar del contacto a contact_phones con procedencia legacy_incumbent (unknown, manual); no edita la cadena 109–131, sin tabla, columna ni vocabulario nuevos; sin presupuesto ni HubSpot. NO APLICADA.
      '169_bootstrap_legacy_contact_phone_incumbent.sql',
      // Cotizador de Ventas (170): dos tablas nuevas (sales_quotes y sales_quote_approvers), sólo service_role; no toca teléfonos, contactos, candidatos, presupuesto ni HubSpot. NO APLICADA.
      '170_sales_quotes.sql',
      // Dominios secundarios de la empresa (171): una columna nueva en accounts (additional_domains) con su índice; no toca teléfonos, contactos, candidatos, presupuesto ni HubSpot. NO APLICADA.
      '171_accounts_additional_domains.sql',
      // «Posibles contactos con otros dominios» (172): amplía los estados de contact_enrichment_candidates con `other_domain_pending` y un índice parcial; no toca teléfonos, contactos, presupuesto ni HubSpot. NO APLICADA.
      '172_contact_candidates_other_domain_pending.sql',
      // Dólares del teléfono en el candidato (173): trigger que deriva phone_reveal_cost_usd de los créditos y la tarifa activa; sin esquema ni backfill. NO APLICADA.
      '173_candidate_phone_reveal_cost_usd.sql',
      // Búsqueda extendida (174): tablas apollo_extended_search_settings y apollo_extended_searches (sólo servicio); no toca teléfonos de candidatos ni contactos. NO APLICADA.
      '174_apollo_extended_search.sql',
      '175_account_sales_status_and_views.sql',
      '176_commercial_scope_reports_cascade.sql',
    ],
    'ninguna migración nueva salvo la memoria provider-seen, la identidad cross-provider, la promoción vallada de BR CUT D, el almacenamiento compacto de BR, la valla de petición de Lusha, la auditoría administrativa del presupuesto del Wizard, la disposición durable de descartes de Prospectos, el reclamo global de identidad de empresa, la ampliación de tipos fiscales con EIN y NIF, el banco de empresas, el progreso en vivo de la corrida, varias ejecuciones activas por usuario en la reserva del piloto, la asignación de prospectos a otra persona, la ampliación de tipos fiscales con RIF, las dimensiones de las consultas a proveedores, las asociaciones entre empresas de la búsqueda en árbol, la forma de búsqueda del uso de IA desde la metadata del lote, quién le vende a cada entidad pública, el endurecimiento de claim_enrichment_jobs y el cruce NIT/dominio/LinkedIn de los reclamos de identidad',
  );

  // 🔴 Ratchet invertido en AGENT1-PROVIDER-SEEN-MEMORY-3: la 123 YA está aplicada
  // en Producción (`20260820153919`). Lo que esta prueba defiende no cambia —que el
  // archivo diga la verdad sobre Producción— pero la verdad sí.
  const sql = read('supabase/migrations/123_provider_seen_entities.sql');
  assert.ok(!sql.includes('APPLIED IN PRODUCTION: NO'));
  assert.ok(sql.includes('✅ APPLIED IN PRODUCTION'));
  assert.ok(sql.includes('20260820153919'));

  // 🔴 La promesa REAL de esta capa: ninguno de sus módulos crea, altera o borra una
  // tabla, ni depende de una que este trabajo haya tenido que inventar.
  for (const rel of [...listSources(PREPAID_DIR), ...listSources(PURE_DIR)]) {
    const code = stripTsComments(read(rel));
    for (const needle of ['CREATE TABLE', 'ALTER TABLE', 'DROP TABLE', 'provider_seen_entities']) {
      assert.ok(!code.includes(needle), `${rel} no debe necesitar esquema propio (${needle})`);
    }
  }
});
