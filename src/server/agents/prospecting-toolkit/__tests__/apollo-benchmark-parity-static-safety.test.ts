/**
 * AGENT1-APOLLO-BENCHMARK-PARITY-CUT-1 — garantías ESTÁTICAS.
 *
 * Lo que este archivo defiende es el ORDEN y el ALCANCE: dónde nace la memoria
 * respecto de los filtros locales, de qué cifra sale la contabilidad, y todo lo
 * que este corte tenía prohibido tocar.
 *
 * 🔴 Todo se busca con los COMENTARIOS FUERA. Una guarda que lea el cuerpo crudo
 * convierte «citar un nombre en la prosa» en «usarlo», y ese falso positivo ya
 * ocurrió en este repo (AGENT2A-SEARCH-MORE-PHONES-1G). Cada guarda de orden se
 * prueba además EN NEGATIVO sobre una copia mutada del mismo texto, para que no
 * pueda quedarse verde por no encontrar ninguno de sus dos anclajes.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(__dirname, '../../../../..');

function read(rel: string): string {
  return readFileSync(path.join(ROOT, rel), 'utf8');
}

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

const PAGINATED = 'src/server/agents/prospecting-toolkit/apollo-organizations-paginated-search.ts';
const PROVIDER =
  'src/server/agents/prospecting-toolkit/web-search-providers/apollo-organizations-search-provider.ts';
const USAGE_LOGGING =
  'src/server/agents/prospecting-toolkit/apollo-organizations-usage-logging.ts';
const EXCLUSION_PLANNER =
  'src/modules/prospect-batches/provider-seen/provider-exclusion-planner.ts';
const LUSHA_EXECUTOR = 'src/server/prospect-batches/lusha-pending-review.ts';

// ─── P0-2 · el orden, sobre el ejecutor real ──────────────────────────────────

/** Los tres anclajes del orden, en el texto ya despojado de comentarios. */
function orderingAnchors(code: string) {
  return {
    okGuard: code.indexOf('if (response.ok && !response.malformedBody)'),
    record: code.indexOf('recordApolloProviderSeenPage('),
    truncation: code.indexOf('if (collected.length >= budget.maxCandidates) break;'),
    crossPageDedupe: code.indexOf('if (seenOrganizationIds.has(id)) continue;'),
  };
}

describe('P0-2 · RESPUESTA VÁLIDA → recordar → filtrar', () => {
  it('los tres anclajes existen y están en ese orden', () => {
    const anchors = orderingAnchors(stripTsComments(read(PAGINATED)));

    assert.ok(anchors.okGuard > 0, 'la guarda de respuesta válida existe');
    assert.ok(anchors.record > 0, 'la memoria se registra en la búsqueda paginada');
    assert.ok(anchors.crossPageDedupe > 0, 'el dedupe entre páginas existe');
    assert.ok(anchors.truncation > 0, 'el tope de candidatos existe');

    assert.ok(anchors.okGuard < anchors.record, 'recordar ocurre DESPUÉS de comprobar `ok`');
    assert.ok(
      anchors.record < anchors.crossPageDedupe,
      'recordar ocurre ANTES del dedupe entre páginas',
    );
    assert.ok(
      anchors.record < anchors.truncation,
      'recordar ocurre ANTES del tope `maxCandidates`',
    );
  });

  /**
   * 🔴 EN NEGATIVO — mutación 1 del hito: mover el registro DESPUÉS del tope.
   * Si esta prueba no se pusiera roja, la de arriba estaría comprobando nada.
   */
  it('mutación: registrar después del tope de candidatos rompe la guarda', () => {
    const code = stripTsComments(read(PAGINATED));
    const call = 'await recordApolloProviderSeenPage(';
    const start = code.indexOf(call);
    assert.ok(start > 0);
    const end = code.indexOf('});', start) + 3;
    const block = code.slice(start, end);

    const mutated = code.slice(0, start) + code.slice(end) + `\n${block}\n`;
    const anchors = orderingAnchors(mutated);
    assert.ok(
      !(anchors.record < anchors.truncation),
      'con el registro movido al final, la guarda del tope TIENE que fallar',
    );
    // 🔴 Mutación 2 del hito: la misma copia mutada deja el registro DESPUÉS del
    // dedupe entre páginas, y esa guarda también tiene que ponerse roja.
    assert.ok(
      !(anchors.record < anchors.crossPageDedupe),
      'con el registro movido al final, la guarda del dedupe TIENE que fallar',
    );
    // Y el texto original sí las cumple: la mutación es lo único que las rompe.
    const original = orderingAnchors(code);
    assert.ok(original.record < original.crossPageDedupe);
    assert.ok(original.record < original.truncation);
  });

  it('la validez NO se deriva del tamaño de la lista en el punto de registro', () => {
    const code = stripTsComments(read(PAGINATED));
    const start = code.indexOf('recordApolloProviderSeenPage(');
    const block = code.slice(start, start + 400);

    for (const forbidden of [
      'organizations.length >',
      'organizations.length > 0',
      'length > 0 ?',
    ]) {
      assert.ok(!block.includes(forbidden), `la validez no puede salir de un tamaño (${forbidden})`);
    }
  });

  /** 🔴 Mutación 6 del hito: volver fail-CLOSED la escritura de memoria. */
  it('la escritura de memoria es fail-SOFT: nunca propaga', () => {
    const code = stripTsComments(
      read('src/server/agents/prospecting-toolkit/apollo-organizations-provider-seen.ts'),
    );
    const fn = code.slice(code.indexOf('export async function recordApolloProviderSeenPage'));

    assert.ok(fn.includes('try {'), 'la escritura va dentro de un try');
    assert.ok(fn.includes('ledger.noteWriteFailure('), 'el fallo se CUENTA, no se traga');
    assert.ok(!fn.includes('throw '), 'la memoria no puede lanzar hacia la búsqueda');
  });
});

// ─── P0-4 · de qué cifra sale la contabilidad ─────────────────────────────────

describe('P0-4 · el agregado NO puede volver a salir de la lista recogida', () => {
  /** 🔴 Mutación 3 del hito: volver a `rawOrgs.length` / `collected.length`. */
  it('los créditos y `results_returned` se derivan del volumen pagado', () => {
    const code = stripTsComments(read(PROVIDER));

    assert.ok(
      code.includes('resolveApolloPaidResultsVolume(paginated.pageOutcomes)'),
      'la autoridad es el ledger por página',
    );
    // AGENT1-APOLLO-NET-NEW-PAGINATION § 5 — Apollo cobra por página no vacía,
    // no por fila devuelta: los créditos salen de `creditsCharged` (la suma de
    // créditos YA calculados por página), nunca de `resultsVolume` (el conteo
    // de filas), que volvería a facturar por resultado.
    // AGENT1-APOLLO-BILLING-MODE-V2 — la conversión pasa por el envoltorio
    // NOMBRADO, que lleva la unidad (páginas no vacías) en su propio nombre:
    // así ninguna llamada futura puede pasarle un conteo de filas por descuido.
    assert.ok(
      code.includes('creditsForApolloNonEmptyPages(paidVolume.creditsCharged)'),
      'los créditos salen de los créditos por página, no del conteo de filas',
    );
    assert.ok(
      !/creditsFor\w*\([^)]*paidVolume\.resultsVolume/.test(code),
      'los créditos NO pueden volver a derivarse del conteo de filas devueltas',
    );
    assert.ok(
      !/creditsFor\w*\([^)]*rawOrgs\.length/.test(code),
      'la base NO puede volver a ser la lista ya truncada y deduplicada',
    );
    assert.ok(
      code.includes('results_returned: paidVolume.resultsVolume'),
      'la fila declara el volumen pagado',
    );
    assert.ok(
      !code.includes('results_returned: rawOrgs.length'),
      'la fila NO puede volver a declarar lo recogido',
    );
  });

  it('el IMPORTE facturado por Apollo NO se afirma en código', () => {
    const code = stripTsComments(
      read('src/server/agents/prospecting-toolkit/apollo-organizations-paid-volume.ts'),
    );

    // AGENT1-APOLLO-BILLING-MODE-V2 — el MODELO ya está confirmado por Apollo
    // Support (1 crédito por página no vacía) y la etiqueta lo nombra. Lo que
    // sigue sin reportar es el IMPORTE: la respuesta de Search no trae
    // créditos, así que nadie puede afirmar la factura.
    assert.ok(code.includes('providerReported: false'));
    assert.ok(code.includes("'non_empty_page_model_support_confirmed_amount_unreported'"));
    assert.ok(
      !code.includes("'results_volume_model_provider_unconfirmed'"),
      'la etiqueta por volumen de resultados describe el modelo desmentido',
    );
    for (const forbidden of ['providerReported: true', 'billed_by_provider', 'invoiced_credits']) {
      assert.ok(!code.includes(forbidden), `no se puede afirmar la factura (${forbidden})`);
    }
  });
});

// ─── P1-1 · el costo desconocido ──────────────────────────────────────────────

describe('P1-1 · null explícito no puede volver a colapsar en 0', () => {
  /** 🔴 Mutación 4 del hito. */
  it('la fila Apollo preserva el costo desconocido', () => {
    const code = stripTsComments(read(USAGE_LOGGING));
    const builder = code.slice(code.indexOf('export function buildProviderUsageLogRow'));

    assert.ok(
      builder.includes('preserveUnknownEstimatedCost: true'),
      'la opción canónica está encendida en la ruta Apollo',
    );
    for (const forbidden of ['estimated_cost_usd ?? 0', 'estimatedCostUsd ?? 0']) {
      assert.ok(!builder.includes(forbidden), `no puede fabricarse un 0 (${forbidden})`);
    }
  });
});

// ─── P1-3 · el embudo no inventa ──────────────────────────────────────────────

describe('P1-3 · un campo no medible se publica null, nunca 0', () => {
  /** 🔴 Mutación 5 del hito: fabricar `accepted_for_target` desde lo devuelto. */
  it('la ruta Apollo pasa `acceptedForTarget: null` y no otra cosa', () => {
    const code = stripTsComments(read(PROVIDER));

    assert.ok(code.includes('acceptedForTarget: null'));
    for (const forbidden of [
      'acceptedForTarget: filteredMapped.length',
      'acceptedForTarget: rawOrgs.length',
      'acceptedForTarget: paidVolume.resultsVolume',
      'acceptedForTarget: postGateCount',
      'acceptedForTarget: 0',
    ]) {
      assert.ok(!code.includes(forbidden), `el campo no se puede fabricar (${forbidden})`);
    }
  });

  it('el constructor del embudo no tiene ningún `?? 0`', () => {
    const code = stripTsComments(
      read('src/server/agents/prospecting-toolkit/apollo-benchmark-funnel.ts'),
    );
    for (const forbidden of ['?? 0', '|| 0']) {
      assert.ok(!code.includes(forbidden), `un null no puede degradarse a 0 (${forbidden})`);
    }
  });
});

// ─── Alcance: lo que este corte tenía PROHIBIDO tocar ─────────────────────────

describe('alcance — lo que este corte NO tocó (y lo que el corte 2 SÍ abrió)', () => {
  it('la capacidad de exclusión de Apollo sigue TODA en false', () => {
    const code = stripTsComments(read(EXCLUSION_PLANNER));
    const block = code.slice(
      code.indexOf('export const APOLLO_EXCLUSION_CAPABILITY'),
      code.indexOf('const CAPABILITIES'),
    );

    assert.ok(block.includes('supportsDomainExclusion: false'));
    assert.ok(block.includes('supportsIdExclusion: false'));
    assert.ok(block.includes('domainCap: 0'));
    assert.ok(block.includes('idCap: 0'));
  });

  /**
   * 🔴 RATCHET INVERTIDO por AGENT1-APOLLO-BENCHMARK-PARITY-CUT-2, no borrado.
   *
   * Esta guarda decía «P0-3 está FUERA de este corte» y enumeraba SIETE nombres
   * prohibidos en el provider. El corte 2 abre P0-3 —demanda residual y carga de
   * memoria previa— así que el enunciado dejó de ser verdad y mantenerlo verde
   * habría sido peor que borrarlo: un ratchet que afirma un alcance caducado.
   *
   * Lo que se conserva es la parte que SIGUE siendo cierta, y por las mismas
   * razones de siempre:
   *
   *   · el provider no resuelve por su cuenta la capa gratuita
   *     (`runPrepaidNoveltyGate`): la recibe ya resuelta desde el wizard, que es
   *     quien puede ordenarla ANTES de reservar;
   *   · el provider no PLANIFICA exclusiones (`buildProviderExclusionPlan`): la
   *     capacidad de Apollo sigue entera en false y nada viaja al proveedor;
   *   · el provider no cuenta aciertos por su cuenta
   *     (`isProviderSeenKnown` / `countProviderSeenHits` / `buildProviderSeenMemory`):
   *     eso ocurre en `apollo-organizations-provider-seen.ts`, con la función
   *     canónica, para que no exista un segundo emparejador de identidad.
   *
   * Y lo que cambia de signo: el provider AHORA transporta el snapshot previo.
   */
  it('el provider TRANSPORTA la memoria previa, pero no la resuelve ni la empareja', () => {
    const code = stripTsComments(read(PROVIDER));

    // Lo nuevo del corte 2, afirmado en positivo.
    assert.ok(
      code.includes('priorProviderSeen'),
      'el corte 2 hace que el snapshot previo llegue a la búsqueda',
    );
    assert.ok(
      code.includes('providerSeenHit: paginated.providerSeen.priorSeenHits'),
      'el embudo publica lo MEDIDO, no un null fijo',
    );
    assert.ok(
      !code.includes('providerSeenHit: null'),
      'ya no puede quedar un `providerSeenHit: null` literal en la ruta Apollo',
    );

    // Lo que sigue prohibido, y por qué.
    for (const forbidden of [
      'runPrepaidNoveltyGate',
      'buildProviderExclusionPlan',
      'isProviderSeenKnown',
      'countProviderSeenHits',
      'buildProviderSeenMemory',
    ]) {
      assert.ok(
        !code.includes(forbidden),
        `el provider transporta, no resuelve ni empareja (${forbidden})`,
      );
    }
  });

  it('la búsqueda paginada no gana ninguna exclusión ni cambia de volumen', () => {
    const code = stripTsComments(read(PAGINATED));
    // 🔴 `residualGap` sale de esta lista en el corte 2 por una razón CONCRETA y no
    // por comodidad: el nombre del lado del proveedor es `remainingTarget`, que ya
    // existía en el repo (`buildRound2Hypothesis`), y la cota se aplica en el
    // orquestador, no aquí. La búsqueda paginada sigue sin conocer el hueco: recibe
    // un `per_page` ya resuelto. Las exclusiones siguen prohibidas, sin matices.
    for (const forbidden of ['exclude', 'excludeIds', 'excludeDomains', 'residualGap']) {
      assert.ok(!code.includes(forbidden), `este corte no toca el gasto (${forbidden})`);
    }
    // El tope de candidatos sigue saliendo del presupuesto, no de un literal nuevo.
    assert.ok(code.includes('budget.maxCandidates'), 'el tope sigue viniendo del presupuesto');
  });

  it('este corte NO introduce flags ni migraciones', () => {
    const touched = [
      PAGINATED,
      PROVIDER,
      USAGE_LOGGING,
      'src/server/agents/prospecting-toolkit/apollo-organizations-provider-seen.ts',
      'src/server/agents/prospecting-toolkit/apollo-organizations-paid-volume.ts',
      'src/server/agents/prospecting-toolkit/apollo-benchmark-funnel.ts',
    ];
    for (const rel of touched) {
      const code = stripTsComments(read(rel));
      for (const forbidden of ['ENABLE_APOLLO_BENCHMARK', 'ENABLE_APOLLO_PROVIDER_SEEN']) {
        assert.ok(!code.includes(forbidden), `${rel} introduce un flag nuevo (${forbidden})`);
      }
    }

    // La única migración de provider-seen sigue siendo la 123 ya aplicada.
    const migrations = readdirSync(path.join(ROOT, 'supabase/migrations')).filter((f) =>
      f.endsWith('.sql'),
    );
    assert.deepEqual(
      migrations.filter((f) => f.toLowerCase().includes('provider_seen')),
      ['123_provider_seen_entities.sql'],
    );
    // La 124 la tomó AGENT2A-CROSS-PROVIDER-PHONE-IDENTITY-RESOLUTION-1 (identidad
    // provider-native del reveal de TELÉFONO, Agente 2A). Este corte sigue sin aportar
    // ninguna, y eso se comprueba por AUTORÍA además de por número: un número libre no
    // demuestra nada si mañana otro hito lo ocupa.
    // La 125 la toma BR-SOURCE CUT A.1 (reconciliación GENÉRICA de `record_identity_key`
    // sobre `source_company_snapshots`, fuentes NO brasileñas; AUTORADA y NO APLICADA). La
    // 126 la toma AGENT1-CUT3B4-BATCH-IDENTITY-ATOMICITY (vallado optimista de la admisión
    // por identidad de LOTE; añade `prospect_batches.identity_epoch` y dos funciones sobre
    // `prospect_batches`/`prospect_candidates`; AUTORADA y NO APLICADA), que reclamó ese
    // número de forma independiente mientras la reconciliación de BR-SOURCE CUT A.1 seguía
    // en revisión. La 127 la toma BR-SOURCE-FUNCTIONAL-CUT-A (identidad MENSUAL del snapshot
    // de Receita, RENUMERADA DOS VECES — 125→126→127 — para no colisionar con ninguna de las
    // dos anteriores; AUTORADA y NO APLICADA). El siguiente número libre es la 128, y la
    // AUTORÍA se barre ahora sobre 124, 125, 126 y 127.
    // AGENT2A-POST-APPROVAL-OFFICIAL-CONTACT-PHONE-REVEAL-1 reclamó después la 128: la
    // proyección de la colección de teléfonos de un candidato ya APROBADO al contacto que su
    // aprobación creó (Agente 2A, teléfono). El siguiente número libre es la 129, y la AUTORÍA
    // se barre ahora también sobre la 128: un número ocupado por otro hito no es una infracción
    // de este, y la comprobación que de verdad protege este corte es la de autoría.
    //
    // AGENT2-FINAL-INTEGRATION-PREPARATION-LOCAL-1 reclamó después el tramo 129–132: la cadena
    // de sincronización con HubSpot de Agente 2 (129 la completitud del estado durable `stale`,
    // 130 su procedencia, 131 la 128 RE-EMITIDA que produce el pendiente, 132 la línea base de
    // los contactos ya vinculados), canonicalizada desde cuatro archivos que nacieron sin número
    // mientras la numeración 125/126/127 estaba en disputa aguas arriba. AUTORADAS y NO APLICADAS.
    //
    // 🔴 POR QUÉ ESTA LÍNEA TENÍA QUE MOVERSE, Y POR QUÉ NO DEBILITA LA GUARDA:
    // «el siguiente número está libre» es un PROXY de «este corte no aporta migración», y el
    // proxy caduca en cuanto CUALQUIER otro hito ocupa ese número —cosa que este corte no puede
    // ni impedir ni provocar—. Lo que de verdad protege este corte es la AUTORÍA, que se barre
    // abajo, y ese barrido se ENSANCHA aquí de cinco números a nueve. La guarda queda más fuerte
    // que antes, no meramente desplazada: un número libre nunca demostró nada.
    // 🔴 BR-PRODUCTION-RELEASE reclamó después la 133: la promoción VALLADA de la identidad
    // fiscal resuelta de una candidata brasileña (BR-SOURCE CUT D), numerada al volver ese
    // trabajo a GitHub tras vivir en local sin número. El proxy «el siguiente número está libre»
    // se mueve por tanto de la 133 a la 134, y el barrido de AUTORÍA —lo único que de verdad
    // protege este corte— se ENSANCHA de nueve números a diez para incluir la 133. La guarda
    // queda otra vez más fuerte que antes, no meramente desplazada: un número libre nunca
    // demostró nada.
    // 🔴 BR-COMPACT-SNAPSHOT-PRODUCTIZATION reclamó después la 134: la tabla dedicada y
    // particionada del snapshot nacional de Brasil. El proxy «el siguiente número está libre» se
    // mueve por tanto de la 134 a la 135, y el barrido de AUTORÍA —lo único que de verdad protege
    // este corte— se ENSANCHA de diez números a once para incluir la 134. Otra vez más fuerte que
    // antes, no meramente desplazada.
    // 🔴 AGENT1-LUSHA-CUT-L3 reclamó después la 135 (renumerada desde la 134 al integrarse en
    // serie después de que BR-COMPACT-SNAPSHOT-PRODUCTIZATION llegara primero a main con ese
    // número): la valla DURABLE de una petición de Lusha Company Prospecting, escrita ANTES del
    // envío para que una caída dura no repita una petición que el proveedor quizá ya cobró. El
    // proxy «el siguiente número está libre» se mueve por tanto de la 135 a la 136, y el barrido
    // de AUTORÍA —lo único que de verdad protege este corte— se ENSANCHA de once números a doce
    // para incluir la 135. La guarda queda otra vez más fuerte que antes, no meramente
    // desplazada: un número libre nunca demostró nada.
    // 🔴 AGENT1-LUSHA-CUT-L4 reclamó después la 136: el historial DURABLE de INTENTOS de esa
    // misma petición y el reclamo atómico de UN reintento seguro, autorizado sólo cuando el
    // intento anterior fue un 429 o un 5xx —los dos únicos desenlaces que el contrato HUMANO
    // del proveedor declara a 0 créditos—. El proxy «el siguiente número está libre» se mueve
    // por tanto de la 136 a la 137, y el barrido de AUTORÍA se ENSANCHA de doce números a trece
    // para incluir la 136. Otra vez más fuerte que antes, no meramente desplazada.
    // 🔴 AGENT1-WIZARD-BUDGET-ADMIN-F1B reclamó después la 137: la superficie ADMINISTRATIVA
    // del presupuesto del Wizard (columna `updated_by` en el período, bitácora append-only
    // `wizard_budget_period_changes` y dos funciones que aplican valor y bitácora en una
    // transacción). El proxy «el siguiente número está libre» se mueve por tanto de la 137 a
    // la 138, y el barrido de AUTORÍA —lo único que de verdad protege este corte— se ENSANCHA
    // de trece números a catorce para incluir la 137. Otra vez más fuerte que antes, no
    // meramente desplazada: un número libre nunca demostró nada.
    // 🔴 AGENT1-DISCARDED-PROSPECTS-REVIEW-1 reclamó después la 138: la disposición durable de
    // una empresa descartada, para la pestaña "Descartadas" de Prospectos (issue #389). El
    // proxy «el siguiente número está libre» se mueve por tanto de la 138 a la 139, y el
    // barrido de AUTORÍA se ENSANCHA de catorce números a quince para incluir la 138. Otra vez
    // más fuerte que antes, no meramente desplazada.
    assert.equal(
    // 🔴 AGENT1-APOLLO-ROUND-EXECUTION-TIME-BUDGET reclamó después la 139: la cola DURABLE de
    // continuaciones de ronda (`apollo_round_continuation_jobs` + su reclamo atómico), para que
    // una ronda que se queda sin tiempo de ejecución termine sola en vez de esperar a que
    // alguien la reanude a mano. El proxy «el siguiente número está libre» se mueve por tanto
    // de la 139 a la 140, y el barrido de AUTORÍA —lo único que de verdad protege este corte—
    // se ENSANCHA para incluir la 139. Otra vez más fuerte que antes, no meramente desplazada:
    // un número libre nunca demostró nada.
    // 🔴 AGENT1-GLOBAL-COMPANY-IDENTITY-CLAIMS-1 reclamó después la 140: el reclamo global de
    // identidad de empresa que cierra la carrera de dos-vendedores-misma-empresa a escala de
    // TODA la cuenta. El proxy se mueve de la 140 a la 141, y el barrido de AUTORÍA se ENSANCHA
    // para incluir la 140.
    // 🔴 SOURCES-US-EIN-BY-NAME-1 reclamó después la 141: sólo amplía el CHECK de
    // `tax_identifier_type` en `accounts` y `prospect_candidates` con 'EIN' y 'NIF'. AUTORADA y
    // NO APLICADA. El proxy se mueve de la 141 a la 142, y el barrido de AUTORÍA se ENSANCHA
    // para incluir la 141.
    // 🔴 AGENT1-COMPANY-BANK reclamó después la 142: el banco de empresas (tabla aparte
    // `agent1_company_bank`, sólo service_role; no es de teléfono, ni del catálogo, ni de BR, ni
    // de CUT3B4). AUTORADA y NO APLICADA. El proxy se mueve de la 142 a la 143, y el barrido de
    // AUTORÍA se ENSANCHA para incluir la 142.
    // 🔴 AGENT1-RUN-LIVE-PROGRESS-1 reclamó después la 143: el progreso en vivo de una corrida del
    // Agente 1 para el chat (tabla aparte `agent1_run_progress`; escribe service_role y cada
    // usuario autenticado lee sólo su propia fila); no es de teléfono, ni del catálogo, ni de BR,
    // ni de CUT3B4. AUTORADA y NO APLICADA. El proxy se mueve de la 143 a la 144, y el barrido de
    // AUTORÍA se ENSANCHA para incluir la 143.
    // 🔴 AGENT1-PARALLEL-RUNS-PHASE2-1 reclamó después la 144: varias ejecuciones activas por
    // usuario en la reserva del piloto (índice no único + paso 9 de `try_reserve_wizard_credits`
    // que lee `max_active_executions_per_user`; ninguna fila de datos). No es de teléfono, ni del
    // catálogo, ni de BR, ni de CUT3B4. AUTORADA y NO APLICADA. El proxy se mueve de la 144 a la
    // 145, y el barrido de AUTORÍA se ENSANCHA para incluir la 144.
    // 🔴 BULK-COMPANY-ASSIGNMENT-1 reclamó después la 145: asignar prospectos por revisar a otra
    // persona (columnas nulas en `prospect_candidates` + `candidate_assigned` en el CHECK de su
    // auditoría; ninguna fila de datos). No es de teléfono, ni del catálogo, ni de BR, ni de CUT3B4.
    // AUTORADA y NO APLICADA. El proxy se mueve de la 145 a la 146, y el barrido de AUTORÍA se
    // ENSANCHA para incluir la 145.
    // 🔴 SOURCES-VE-CLOSE-1 reclamó después la 146: los tipos de identificador fiscal aceptan 'RIF'
    // (amplía los CHECK `accounts_tax_identifier_type_check` y
    // `prospect_candidates_tax_identifier_type_check`, misma forma que la 141; ninguna fila de
    // datos). No es de teléfono, ni del catálogo, ni de BR, ni de CUT3B4. AUTORADA y NO APLICADA.
    // El proxy se mueve de la 146 a la 147, y el barrido de AUTORÍA se ENSANCHA para incluir la
    // 146.
    // AI-USAGE-FASE-2 declara la 147 (dimensiones de `provider_usage_logs`: cinco columnas nulas,
    // un disparador que sólo rellena NULL y su relleno). No es de este corte; la ventana sube a la 148.
    // AGENT1-CORPORATE-TREE-1 declara la 148 (`agent1_company_relationships`: asociaciones entre
    // empresas de la búsqueda en árbol). No es de este corte; la ventana sube a la 149.
    // AGENT1-CORPORATE-TREE-2 declara la 149 (`provider_usage_batch_dimensions` desde la metadata del
    // lote: CREATE OR REPLACE y su relleno). No es de este corte; la ventana sube a la 150.
    // AGENT1-SUPPLIER-SEARCH-CL-1 declara la 150 (`public_procurement_supplier_links`: quién le vende
    // a cada entidad pública, de las compras públicas). No es de este corte; la ventana sube a la 151.
    // AGENT1-AUDIT-HARDENING-1 declara la 151 (`claim_enrichment_jobs` sólo service_role, con
    // search_path fijo y recuperación de trabajos muertos) y la 152 (cruce NIT/dominio/LinkedIn de
    // los reclamos de identidad y liberación al archivar un lote). No son de este corte; la ventana
    // sube a la 153, y el barrido de AUTORÍA se ENSANCHA para incluir la 151 y la 152.
      // AGENT3-FIRST-CALL-1 declara la 153 (`account_research_briefs` y `first_call_packs`: fichas y
      // paquetes de primera llamada del Agente 3). No es de este corte; la ventana sube a la 154, y el
      // barrido de AUTORÍA se ENSANCHA para incluir la 153.
      // APOLLO-SAVED-CONTACT-PHONES-1 declara la 155 (dos funciones que importan los teléfonos ya
      // guardados en Apollo). No es de este corte; la ventana sube a la 156, y el barrido de AUTORÍA
      // se ENSANCHA para incluir la 155.
      // AGENT1-COMPETITOR-WATCH-1 declara la 156 (tabla de referencias seguidas de Competidores; sin
      // teléfonos, contactos, presupuesto ni HubSpot). No es de este corte; la ventana sube a la 157, y
      // el barrido de AUTORÍA se ENSANCHA para incluir la 156.
      // AGENT1-CORPORATE-TREE-PHASE-C declara la 157 (columnas de nivel en agent1_company_relationships;
      // sin teléfonos, contactos, presupuesto ni HubSpot). No es de este corte; la ventana sube a la 158, y
      // el barrido de AUTORÍA se ENSANCHA para incluir la 157.
      // ROLE-GROWTH-1 declara la 158 (fila `growth` en el catálogo de roles; sin tablas, teléfonos,
      // contactos, presupuesto ni HubSpot). No es de este corte; la ventana sube a la 159, y el
      // barrido de AUTORÍA se ENSANCHA para incluir la 158.
      // SALES-QUOTE-3 declara la 170 (cotizaciones y aprobadores del cotizador de Ventas: dos tablas nuevas, sólo service_role; sin teléfonos, contactos, presupuesto ni HubSpot). NO APLICADA. El proxy se mueve a la 171.
      // Propuesta 01-12 declara la 172 (estado de candidato «otro dominio»; sin teléfonos, presupuesto ni HubSpot). NO APLICADA. El proxy se mueve a la 173.
      // Empresas 07-12 declara la 175 (estados de empresa y «Tus vistas») y la 176 (jefe directo en cascada; sin teléfonos, presupuesto ni HubSpot). NO APLICADAS. El proxy se mueve a la 177.
      migrations.filter((f) => f.startsWith('177')).length,
      0,
      'este corte no añade migración',
    );
    for (const file of migrations.filter(
      (f) =>
        f.startsWith('124') ||
        f.startsWith('125') ||
        f.startsWith('126') ||
        f.startsWith('127') ||
        f.startsWith('128') ||
        f.startsWith('129') ||
        f.startsWith('130') ||
        f.startsWith('131') ||
        f.startsWith('132') ||
        f.startsWith('133') ||
        f.startsWith('134') ||
        f.startsWith('135') ||
        f.startsWith('136') ||
        f.startsWith('137') ||
        f.startsWith('138') ||
        f.startsWith('139') ||
        f.startsWith('140') ||
        f.startsWith('141') ||
        f.startsWith('142') ||
        f.startsWith('143') ||
        f.startsWith('144') ||
        f.startsWith('145') ||
        f.startsWith('146') ||
        f.startsWith('147') ||
        f.startsWith('148') ||
        f.startsWith('149') ||
        f.startsWith('150') ||
        f.startsWith('151') ||
        f.startsWith('152') ||
        f.startsWith('153') ||
        f.startsWith('154') ||
        f.startsWith('155') ||
        f.startsWith('156') ||
        f.startsWith('157') ||
        f.startsWith('158') ||
        f.startsWith('159') ||
        f.startsWith('160') ||
        f.startsWith('161') ||
        f.startsWith('162') ||
        f.startsWith('163') ||
        f.startsWith('164') ||
        f.startsWith('165') ||
        f.startsWith('166') || f.startsWith('167') || f.startsWith('168') || f.startsWith('169') || f.startsWith('170') || f.startsWith('171') || f.startsWith('172') || f.startsWith('173') || f.startsWith('174') || f.startsWith('175') || f.startsWith('176'),
    )) {
      assert.equal(
        read(path.join('supabase/migrations', file)).includes('BENCHMARK-PARITY'),
        false,
        `${file} no puede ser autoría de este corte`,
      );
    }
  });
});

// ─── Lusha intacto ────────────────────────────────────────────────────────────

describe('alcance — la ruta Lusha no cambia', () => {
  it('Lusha sigue registrando memoria después de `ok` y antes del dedupe', () => {
    const code = stripTsComments(read(LUSHA_EXECUTOR));

    const okGuard = code.indexOf('if (!search.ok)');
    const record = code.indexOf('planProviderSeenRecording(');
    const dedupe = code.indexOf('dedupeLushaCompaniesByIdentity(search.results');

    assert.ok(okGuard > 0 && record > 0 && dedupe > 0);
    assert.ok(okGuard < record, 'Lusha recuerda DESPUÉS de comprobar `ok`');
    assert.ok(record < dedupe, 'Lusha recuerda ANTES del dedupe — igual que Apollo ahora');
  });

  it('Apollo no puede suprimir identidades de Lusha ni al revés', () => {
    const code = stripTsComments(
      read('src/server/agents/prospecting-toolkit/apollo-organizations-provider-seen.ts'),
    );
    assert.ok(code.includes("provider: 'apollo'"), 'la observación se sella como Apollo');
    for (const forbidden of ["'lusha'", 'provider_suppressions', 'crossProvider']) {
      assert.ok(!code.includes(forbidden), `no hay identidad cruzada (${forbidden})`);
    }
  });

  it('el módulo Apollo de memoria no alcanza a un proveedor ni a la red', () => {
    const code = stripTsComments(
      read('src/server/agents/prospecting-toolkit/apollo-organizations-provider-seen.ts'),
    );
    for (const forbidden of ['fetch(', 'axios', 'getApolloApiKey', 'apollo-client']) {
      assert.ok(!code.includes(forbidden), `recordar no puede volver a pagar (${forbidden})`);
    }
  });
});
