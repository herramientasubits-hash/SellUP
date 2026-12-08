/**
 * AGENT1-APOLLO-BENCHMARK-PARITY-CUT-2 §§ 5, 10, 16, 19, 20 — garantías
 * ESTÁTICAS y las SEIS mutaciones del hito.
 *
 * Lo que este archivo defiende es el ALCANCE y la SEPARACIÓN:
 *
 *   · la demanda de resultados y la reserva financiera siguen desacopladas (§ 5);
 *   · `APOLLO_EXCLUSION_CAPABILITY` sigue entera en false y nada de la memoria
 *     viaja a Apollo (§ 10);
 *   · un fallo de carga de memoria no se puede convertir en 0 aciertos (§ 12);
 *   · este corte no introduce flags, migraciones ni llamadas de pago (§ 19).
 *
 * 🔴 Todo se busca con los COMENTARIOS FUERA. Una guarda que lea el cuerpo crudo
 * convierte «citar un nombre en la prosa» en «usarlo», y ese falso positivo ya
 * ocurrió en este repo (AGENT2A-SEARCH-MORE-PHONES-1G). Cada guarda de orden o de
 * separación se prueba además EN NEGATIVO —sobre una copia mutada del mismo
 * texto, o sobre una traza mutada— para que no pueda quedarse verde por no
 * encontrar ninguno de sus anclajes.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

import {
  createApolloProviderSeenLedger,
  APOLLO_PRIOR_MEMORY_NOT_PROVIDED,
} from '../apollo-organizations-provider-seen';
import {
  buildProviderSeenMemory,
  collectProviderSeenObservations,
} from '@/modules/prospect-batches/provider-seen/provider-seen-identity';
import type { NormalizedApolloOrganization } from '../apollo-organizations-response-normalizer';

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

const DEMAND = 'src/modules/prospect-batches/prepaid-novelty/provider-result-demand.ts';
const ORCHESTRATOR = 'src/server/agents/prospecting-toolkit/apollo-two-round/orchestrator.ts';
const TWO_ROUND_BUDGET = 'src/server/agents/prospecting-toolkit/apollo-two-round/budget.ts';
const WIZARD_BUDGET = 'src/modules/prospect-batches/chat-wizard-execution/wizard-budget-estimate.ts';
const WIZARD_ACTIONS =
  'src/modules/prospect-batches/chat-wizard-execution/wizard-execution-actions.ts';
const WIZARD_APOLLO = 'src/modules/prospect-batches/chat-wizard-execution/wizard-apollo-executor.ts';
const PROVIDER =
  'src/server/agents/prospecting-toolkit/web-search-providers/apollo-organizations-search-provider.ts';
const PAGINATED = 'src/server/agents/prospecting-toolkit/apollo-organizations-paginated-search.ts';
const PROVIDER_SEEN = 'src/server/agents/prospecting-toolkit/apollo-organizations-provider-seen.ts';
const EXCLUSION_PLANNER =
  'src/modules/prospect-batches/provider-seen/provider-exclusion-planner.ts';

// ─── MUTACIÓN 1 · ignorar el hueco y usar el objetivo original ────────────────

/**
 * El detector de PARADAS POR OBJETIVO, como función, para poder ejercitarlo en
 * los dos sentidos: sobre el código real (donde ya no debe encontrar ninguna) y
 * sobre una copia mutada que reintroduce una (donde TIENE que encontrarla).
 */
function targetStopsIn(code: string): readonly string[] {
  return code.match(/stableFinalizableCandidateCount\(\)\) >= [A-Za-z.]+/g) ?? [];
}

describe('MUTACIÓN 1 · `residualGap` ignorado y objetivo original en su lugar', () => {
  /**
   * 🔴 X6.13 — ESTA GUARDA CAMBIÓ DE SIGNO, y conviene decir por qué.
   *
   * Nació para impedir que las paradas por objetivo leyeran el config crudo
   * mientras la ronda siguiente se redactaba con el objetivo ya acotado: dos
   * números para una sola decisión. Exigía por eso que hubiera VARIAS paradas y
   * que todas leyeran `targetEligibleCompanies`.
   *
   * X6.13 resuelve esa misma incoherencia por el otro extremo: el objetivo es el
   * MÍNIMO del usuario, no el techo de la corrida, así que ninguna parada puede
   * derivarse de él. Quedan las paradas que acotan el GASTO —créditos, páginas,
   * capacidad, tiempo, cancelación, agotamiento del universo—, y ésas no leen el
   * objetivo. Lo que este hito defiende, entonces, es que no sobreviva NINGUNA.
   *
   * Lo que la guarda protege sigue siendo lo de antes: que el objetivo tenga UNA
   * sola autoridad en el orquestador y que el hueco proyectado salga de ella.
   */
  it('🔴 ninguna parada del orquestador se deriva del objetivo (X6.13)', () => {
    const code = stripTsComments(read(ORCHESTRATOR));

    assert.ok(
      code.includes('const targetEligibleCompanies ='),
      'existe UN objetivo efectivo, resuelto una vez',
    );
    assert.equal(
      (code.match(/const targetEligibleCompanies =/g) ?? []).length,
      1,
      'y una sola vez: dos resoluciones son dos números para una decisión',
    );

    const stops = targetStopsIn(code);
    assert.deepEqual(
      stops,
      [],
      `🔴 el objetivo es el mínimo: ninguna parada puede leerlo, hay ${stops.length}`,
    );

    // El hueco proyectado —que gobierna la DEMANDA de la ronda 2, no una parada—
    // sigue saliendo de ese mismo objetivo efectivo.
    assert.ok(
      code.includes(
        'Math.max(0, targetEligibleCompanies - (await stableFinalizableCandidateCount()))',
      ),
      'el hueco proyectado usa el objetivo EFECTIVO',
    );
    // Y la cota canónica sigue existiendo donde SÍ corresponde: acotando el
    // volumen pedido por ronda, que no es una parada ni el tamaño de página.
    assert.ok(code.includes('boundByRemainingTarget('), 'la cota canónica se usa');
  });

  /**
   * 🔴 EN NEGATIVO — la guarda de arriba no puede quedarse verde por no saber
   * buscar. Sobre una copia que REINTRODUCE una parada por objetivo, el mismo
   * detector tiene que encontrarla.
   */
  it('mutación: reintroducir una parada por objetivo se detecta', () => {
    const mutated = stripTsComments(read(ORCHESTRATOR)).replace(
      'const roundDemand =',
      'if ((await stableFinalizableCandidateCount()) >= targetEligibleCompanies) break;\n    const roundDemand =',
    );
    const stops = targetStopsIn(mutated);
    assert.equal(stops.length, 1, 'el detector encuentra la parada reintroducida');
    assert.ok(stops[0]!.endsWith('>= targetEligibleCompanies'));
  });

  /** 🔴 EN NEGATIVO — sin la cota, el anclaje de la cota canónica cae. */
  it('mutación: quitar la cota deja la guarda sin su anclaje', () => {
    const mutated = stripTsComments(read(ORCHESTRATOR)).replace(
      /boundByRemainingTarget\(/g,
      'Math.max(',
    );
    assert.ok(
      !mutated.includes('boundByRemainingTarget('),
      'la copia mutada ya no usa la cota canónica',
    );
  });
});

// ─── MUTACIÓN 2 · la ronda 2 se reinicia al hueco original ────────────────────

/**
 * 🔴 El anclaje es el ENUNCIADO que alimenta la demanda de ronda, no una ventana
 * de caracteres a partir de otra declaración. AGENT1-APOLLO-LUSHA-WATERFALL ·
 * CORTE 3 extrajo el ternario a `roundDemand` y lo colocó ANTES de
 * `const requestedResultLimit =`; una guarda que sólo mirase hacia adelante desde
 * esa declaración se quedaba sin anclaje aunque el comportamiento fuera correcto.
 * Lo que se defiende aquí es la invariante funcional, no la forma del texto:
 *
 *   · la demanda de ronda 2 se deriva de `projectedTargetGap()`;
 *   · nunca vuelve al objetivo/hueco ORIGINAL;
 *   · y el límite pedido se alimenta de esa demanda, acotado y con suelo 1.
 */
function readRoundDemandWiring(
  code: string,
): { round1: string; round2: string; limit: string } | null {
  const demandStart = code.indexOf('const roundDemand =');
  if (demandStart < 0) return null;
  const demandEnd = code.indexOf(';', demandStart);
  if (demandEnd < 0) return null;
  const demand = code.slice(demandStart, demandEnd + 1);

  const ternary = /^const roundDemand =\s*roundNumber === 1\s*\?([^:]*):([\s\S]*);$/.exec(demand);
  if (!ternary) return null;

  // El límite pedido se resuelve DESPUÉS de la demanda, nunca antes.
  const limitStart = code.indexOf('const requestedResultLimit =', demandEnd);
  if (limitStart < 0) return null;
  const limitEnd = code.indexOf(';', limitStart);
  if (limitEnd < 0) return null;

  return {
    round1: ternary[1].trim(),
    round2: ternary[2].trim(),
    limit: code.slice(limitStart, limitEnd + 1),
  };
}

/** La invariante de MUTACIÓN 2, como predicado, para poder probarla EN NEGATIVO. */
function round2DemandDerivesFromProjectedGap(code: string): boolean {
  const wiring = readRoundDemandWiring(code);
  if (wiring === null) return false;

  // Ronda 1: el objetivo EFECTIVO (no el config a secas).
  if (wiring.round1 !== 'targetEligibleCompanies') return false;
  // Ronda 2: el hueco PROYECTADO, y nada del objetivo/hueco original.
  if (!/projectedTargetGap\(\)/.test(wiring.round2)) return false;
  if (/targetEligibleCompanies|remainingTargetApplied|config\.maxResultsPerRound/.test(wiring.round2))
    return false;
  // El límite se alimenta de esa demanda: suelo 1 y cota que sólo recorta.
  if (!/Math\.max\(\s*1\s*,/.test(wiring.limit)) return false;
  return /boundByRemainingTarget\(\s*config\.maxResultsPerRound\s*,\s*roundDemand\s*\)/.test(
    wiring.limit,
  );
}

describe('MUTACIÓN 2 · la ronda 2 vuelve a pedir el hueco original', () => {
  it('el límite de la ronda 2 sale del hueco PROYECTADO, no del inicial', () => {
    const code = stripTsComments(read(ORCHESTRATOR));

    assert.ok(
      code.includes('const roundDemand ='),
      'la demanda por ronda se resuelve en un enunciado propio',
    );
    assert.ok(
      round2DemandDerivesFromProjectedGap(code),
      '🔴 la ronda 2 tiene que descontar lo que la ronda 1 ya aportó',
    );
    // Con demanda presente el límite NO puede volver a ser el config a secas.
    assert.ok(
      !/const requestedResultLimit = config\.maxResultsPerRound;/.test(code),
      'el literal antiguo no puede haber vuelto',
    );
  });

  /**
   * 🔴 EN NEGATIVO — sobre el MISMO texto mutado. Si alguien devuelve la ronda 2
   * al objetivo/hueco original, o desconecta el límite de la demanda, el
   * predicado de arriba TIENE que ponerse rojo.
   */
  it('mutación: devolver la ronda 2 al hueco original deja la guarda sin verde', () => {
    const code = stripTsComments(read(ORCHESTRATOR));
    const REAL = 'roundNumber === 1 ? targetEligibleCompanies : await projectedTargetGap()';
    assert.ok(code.includes(REAL), 'el ternario real sigue donde la mutación lo busca');

    // (a) la ronda 2 se reinicia al objetivo ORIGINAL.
    const backToTarget = code.replace(
      REAL,
      'roundNumber === 1 ? targetEligibleCompanies : targetEligibleCompanies',
    );
    assert.notStrictEqual(backToTarget, code, 'la mutación (a) se aplicó de verdad');
    assert.ok(
      !round2DemandDerivesFromProjectedGap(backToTarget),
      'ronda 2 → objetivo original tiene que quedar en rojo',
    );

    // (b) la ronda 2 se reinicia al hueco INICIAL de la capa gratuita.
    const backToInitialGap = code.replace(
      REAL,
      'roundNumber === 1 ? targetEligibleCompanies : (remainingTargetApplied ?? 0)',
    );
    assert.notStrictEqual(backToInitialGap, code, 'la mutación (b) se aplicó de verdad');
    assert.ok(
      !round2DemandDerivesFromProjectedGap(backToInitialGap),
      'ronda 2 → hueco inicial tiene que quedar en rojo',
    );

    // (c) el límite deja de alimentarse de la demanda por ronda.
    const unwired = code.replace(
      /boundByRemainingTarget\(\s*config\.maxResultsPerRound\s*,\s*roundDemand\s*\)/,
      'config.maxResultsPerRound',
    );
    assert.notStrictEqual(unwired, code, 'la mutación (c) se aplicó de verdad');
    assert.ok(
      !round2DemandDerivesFromProjectedGap(unwired),
      'un límite desconectado de la demanda tiene que quedar en rojo',
    );

    // 🔴 Y en POSITIVO sobre una forma distinta pero equivalente: el predicado no
    // está congelando el formato, está exigiendo el origen del número.
    const reshaped = code.replace(
      REAL,
      'roundNumber === 1 ? targetEligibleCompanies : Math.max(0, await projectedTargetGap())',
    );
    assert.ok(
      round2DemandDerivesFromProjectedGap(reshaped),
      'cualquier forma que derive del hueco proyectado sigue siendo válida',
    );
  });

  /**
   * 🔴 EN NEGATIVO — sobre una traza MUTADA. La aserción de acotación que usa la
   * suite de comportamiento tiene que fallar si la ronda 2 se reinicia.
   */
  it('mutación: una traza con la ronda 2 reiniciada rompe la aserción de acotación', () => {
    const original = 3;
    const assertBounded = (
      calls: readonly { roundNumber: number; requestedResultLimit: number }[],
      remainingAfterRound1: number,
    ): void => {
      for (const call of calls) {
        const ceiling = call.roundNumber === 1 ? original : remainingAfterRound1;
        assert.ok(
          call.requestedResultLimit <= ceiling,
          `ronda ${call.roundNumber} pidió ${call.requestedResultLimit} > ${ceiling}`,
        );
      }
    };

    // Traza correcta: la ronda 1 aportó 2, así que la 2 pide como mucho 1.
    assertBounded(
      [
        { roundNumber: 1, requestedResultLimit: 3 },
        { roundNumber: 2, requestedResultLimit: 1 },
      ],
      1,
    );

    // Traza MUTADA: la ronda 2 se reinicia al hueco original.
    assert.throws(() =>
      assertBounded(
        [
          { roundNumber: 1, requestedResultLimit: 3 },
          { roundNumber: 2, requestedResultLimit: 3 },
        ],
        1,
      ),
    );
  });
});

// ─── MUTACIÓN 3 · lo escrito ahora contado como conocimiento previo ───────────

describe('MUTACIÓN 3 · las escrituras de ESTA página cuentan como aciertos previos', () => {
  const organization = (suffix: string): NormalizedApolloOrganization =>
    ({
      providerReference: { providerOrganizationId: `org_${suffix}` },
      primaryDomain: `empresa-${suffix}.com`,
    }) as unknown as NormalizedApolloOrganization;

  it('el snapshot se captura UNA vez y el ledger no lo vuelve a tocar', () => {
    const code = stripTsComments(read(PROVIDER_SEEN));
    const factory = code.slice(code.indexOf('export function createApolloProviderSeenLedger'));

    assert.ok(
      factory.includes('const priorMemory = prior.available ? prior.memory : null;'),
      'el snapshot es una constante local',
    );
    // 🔴 El ledger no puede añadir nada a la memoria previa: sólo consultarla.
    for (const forbidden of [
      'priorMemory.providerEntityIds.add',
      'priorMemory.normalizedDomains.add',
      'buildProviderSeenMemory(',
    ]) {
      assert.ok(!factory.includes(forbidden), `el snapshot es inmutable (${forbidden})`);
    }
  });

  it('el acierto se cuenta ANTES de que la página se escriba', () => {
    const code = stripTsComments(read(PROVIDER_SEEN));
    const hit = code.indexOf('isProviderSeenKnown(priorMemory, observation)');
    const write = code.indexOf('export async function recordApolloProviderSeenPage');
    const observe = code.indexOf('const observed = ledger.observePage(organizations);');
    const record = code.indexOf('await deps.record({');

    assert.ok(hit > 0 && write > 0 && observe > 0 && record > 0);
    // El conteo vive en `observePage`, y `observePage` corre antes de `deps.record`.
    assert.ok(observe < record, 'observar (y contar) ocurre ANTES de escribir');
  });

  /** 🔴 EN NEGATIVO — con la mutación, el acierto aparece donde no debía. */
  it('mutación: sembrar el snapshot con lo de la página 1 produce un acierto falso', () => {
    const pagina1 = [organization('a')];
    const pagina2 = [organization('b')];

    // Comportamiento CORRECTO: snapshot vacío ⇒ 0 aciertos en las dos páginas.
    const correcto = createApolloProviderSeenLedger({
      available: true,
      memory: buildProviderSeenMemory([]),
    });
    correcto.observePage(pagina1);
    correcto.observePage(pagina2);
    assert.equal(correcto.summary().priorSeenHits, 0);

    // MUTACIÓN: el snapshot incluye lo que la página 1 acaba de escribir.
    const mutado = createApolloProviderSeenLedger({
      available: true,
      memory: buildProviderSeenMemory(
        collectProviderSeenObservations('apollo', [
          { providerEntityId: 'org_a', domain: 'empresa-a.com' },
        ]).observations,
      ),
    });
    mutado.observePage(pagina1);
    mutado.observePage(pagina2);
    assert.equal(
      mutado.summary().priorSeenHits,
      1,
      'la mutación se detecta: un acierto que la corrida correcta no tiene',
    );
  });
});

// ─── MUTACIÓN 4 · un fallo de carga convertido en 0 aciertos ──────────────────

describe('MUTACIÓN 4 · el fallo de carga se convierte en 0 aciertos', () => {
  it('sin snapshot el contador NACE null y no se puede incrementar', () => {
    const ledger = createApolloProviderSeenLedger({
      available: false,
      unavailableReason: 'provider_seen_memory_read_failed',
    });
    ledger.observePage([
      {
        providerReference: { providerOrganizationId: 'org_a' },
        primaryDomain: 'empresa-a.com',
      } as unknown as NormalizedApolloOrganization,
    ]);

    const summary = ledger.summary();
    assert.equal(summary.priorSeenHits, null, '🔴 nunca 0 sin memoria');
    assert.equal(summary.priorMemoryAvailable, false);
    assert.equal(summary.priorMemoryUnavailableReason, 'provider_seen_memory_read_failed');
    // Y la observación SÍ ocurrió: la ausencia es de la MEDICIÓN, no del registro.
    assert.equal(summary.uniqueIdentities, 1);
  });

  it('el valor por defecto tiene motivo propio, no un null mudo', () => {
    const ledger = createApolloProviderSeenLedger();
    assert.equal(ledger.summary().priorSeenHits, null);
    assert.equal(
      ledger.summary().priorMemoryUnavailableReason,
      APOLLO_PRIOR_MEMORY_NOT_PROVIDED,
    );
  });

  it('ni el ledger ni el embudo pueden degradar el null con un `?? 0`', () => {
    for (const rel of [PROVIDER_SEEN, 'src/server/agents/prospecting-toolkit/apollo-benchmark-funnel.ts']) {
      const code = stripTsComments(read(rel));
      for (const forbidden of ['priorSeenHits ?? 0', 'priorSeenHits || 0', 'providerSeenHit ?? 0']) {
        assert.ok(!code.includes(forbidden), `${rel}: un null no puede degradarse a 0 (${forbidden})`);
      }
    }
  });

  it('la capa que decide la disponibilidad lee `readOutcome`, no `loaded`', () => {
    const code = stripTsComments(read(WIZARD_ACTIONS));
    const block = code.slice(code.indexOf('const apolloPriorProviderSeen'));

    assert.ok(
      block.includes("providerSeenLoad.readOutcome === 'succeeded'"),
      '🔴 `loaded` fusiona «vacío» con «fallido»; `readOutcome` los separa',
    );
    assert.ok(
      !/apolloPriorProviderSeen[\s\S]{0,400}providerSeenLoad\.loaded/.test(block),
      'no puede volver a decidirse con `loaded`',
    );
  });
});

// ─── MUTACIÓN 5 · exclusiones de Apollo encendidas ────────────────────────────

describe('MUTACIÓN 5 · las exclusiones de Apollo se encienden', () => {
  it('§ 10 — `APOLLO_EXCLUSION_CAPABILITY` sigue TODA en false', () => {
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

  it('nada de la memoria viaja en el body que sale hacia Apollo', () => {
    for (const rel of [PROVIDER, PAGINATED, ORCHESTRATOR]) {
      const code = stripTsComments(read(rel));
      for (const forbidden of [
        'excludeIds',
        'excludeDomains',
        'exclude_ids',
        'exclude_domains',
        'organization_not_ids',
        'q_organization_not_domains',
      ]) {
        assert.ok(!code.includes(forbidden), `${rel} no puede excluir en el proveedor (${forbidden})`);
      }
    }
  });

  it('el snapshot llega al ledger, NO al constructor del request efectivo', () => {
    const code = stripTsComments(
      read('src/server/agents/prospecting-toolkit/apollo-two-round/production-runner.server.ts'),
    );
    const build = code.slice(
      code.indexOf('const effective = buildApolloOrganizationsEffectiveRequest({'),
      code.indexOf('return { searchInput, searchOptions, effective };'),
    );
    assert.ok(build.length > 0, 'el constructor del request efectivo existe');
    assert.ok(
      !build.includes('priorProviderSeen'),
      '🔴 el body efectivo —y su huella— no pueden depender de la memoria',
    );
  });
});

// ─── MUTACIÓN 6 · la reserva reducida desde el hueco ──────────────────────────

describe('MUTACIÓN 6 · la reserva financiera se deriva del hueco residual', () => {
  it('§ 5 — el estimador canónico sólo recibe el PROVEEDOR', () => {
    const code = stripTsComments(read(WIZARD_BUDGET));
    const fn = code.slice(code.indexOf('export function estimateCreditsForProvider'));
    const signature = fn.slice(0, fn.indexOf('{'));

    assert.ok(
      /\(provider: WizardDiscoveryProviderKey\): number/.test(signature),
      `la firma no puede ganar un parámetro de demanda: ${signature.trim()}`,
    );
    for (const forbidden of ['remainingTarget', 'residualGap', 'resultDemand', 'targetEligible']) {
      assert.ok(!code.includes(forbidden), `el estimador no puede ver la demanda (${forbidden})`);
    }
  });

  it('§ 16 — el peor caso de dos rondas no depende del objetivo ni del hueco', () => {
    const code = stripTsComments(read(TWO_ROUND_BUDGET));
    // 🔴 El corte del bloque NO puede anclarse en un comentario: `stripTsComments`
    // ya los quitó, así que `indexOf` devolvería -1 y el `slice` se comería el
    // archivo entero — una guarda que mira de más es tan inútil como una que mira
    // de menos. Se corta en el cierre de la propia función.
    const start = code.indexOf('export function estimateApolloTwoRoundBudget');
    assert.ok(start > 0, 'la función existe');
    const end = code.indexOf('\n}', start);
    assert.ok(end > start, 'la función cierra');
    const fn = code.slice(start, end);

    // AGENT1-APOLLO-NET-NEW-PAGINATION-LIVE-WIRING — el techo de Search por
    // ronda dejó de ser `config.maxResultsPerRound` (organizaciones pedidas) y
    // pasó a ser `WIZARD_APOLLO_MAX_PAGES_HARD_CAP` (páginas): Apollo cobra por
    // página no vacía, no por organización pedida, así que anclar la reserva al
    // volumen pedido sobre-reservaba o sub-declaraba el techo real. El ancla
    // sigue siendo una CONSTANTE por ronda, nunca la demanda — eso es lo que
    // esta guarda protege — sólo cambió CUÁL constante.
    assert.ok(
      fn.includes('WIZARD_APOLLO_MAX_PAGES_HARD_CAP'),
      'se deriva del techo de páginas por ronda',
    );
    assert.ok(fn.includes('config.maxRounds'), 'y del número de rondas');
    for (const forbidden of ['targetEligibleCompanies', 'remainingTarget', 'residualGap']) {
      assert.ok(
        !fn.includes(forbidden),
        `🔴 el techo financiero no puede encogerse por la demanda (${forbidden})`,
      );
    }
  });

  it('la reserva del wizard se pide con el proveedor y NADA más', () => {
    const code = stripTsComments(read(WIZARD_ACTIONS));

    assert.ok(
      code.includes('const requestedCredits = estimateCreditsForProvider(discoveryProvider);'),
      'la reserva sale de la autoridad canónica, con un solo argumento',
    );
    const reserva = code.slice(
      code.indexOf('const budgetResult = await deps.reserveBudget({'),
      code.indexOf('if (budgetResult.status ===') ,
    );
    assert.ok(reserva.includes('requestedCredits'), 'se reserva la estimación');
    for (const forbidden of ['remainingTarget', 'resultDemand', 'residualGap']) {
      assert.ok(!reserva.includes(forbidden), `la reserva no ve la demanda (${forbidden})`);
    }
  });

  it('el orquestador NUNCA muta el `config` que alimenta al peor caso', () => {
    const code = stripTsComments(read(ORCHESTRATOR));
    // 🔴 Con `=` a secas, `config.maxRounds === 1` daría un falso positivo. La
    // asignación es un `=` que NO va seguido de otro `=`.
    for (const field of ['targetEligibleCompanies', 'maxResultsPerRound', 'maxRounds']) {
      const assignment = new RegExp(`config\\.${field}\\s*=[^=]`);
      assert.ok(!assignment.test(code), `el config es de sólo lectura aquí (${field})`);
    }
    assert.ok(!/\bconfig\s*=\s*\{/.test(code), 'el config no se reconstruye');
  });

  /** 🔴 EN NEGATIVO — la guarda de la firma detecta el parámetro añadido. */
  it('mutación: darle un parámetro de demanda al estimador rompe la guarda', () => {
    const mutated =
      'export function estimateCreditsForProvider(provider: WizardDiscoveryProviderKey, remainingTarget: number): number {';
    const signature = mutated.slice(0, mutated.indexOf('{'));
    assert.ok(!/\(provider: WizardDiscoveryProviderKey\): number/.test(signature));
  });
});

// ─── § 19 · alcance: nada de esto cuesta dinero ni cambia el despliegue ───────

describe('CUT-2 § 19 · sin flags, sin migraciones, sin llamadas de pago', () => {
  const TOUCHED = [
    DEMAND,
    ORCHESTRATOR,
    PROVIDER,
    PAGINATED,
    PROVIDER_SEEN,
    WIZARD_APOLLO,
    'src/server/agents/prospecting-toolkit/apollo-two-round/production-runner.server.ts',
    'src/server/agents/prospecting-toolkit/apollo-benchmark-funnel.ts',
    'src/modules/prospect-batches/provider-seen/provider-seen-telemetry.ts',
  ];

  it('ningún flag nuevo', () => {
    for (const rel of TOUCHED) {
      const code = stripTsComments(read(rel));
      for (const forbidden of [
        'ENABLE_APOLLO_RESIDUAL',
        'ENABLE_RESIDUAL_GAP',
        'ENABLE_APOLLO_BENCHMARK',
        'ENABLE_APOLLO_PROVIDER_SEEN',
      ]) {
        assert.ok(!code.includes(forbidden), `${rel} introduce un flag nuevo (${forbidden})`);
      }
    }
  });

  it('ninguna migración nueva', () => {
    const migrations = readdirSync(path.join(ROOT, 'supabase/migrations')).filter((f) =>
      f.endsWith('.sql'),
    );
    assert.deepEqual(
      migrations.filter((f) => f.toLowerCase().includes('provider_seen')),
      ['123_provider_seen_entities.sql'],
    );
    // La 124 la tomó AGENT2A-CROSS-PROVIDER-PHONE-IDENTITY-RESOLUTION-1 (Agente 2A,
    // teléfono). Este corte sigue sin aportar ninguna: se comprueba por número libre y
    // por AUTORÍA, porque un número ocupado por otro hito no es una infracción de este.
    // La 125 la toma BR-SOURCE CUT A.1 (reconciliación GENÉRICA de `record_identity_key`
    // sobre `source_company_snapshots`, fuentes NO brasileñas; AUTORADA y NO APLICADA). La
    // 126 la toma AGENT1-CUT3B4-BATCH-IDENTITY-ATOMICITY (vallado optimista de la admisión
    // por identidad de LOTE; añade `prospect_batches.identity_epoch` y dos funciones sobre
    // `prospect_batches`/`prospect_candidates`; AUTORADA y NO APLICADA), que reclamó ese
    // número de forma independiente mientras la reconciliación de BR-SOURCE CUT A.1 seguía
    // en revisión. La 127 la toma BR-SOURCE-FUNCTIONAL-CUT-A (identidad MENSUAL del snapshot
    // de Receita, RENUMERADA DOS VECES — 125→126→127 — para no colisionar con ninguna de las
    // dos anteriores; AUTORADA y NO APLICADA). El siguiente número libre es la 128, y la
    // AUTORÍA se barre ahora sobre 124, 125, 126 y 127: es la comprobación que de verdad
    // protege este corte.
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
    // una empresa descartada, para "Descartadas" de Prospectos (issue #389). El proxy «el
    // siguiente número está libre» se mueve por tanto de la 138 a la 139, y el barrido de
    // AUTORÍA se ENSANCHA de catorce números a quince para incluir la 138. Otra vez más fuerte
    // que antes, no meramente desplazada.
    // 🔴 AGENT1-APOLLO-ROUND-EXECUTION-TIME-BUDGET reclamó después la 139: la cola DURABLE de
    // continuaciones de ronda (`apollo_round_continuation_jobs` + su reclamo atómico), para que
    // una ronda que se queda sin tiempo de ejecución termine sola en vez de esperar a que
    // alguien la reanude a mano. El proxy «el siguiente número está libre» se mueve por tanto
    // de la 139 a la 140, y el barrido de AUTORÍA —lo único que de verdad protege este corte—
    // se ENSANCHA para incluir la 139. Otra vez más fuerte que antes, no meramente desplazada:
    // un número libre nunca demostró nada.
    // 🔴 AGENT1-GLOBAL-COMPANY-IDENTITY-CLAIMS-1 reclamó después la 140: el reclamo global de
    // identidad de empresa (`agent1_company_identity_claims`) que cierra la carrera de
    // dos-vendedores-misma-empresa a escala de TODA la cuenta, no sólo dentro de un lote. El
    // proxy «el siguiente número está libre» se mueve por tanto de la 140 a la 141, y el
    // barrido de AUTORÍA se ENSANCHA para incluir la 140. Otra vez más fuerte que antes, no
    // meramente desplazada.
    // 🔴 SOURCES-US-EIN-BY-NAME-1 reclamó después la 141: sólo amplía el CHECK de
    // `tax_identifier_type` en `accounts` y `prospect_candidates` con 'EIN' y 'NIF'. AUTORADA y
    // NO APLICADA. El proxy «el siguiente número está libre» se mueve por tanto de la 141 a la
    // 142, y el barrido de AUTORÍA se ENSANCHA para incluir la 141.
    // 🔴 AGENT1-COMPANY-BANK reclamó después la 142: el banco de empresas (tabla aparte
    // `agent1_company_bank`, sólo service_role; no es de teléfono, ni del catálogo, ni de BR, ni
    // de CUT3B4). AUTORADA y NO APLICADA. El proxy «el siguiente número está libre» se mueve por
    // tanto de la 142 a la 143, y el barrido de AUTORÍA se ENSANCHA para incluir la 142.
    // 🔴 AGENT1-RUN-LIVE-PROGRESS-1 reclamó después la 143: el progreso en vivo de una corrida del
    // Agente 1 para el chat (tabla aparte `agent1_run_progress`; escribe service_role y cada
    // usuario autenticado lee sólo su propia fila); no es de teléfono, ni del catálogo, ni de BR,
    // ni de CUT3B4. AUTORADA y NO APLICADA. El proxy «el siguiente número está libre» se mueve por
    // tanto de la 143 a la 144, y el barrido de AUTORÍA se ENSANCHA para incluir la 143.
    // 🔴 AGENT1-PARALLEL-RUNS-PHASE2-1 reclamó después la 144: varias ejecuciones activas por
    // usuario en la reserva del piloto (índice no único + paso 9 de `try_reserve_wizard_credits`
    // que lee `max_active_executions_per_user`; ninguna fila de datos). No es de teléfono, ni del
    // catálogo, ni de BR, ni de CUT3B4. AUTORADA y NO APLICADA. El proxy «el siguiente número está
    // libre» se mueve por tanto de la 144 a la 145, y el barrido de AUTORÍA se ENSANCHA para
    // incluir la 144.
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
    // contactos, presupuesto ni HubSpot). No es de este corte; la ventana sube a la 159, y el barrido
    // de AUTORÍA se ENSANCHA para incluir la 158.
    // SALES-QUOTE-3 declara la 170 (cotizaciones y aprobadores del cotizador de Ventas: dos tablas nuevas, sólo service_role; sin teléfonos, contactos, presupuesto ni HubSpot). NO APLICADA. No es de este corte; la ventana sube a la 171.
    assert.equal(migrations.filter((f) => f.startsWith('177')).length, 0);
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

  it('el módulo de demanda es PURO: sin env, sin reloj, sin red, sin DB', () => {
    const code = stripTsComments(read(DEMAND));
    for (const forbidden of [
      'process.env',
      'fetch(',
      'Date.now',
      'new Date',
      'supabase',
      'createClient',
    ]) {
      assert.ok(!code.includes(forbidden), `el contrato de demanda es puro (${forbidden})`);
    }
  });

  it('la memoria previa no puede volver a pagar: el módulo Apollo sigue sin transporte', () => {
    const code = stripTsComments(read(PROVIDER_SEEN));
    for (const forbidden of ['fetch(', 'axios', 'getApolloApiKey', 'apollo-client']) {
      assert.ok(!code.includes(forbidden), `recordar y contar no pueden pagar (${forbidden})`);
    }
  });
});
