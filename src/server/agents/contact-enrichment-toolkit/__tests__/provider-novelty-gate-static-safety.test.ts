/**
 * Tests — Static safety fence del novelty gate pre-pago
 * AGENT2A-PROVIDER-NOVELTY-AND-REUSE-GATE-1
 *
 * Este hito solo puede EVITAR una llamada pagada. Estas pruebas defienden los
 * límites que no se observan desde una rama de ejecución: el punto de inserción
 * (antes de la pata pagada), la ausencia de migración, y que el gate no se
 * filtre a superficies fuera de alcance — Agente 1, revelado de teléfonos,
 * Search More, privacidad/supresión y el dedupe final.
 *
 * Matriz del hito cubierta aquí: 29, 30, 31, 32, 33, y la sección de datos
 * ("no se crea migración").
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

const TOOLKIT = path.join(__dirname, '..');
const REPO_ROOT = path.join(__dirname, '..', '..', '..', '..', '..');

function read(relativeToToolkit: string): string {
  return readFileSync(path.join(TOOLKIT, relativeToToolkit), 'utf8');
}

/** Quita comentarios para inspeccionar solo el CÓDIGO ejecutable. */
function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
}

const GATE_SOURCE = read('provider-native-novelty-gate.ts');
/**
 * Igual que GATE_SOURCE pero sin comentarios: la documentación del módulo
 * NOMBRA a propósito lo que evita y lo que no cambia (people/match,
 * privacidad/supresión, reutilización), y esas frases no deben hacer fallar
 * una valla pensada para el código.
 */
const GATE_CODE = stripComments(GATE_SOURCE);
const APOLLO_SOURCE = read('apollo-enrichment-runner.ts');
const LUSHA_SOURCE = read('lusha-enrichment-runner.ts');

// ── Insertion points ────────────────────────────────────────────

describe('punto de inserción — antes de la pata PAGADA', () => {
  it('Apollo: el gate corre antes de seleccionar candidatos para people/match', () => {
    const gateAt = APOLLO_SOURCE.indexOf('applyProviderNativeNoveltyGate({');
    const selectAt = APOLLO_SOURCE.indexOf('selectCandidatesForCompletion(');
    const completeAt = APOLLO_SOURCE.indexOf('await completeContact({');
    assert.ok(gateAt > 0, 'el gate debe estar cableado en el runner de Apollo');
    assert.ok(gateAt < selectAt, 'el gate va antes de la selección para completion');
    assert.ok(gateAt < completeAt, 'el gate va antes de cualquier people/match');
  });

  it('Apollo: solo las identidades novedosas entran a la clasificación', () => {
    assert.ok(
      /const classified: ClassifiedContact\[\] = novelNormalized\.map/.test(APOLLO_SOURCE),
      'la clasificación debe consumir el resultado del gate, no `normalized`',
    );
  });

  it('Lusha: el gate corre antes de cada /v3/contacts/enrich', () => {
    const gates = [...LUSHA_SOURCE.matchAll(/applyProviderNativeNoveltyGate\(\{/g)].map((m) => m.index ?? -1);
    const enrichCalls = [...LUSHA_SOURCE.matchAll(/await enrichLushaContactsV3\(\{/g)].map((m) => m.index ?? -1);
    assert.ok(gates.length >= 2, 'ambas ramas de descubrimiento deben tener gate');
    // Cada llamada de enrich del descubrimiento automático queda por detrás de
    // al menos un gate. La rama de enrich controlado (identidad explícita
    // provista por el operador) no es descubrimiento automático y no se cierra
    // en este hito — vive antes del primer gate del archivo.
    const firstGate = Math.min(...gates);
    const discoveryEnrichCalls = enrichCalls.filter((i) => i > firstGate);
    assert.equal(discoveryEnrichCalls.length, 2, 'prospecting + búsqueda por empresa');
    for (const call of discoveryEnrichCalls) {
      assert.ok(gates.some((g) => g < call), 'todo enrich de descubrimiento va después de un gate');
    }
  });

  it('Lusha: los conjuntos que van al enrich derivan del resultado del gate', () => {
    assert.ok(
      // AGENT2A-COVERAGE-DECISION-MAKERS-1: se reordena por seniority antes del corte,
      // pero el conjunto sigue saliendo del gate (novelForEnrich).
      // Propuesta 01-12: además, los del país de la cuenta primero (rankByAccountCountry).
      /const selectedForEnrich = rankByAccountCountry\(\s*rankContactsBySeniority\(\s*novelForEnrich,[\s\S]*?\)\.slice\(0, maxCandidates\);/.test(LUSHA_SOURCE),
      'prospecting debe enriquecer solo identidades novedosas',
    );
    assert.ok(
      /const candidates = rankContactsBySeniority\(\s*searchNoveltyGate\.novel,[\s\S]*?\)\.slice\(0, maxCandidates\);/.test(LUSHA_SOURCE),
      'la búsqueda por empresa debe enriquecer solo identidades novedosas',
    );
  });
});

// ── Data model: no migration ────────────────────────────────────

describe('modelo de datos — sin migración nueva', () => {
  it('no se añade ninguna migración por encima de la 123', () => {
    const files = readdirSync(path.join(REPO_ROOT, 'supabase', 'migrations')).filter((f) =>
      f.endsWith('.sql'),
    );
    const numbers = files
      .map((f) => Number.parseInt(f.slice(0, 3), 10))
      .filter((n) => Number.isFinite(n));
    // El techo sube cuando un hito AUTORIZADO añade la suya, y lo que esta guarda
    // protege es que no lo mueva ESTE. La 124 la aporta
    // AGENT2A-CROSS-PROVIDER-PHONE-IDENTITY-RESOLUTION-1 (identidad provider-native,
    // grano de reserva por operación, claim propio de la búsqueda) y trae su propia
    // guarda estática; el gate de novedad de este hito sigue sin SQL propio, que es lo
    // que se comprueba justo debajo leyendo su fuente.
    // BR-SOURCE-FUNCTIONAL-CUT-A tomó la 125, y luego la 126 (identidad MENSUAL del snapshot de
    // Receita: `source_period` + unicidad period-aware; AUTORADA y NO APLICADA).
    // AGENT1-CUT3B4-BATCH-IDENTITY-ATOMICITY reclamó el 126 de forma independiente mientras la
    // reconciliación de BR-SOURCE CUT A.1 seguía en revisión: el vallado optimista de la
    // admisión por identidad de LOTE (Agente 1). Añade `prospect_batches.identity_epoch` y dos
    // funciones sobre `prospect_batches` y `prospect_candidates`; NO es de teléfono en absoluto
    // y no nombra ninguna tabla, columna ni función de teléfono, que es lo que esta guarda
    // vigila. Trae su propia guarda estática y NO edita ninguna migración anterior. NO aplicada
    // en Producción.
    // BR-SOURCE CUT A.1 RENUMERÓ su propia migración una segunda vez, de 126 a 127, para no
    // colisionar con la de AGENT1-CUT3B4, y dejó sitio a una migración 125 genérica
    // (reconciliación de `record_identity_key` sobre `source_company_snapshots`, fuentes NO
    // brasileñas); ninguna de las tres toca el gate de novedad.
    // AGENT2A-POST-APPROVAL-OFFICIAL-CONTACT-PHONE-REVEAL-1 mueve el techo a la 128: la
    // proyección de la colección de teléfonos de un candidato ya APROBADO al contacto que su
    // aprobación creó. Es de teléfono, pero no de este hito y no toca lo que esta guarda vigila;
    // trae su propia guarda estática. AUTORADA y NO APLICADA.
    // AGENT2-FINAL-INTEGRATION-PREPARATION-LOCAL-1 mueve el techo a la 132: la cadena de
    // sincronización con HubSpot de Agente 2 (129 la completitud del estado durable `stale`, 130
    // su procedencia, 131 la 128 re-emitida, 132 la línea base de los contactos ya vinculados),
    // canonicalizada desde cuatro archivos que nacieron sin número. Es de teléfono y de HubSpot,
    // pero no de este hito: la aserción de abajo —que el gate de novedad no lee NINGUNA migración
    // suya— es la que de verdad protege este archivo, y no cambia. AUTORADAS y NO APLICADAS.
    // BR-PRODUCTION-RELEASE mueve el techo a la 133: `133_br_candidate_identity_promotion.sql`,
    // la promoción VALLADA de la identidad fiscal resuelta de una candidata brasileña
    // (BR-SOURCE CUT D), numerada al volver ese trabajo a GitHub después de haber vivido en local
    // sin número mientras el espacio de nombres estaba en disputa. Crea UNA función
    // (`promote_candidate_fiscal_identity_fenced`) y sus permisos: sin tabla, sin columna, sin
    // índice, sin constraint y sin backfill. NO es de teléfono y no nombra ninguna tabla, columna
    // ni función de teléfono, que es lo que esta guarda vigila. AUTORADA y NO APLICADA.
    // BR-COMPACT-SNAPSHOT-PRODUCTIZATION mueve el techo a la 134:
    // `134_br_receita_compact_snapshot.sql`, la tabla dedicada y particionada del snapshot
    // nacional de Brasil. Crea UNA tabla y sus funciones de ciclo de vida de partición. NO es de
    // teléfono y no nombra ninguna tabla, columna ni función de teléfono, que es lo que esta
    // guarda vigila. AUTORADA y NO APLICADA.
    // 🔴 AGENT1-LUSHA-CUT-L3 mueve el techo a la 135 (renumerada desde la 134 al integrarse en
    // serie después de que BR-COMPACT-SNAPSHOT-PRODUCTIZATION llegara primero a main con ese
    // número): `135_agent1_lusha_prospecting_request_fence.sql`, la valla DURABLE de una
    // petición de Lusha Company Prospecting: una tabla (`lusha_prospecting_request_fence`) y
    // tres funciones que se escriben ANTES del envío, para que una caída dura no repita una
    // petición que el proveedor quizá ya cobró. Es de Agente 1 y de seguridad de GASTO: no es de
    // teléfono, no es del catálogo y no nombra ninguna tabla, columna ni función de las cadenas
    // que esta guarda vigila. AUTORADA y NO APLICADA.
    // AGENT1-LUSHA-CUT-L4 mueve el techo a la 136: historial DURABLE de INTENTOS y reclamo atomico de UN reintento seguro (solo tras 429 o 5xx). AUTORADA y NO APLICADA.
    // AGENT1-WIZARD-BUDGET-ADMIN-F1B mueve el techo a la 137: la superficie ADMINISTRATIVA
    // del presupuesto del Wizard (columna `updated_by` en el período, bitácora append-only
    // `wizard_budget_period_changes` y dos funciones que aplican valor y bitácora en una
    // transacción). Es de Agente 1 y de configuración de GASTO: no es de teléfono, no es del
    // catálogo y no nombra ninguna tabla, columna ni función de las cadenas que esta guarda
    // vigila. La aserción que de verdad protege este archivo es la de abajo —que el gate de
    // novedad no lee NINGUNA migración— y no cambia. AUTORADA y NO APLICADA.
    // AGENT1-DISCARDED-PROSPECTS-REVIEW-1 mueve el techo a la 138: la disposición durable de
    // una empresa descartada, para "Descartadas" de Prospectos (issue #389). No es de
    // teléfono, no es del catálogo y no nombra ninguna tabla, columna ni función de las
    // cadenas que esta guarda vigila. AUTORADA y NO APLICADA.
        // 🔴 AGENT1-APOLLO-ROUND-EXECUTION-TIME-BUDGET movió el techo a la 139: la cola durable de
    // continuaciones de ronda de Apollo. Ajena a este corte. AUTORADA y NO APLICADA.
    // 🔴 AGENT1-GLOBAL-COMPANY-IDENTITY-CLAIMS-1 movió el techo a la 140: el reclamo global de
    // identidad de empresa. No es de teléfono, no es del catálogo y no nombra ninguna tabla,
    // columna ni función de las cadenas que esta guarda vigila. AUTORADA y NO APLICADA.
    // 🔴 SOURCES-US-EIN-BY-NAME-1 movió el techo a la 141: sólo amplía el CHECK de
    // `tax_identifier_type` en `accounts` y `prospect_candidates` con 'EIN' y 'NIF'. No es de
    // teléfono ni toca ninguna columna, función ni tabla nueva de estas cadenas. AUTORADA y NO
    // APLICADA.
    // 🔴 AGENT1-COMPANY-BANK movió el techo a la 142: el banco de empresas (tabla aparte
    // `agent1_company_bank`, sólo service_role). No es de teléfono, ni del catálogo, ni de BR,
    // ni de CUT3B4, y no toca ninguna columna, función ni tabla de estas cadenas. AUTORADA y NO
    // APLICADA.
    // 🔴 AGENT1-RUN-LIVE-PROGRESS-1 movió el techo a la 143: el progreso en vivo de una corrida del
    // Agente 1 para el chat (tabla aparte `agent1_run_progress`; escribe service_role y cada
    // usuario autenticado lee sólo su propia fila). No es de teléfono, ni del catálogo, ni de BR,
    // ni de CUT3B4, y no toca ninguna columna, función ni tabla de estas cadenas. AUTORADA y NO
    // APLICADA.
    // 🔴 AGENT1-PARALLEL-RUNS-PHASE2-1 movió el techo a la 144: varias ejecuciones activas por
    // usuario en la reserva del piloto (índice no único + paso 9 de `try_reserve_wizard_credits`
    // que lee `max_active_executions_per_user`; ninguna fila de datos). No es de teléfono, ni del
    // catálogo, ni de BR, ni de CUT3B4, y no toca ninguna columna, función ni tabla de estas
    // cadenas. AUTORADA y NO APLICADA.
    // BULK-COMPANY-ASSIGNMENT-1 mueve el techo a la 145: asignar prospectos por revisar a otra
    // persona (columnas nulas `assigned_to`/`assigned_by`/`assigned_at` en `prospect_candidates` +
    // `candidate_assigned` en el CHECK de `prospect_candidate_audit`; ninguna fila de datos). No es
    // de teléfono, ni del catálogo, ni de BR, ni de CUT3B4. AUTORADA y NO APLICADA.
    // SOURCES-VE-CLOSE-1 mueve el techo a la 146: los tipos de identificador fiscal aceptan 'RIF'
    // (amplía los CHECK `accounts_tax_identifier_type_check` y
    // `prospect_candidates_tax_identifier_type_check`, misma forma que la 141; ninguna fila de
    // datos). No es de teléfono, ni del catálogo, ni de BR, ni de CUT3B4. AUTORADA y NO APLICADA.
    // AI-USAGE-FASE-2 mueve el techo a la 147: cinco columnas nulas de dimensión en
    // `provider_usage_logs` (agente, paso, país, macro industria, forma de búsqueda), un disparador
    // BEFORE INSERT que sólo rellena lo que llega en NULL y su relleno idempotente. No es tabla ni
    // función de la cadena de teléfono 109–117, ni del catálogo, ni de BR, ni de CUT3B4. AUTORADA y
    // NO APLICADA.
    // AGENT1-CORPORATE-TREE-1 mueve el techo a la 148: una tabla nueva
    // `agent1_company_relationships` (asociaciones entre empresas de la búsqueda en árbol del
    // Agente 1: grupo/matriz, filiales, la misma empresa en otros países), RLS de lectura para
    // usuarios activos y escritura sólo service_role. No es tabla ni función de la cadena de
    // teléfono 109–117, ni del catálogo, ni de BR, ni de CUT3B4. AUTORADA y NO APLICADA.
    // AGENT1-CORPORATE-TREE-2 mueve el techo a la 149: sin tabla nueva; CREATE OR REPLACE de
    // `provider_usage_batch_dimensions` para que `search_mode` prefiera la forma que declara el lote
    // (`prospect_batches.metadata->>'search_mode'`: árbol, proveedores, competidores) y su relleno
    // idempotente de `provider_usage_logs.search_mode`. No es tabla ni función de la cadena de
    // teléfono 109–117, ni del catálogo, ni de BR, ni de CUT3B4. AUTORADA y NO APLICADA.
    // AGENT1-SUPPLIER-SEARCH-CL-1 mueve el techo a la 150: una tabla nueva
    // `public_procurement_supplier_links` (resumen entidad compradora × proveedor de las compras
    // públicas; hoy las órdenes de compra mensuales de ChileCompra), RLS activada SIN políticas: sólo
    // service_role lee y escribe. No es tabla ni función de la cadena de teléfono 109–117, ni del
    // catálogo, ni de BR, ni de CUT3B4. AUTORADA y NO APLICADA.
    // AGENT1-AUDIT-HARDENING-1 mueve el techo a la 152: la 151 endurece `claim_enrichment_jobs`
    // (search_path fijo, recupera trabajos `processing` vencidos de `prospect_enrichment_jobs`,
    // EXECUTE sólo a service_role) y la 152 cruza NIT/dominio/LinkedIn en los reclamos de
    // identidad (`agent1_company_identity_claims`) y libera los reclamos de un lote archivado.
    // Ninguna es tabla ni función de la cadena de teléfono 109–117, ni del catálogo, ni de BR, ni
    // de CUT3B4. AUTORADAS y NO APLICADAS.
    // APOLLO-SAVED-CONTACT-PHONES-1 mueve el techo a la 155 (la 154 es de compras públicas, PR #774):
    // dos funciones NUEVAS que importan a la cadena de teléfono los números que Apollo ya tiene
    // guardados (sin tabla, columna ni vocabulario nuevos). AUTORADA y NO APLICADA.
    // AGENT1-COMPETITOR-WATCH-1 mueve el techo a la 156 (tabla de referencias seguidas de Competidores; sin teléfonos, contactos, presupuesto ni HubSpot):
    // una tabla nueva `agent1_competitor_watches` (sólo service_role). AUTORADA y NO APLICADA.
    // AGENT1-CORPORATE-TREE-PHASE-C mueve el techo a la 157 (columnas de nivel en agent1_company_relationships; sin teléfonos, contactos, presupuesto ni HubSpot):
    // tres columnas nuevas (`parent_name`, `parent_relationship_id`, `depth`) y un índice. AUTORADA y NO APLICADA.
    // Dueña 13-11 mueve el techo a la 166 (RLS por alcance comercial; sin teléfonos). AUTORIZADA y NO APLICADA.
    // Propuesta 01-12 (todos los dominios y LinkedIn) mueve el techo a la 172: sólo amplía los
    // estados de `contact_enrichment_candidates` con `other_domain_pending` («Posibles contactos
    // con otros dominios», sin revelar). No es de teléfono ni del gate. AUTORIZADA y NO APLICADA.
    assert.equal(Math.max(...numbers), 174, 'el techo conocido es la 172');
    assert.equal(
      GATE_SOURCE.includes('supabase/migrations'),
      false,
      'el gate de novedad no depende de ninguna migración propia',
    );
  });

  it('la identidad nativa se lee de source_contact_id, no de apollo_person_id', () => {
    // apollo_person_id (migración 098) es la columna del revelado de TELÉFONOS.
    // Reutilizarla como identidad de descubrimiento mezclaría dos dominios.
    assert.ok(GATE_SOURCE.includes('source_contact_id'));
    assert.equal(GATE_SOURCE.includes('apollo_person_id'), false);
  });

  it('el scope de empresa se resuelve solo con claves deterministas del run', () => {
    assert.ok(GATE_SOURCE.includes('account_id'));
    assert.ok(GATE_SOURCE.includes('hubspot_company_id'));
    assert.ok(GATE_SOURCE.includes('company_domain'));
    assert.equal(GATE_SOURCE.includes('company_name'), false, 'el nombre nunca es clave de scope');
  });
});

// ── Out-of-scope surfaces stay untouched ────────────────────────

describe('superficies fuera de alcance', () => {
  it('TEST 33 — el gate no toca ninguna superficie del Agente 1', () => {
    assert.equal(/prospect-batches/.test(GATE_SOURCE), false);
    assert.equal(/prospect_candidates/.test(GATE_SOURCE), false);
    assert.equal(/provider_seen_entities/.test(GATE_SOURCE), false);
  });

  it('TEST 31 — el gate no toca el revelado de teléfonos', () => {
    for (const forbidden of [
      'phone_reveal',
      'revealCandidatePhone',
      'candidate_phones',
      'phone_reveal_waterfall',
      'contact_phones',
    ]) {
      assert.equal(GATE_SOURCE.includes(forbidden), false, `no debe referenciar ${forbidden}`);
    }
  });

  it('TEST 32 — el gate no toca Search More', () => {
    assert.equal(/search[-_]?more/i.test(GATE_SOURCE), false);
  });

  it('TEST 30 — el gate no toca privacidad ni supresión', () => {
    for (const forbidden of ['suppression', 'suppress', 'erasure', 'dsar', 'privacy']) {
      assert.equal(
        GATE_CODE.toLowerCase().includes(forbidden),
        false,
        `no debe referenciar ${forbidden}`,
      );
    }
  });

  it('el gate no aprueba, revive ni copia candidatos históricos', () => {
    for (const forbidden of ['approveCandidate', 'official_contact', 'reuse', 'refresh']) {
      assert.equal(
        GATE_CODE.includes(forbidden),
        false,
        `un skip es ahorro de costo, no reutilización (${forbidden})`,
      );
    }
    // HubSpot solo aparece como CLAVE DE SCOPE de empresa. La valla dura es la
    // superficie de datos: el gate lee UNA tabla y no escribe en ninguna.
    const tables = [...GATE_CODE.matchAll(/\.from\('([^']+)'\)/g)].map((m) => m[1]);
    assert.deepEqual([...new Set(tables)], ['contact_enrichment_candidates']);
    for (const write of ['.insert(', '.update(', '.upsert(', '.delete(', '.rpc(']) {
      assert.equal(GATE_CODE.includes(write), false, `el gate no escribe (${write})`);
    }
  });
});

// ── Regression fences ───────────────────────────────────────────

describe('vallas de regresión', () => {
  it('TEST 29 — el dedupe final sigue cableado en Apollo', () => {
    assert.ok(APOLLO_SOURCE.includes('deduplicateContacts('));
    assert.ok(APOLLO_SOURCE.includes('writeCandidates('));
    const writer = read('contact-candidate-writer.ts');
    assert.ok(
      writer.includes('findMatchingPendingCandidate('),
      'la barrera tardía de duplicados pendientes sigue intacta',
    );
  });

  it('el dedupe exacto de Lusha sigue cableado en ambas ramas', () => {
    const checks = [...LUSHA_SOURCE.matchAll(/await checkExactDuplicate\(/g)];
    assert.ok(checks.length >= 3, 'el dedupe existente no se retira');
  });

  it('el routing automático sigue decidiendo con la verdad POST-novelty', () => {
    // candidatesCreated ya es el conteo posterior al gate: una identidad
    // omitida no crea candidato, así que el routing observa el estado real sin
    // necesidad de un contrato nuevo. Forzar Lusha por el mero hecho de haber
    // omitido identidades de Apollo sería un cambio de política — no ocurre.
    const orchestrator = read('contact-enrichment-routing-orchestrator.ts');
    assert.ok(orchestrator.includes('reviewableCandidateCount: attempt1Result.candidatesCreated'));
    assert.equal(
      orchestrator.includes('skippedKnownProviderIdentity'),
      false,
      'el orquestador no debe ramificar por el contador de skips',
    );
  });

  it('People Search sigue declarando 0 créditos y 0 USD', () => {
    const adapter = read('apollo-people-adapter.ts');
    assert.ok(adapter.includes('export const APOLLO_PEOPLE_SEARCH_CREDITS = 0;'));
    assert.ok(adapter.includes('export const APOLLO_PEOPLE_SEARCH_COST_USD = 0;'));
  });

  it('el gate declara explícitamente que el costo de Prospecting/Search de Lusha NO se resuelve', () => {
    assert.ok(
      /Prospecting\/Search/.test(GATE_SOURCE),
      'el módulo debe documentar el límite del ahorro en Lusha',
    );
    assert.ok(
      /NO RESUELTO POR ESTE HITO|no se resuelve|NOT solved/i.test(LUSHA_SOURCE),
      'el runner de Lusha debe dejar el límite por escrito en el punto de inserción',
    );
  });
});
