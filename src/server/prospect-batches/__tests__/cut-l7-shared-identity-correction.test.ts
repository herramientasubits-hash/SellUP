/**
 * AGENT1-LUSHA-CUT-L7-SHARED-IDENTITY-CORRECTION — el NOMBRE es evidencia
 * DÉBIL de identidad de empresa, en TODOS los consumidores a la vez.
 *
 * ── El defecto que cierra ────────────────────────────────────────────────────
 *
 * `sellup-duplicate-checker` y `hubspot-duplicate-checker` ponen la MISMA
 * etiqueta —`existing_in_sellup` / `existing_in_hubspot`— a dos cosas que no se
 * parecen: un dominio o un identificador fiscal exactos, y un NOMBRE
 * normalizado. Todos sus consumidores leían `status` a secas, así que un
 * homónimo —«Servicios Integrales S.A.S.» existe decenas de veces en Colombia
 * con NITs y dominios distintos— descartaba EN SILENCIO una empresa
 * potencialmente distinta:
 *
 *   · pre-pago gratuito: la marcaba `sellup_known`, no entraba al lote, el hueco
 *     residual NO bajaba y el proveedor de PAGO recibía un objetivo más grande.
 *     El falso positivo no ahorraba dinero: lo GASTABA;
 *   · Lusha post-pago: la marcaba `exact_duplicate`, la sacaba de revisión —ya
 *     pagada— y el objetivo no se reducía, así que podía comprarse otra página;
 *   · guarda de candidatos activos: `same_inferred_identity` (igualdad de nombre
 *     inferido normalizado) saltaba DURO, sin dejar rastro para el revisor.
 *
 * ── Lo que esta suite defiende, dicho como defecto ───────────────────────────
 *
 *   * que `sellup 88` (nombre + país) vuelva a ser identidad fuerte (M1);
 *   * que `hubspot 82` (nombre normalizado, SIN país) vuelva a serlo (M2);
 *   * que dos dominios presentes y DISTINTOS se fusionen por nombre (M3);
 *   * que un nombre sin dominio se declare `exact_duplicate` (M4);
 *   * que el pre-pago vuelva a marcar `sellup_known` por nombre (M5);
 *   * que Lusha vuelva a marcar `exact_duplicate` por nombre (M6);
 *   * que `same_inferred_identity` vuelva a ser un salto duro (M7);
 *   * que la semántica de nombre de Apollo cambie (M8);
 *   * que el MISMO dominio deje de ser duplicado duro (M9);
 *   * que la identidad FISCAL fuerte deje de ser duplicado duro (M10);
 *   * que el id de proveedor se promueva a identidad global fuerte (M11);
 *   * que la supresión por dominio conocido de CUT-L1 se debilite (M12);
 *   * que reaparezca la confianza INVENTADA 90 de HubSpot en el fixture de
 *     paridad —producción emite 92, nunca 90 (M13);
 *   * que la suite salga del check obligatorio (M14).
 *
 * 🔴 Lo que esta suite NO afirma: que Lusha sea seguro de activar; que el
 * preview pagado se haya reactivado —sigue incapacitado—; ni que ninguna
 * migración se haya aplicado. CUT-L7 no añade migración: el techo lo movió
 * AGENT1-WIZARD-BUDGET-ADMIN-F1B a la 137, y § 40 lo comprueba por AUTORÍA.
 *
 * 🔴 Deuda REGISTRADA y NO tocada aquí: la búsqueda de identificador fiscal
 * desnudo de `sellup-duplicate-checker` NO está acotada por país
 * (`ilike('tax_identifier', …)` sin `country_code`). Es un corte aparte
 * —AGENT1-SHARED-FISCAL-IDENTITY-COUNTRY-SCOPE—; mezclarlo con la corrección de
 * identidad por nombre habría cambiado dos ejes a la vez.
 *
 * Pura y offline: dobles locales, sin red, sin Supabase, sin Lusha, sin Apollo.
 * 0 créditos.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  classifyDuplicateIdentityEvidence,
  hasStrongIdentityDuplicateMatch,
  findStrongIdentityDuplicateMatch,
  findWeakIdentityDuplicateMatch,
  hasContradictoryDomains,
  normalizeIdentityDomain,
  isStrongActiveGuardReason,
  isWeakActiveGuardReason,
  STRONG_ACTIVE_GUARD_REASONS,
  WEAK_ACTIVE_GUARD_REASONS,
} from '@/server/agents/prospecting-toolkit/strong-identity-duplicate-match';
import type {
  DuplicateCheckInput,
  DuplicateCheckResult,
  DuplicateMatch,
} from '@/server/agents/prospecting-toolkit/types';
import {
  checkActiveCandidateDuplicate,
  type ActiveCandidateRecord,
} from '@/server/agents/prospecting-toolkit/active-candidate-identity-guard';
import {
  resolveLushaCandidateDuplicateState,
  isUsefulLushaResolution,
  isStrongActiveGuardMatch,
} from '../lusha-pending-review';
import { runCountrySourcePrePaidDiscovery } from '../country-source-discovery/run-country-source-prepaid-discovery';
import type {
  CountrySourceAdapter,
  CountrySourceCompany,
} from '../country-source-discovery/country-source-types';
import { buildPrePaidNoveltyContext } from '@/modules/prospect-batches/prepaid-novelty/prepaid-novelty-context';
import { readDuplicateVerdict } from '@/server/agents/prospecting-toolkit/apollo-two-round/production-runner.server';
import {
  evaluateCandidateIdentity,
  createBatchIdentityRegistry,
  acceptIdentity,
} from '@/server/agents/prospecting-toolkit/batch-identity-registry';
import type { CompanyIdentityEvidence } from '@/server/agents/prospecting-toolkit/company-identity-evidence';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');
const read = (rel: string) => readFileSync(join(repoRoot, rel), 'utf8');

/**
 * 🔴 Toda guarda estática de esta suite lee el CÓDIGO, no la prosa. Sin esto, un
 * comentario que NOMBRA lo prohibido —«sin Supabase», «ya no emitimos
 * `confidence: 100`»— reprobaría la guarda por CITARLO. Nombrar no es hacer.
 */
function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
}
const readCode = (rel: string) => stripComments(read(rel));

// ─── Fábricas con confianzas REALES de producción ─────────────────────────────
//
// 🔴 Ningún valor inventado. Cada número de aquí abajo se contrasta contra el
// código de los checkers en la prueba «las confianzas son las de PRODUCCIÓN».

function match(over: Partial<DuplicateMatch> & Pick<DuplicateMatch, 'source' | 'confidence'>): DuplicateMatch {
  return {
    status: 'existing_in_sellup',
    reason: 'synthetic',
    ...over,
  } as DuplicateMatch;
}

/** sellup 95 — dominio exacto. FUERTE. */
const sellupDomain = (domain = 'acme.com') =>
  match({ source: 'sellup', status: 'existing_in_sellup', confidence: 95, matchedId: 'a1', matchedDomain: domain, matchedName: 'Acme', reason: `Dominio exacto coincide: ${domain}` });

/** sellup 92 — identificador fiscal exacto. FUERTE. */
const sellupTax = () =>
  match({ source: 'sellup', status: 'existing_in_sellup', confidence: 92, matchedId: 'a2', matchedName: 'Otra Razon Social', matchedDomain: 'otro-dominio.com', reason: 'Identificador fiscal exacto coincide' });

/** sellup 88 — normalized_name + país. DÉBIL. */
const sellupNameCountry = (matchedDomain: string | null = null) =>
  match({ source: 'sellup', status: 'existing_in_sellup', confidence: 88, matchedId: 'a3', matchedDomain, matchedName: 'Servicios Integrales S.A.S.', reason: 'Nombre normalizado exacto coincide + país CO' });

/** sellup 65 — contenido de nombre. DÉBIL. */
const sellupNameContains = () =>
  match({ source: 'sellup', status: 'possible_duplicate', confidence: 65, matchedId: 'a4', matchedName: 'Servicios Integrales', reason: 'Nombre similar por contenido' });

/** hubspot 95 — identificador fiscal OFICIAL exacto. FUERTE. */
const hubspotTax = () =>
  match({ source: 'hubspot', status: 'existing_in_hubspot', confidence: 95, matchedId: 'h1', matchedName: 'Otra Razon Social', reason: 'Identificador fiscal exacto coincide en HubSpot' });

/** hubspot 92 — dominio exacto. FUERTE. */
const hubspotDomain = (domain = 'acme.com') =>
  match({ source: 'hubspot', status: 'existing_in_hubspot', confidence: 92, matchedId: 'h2', matchedDomain: domain, matchedName: 'Acme', reason: `Dominio exacto coincide en HubSpot: ${domain}` });

/** hubspot 85 — NIT CANDIDATO (requires_human_review). DÉBIL. */
const hubspotTaxCandidate = () =>
  match({ source: 'hubspot', status: 'possible_duplicate', confidence: 85, matchedId: 'h3', matchedName: 'Quiza La Misma', reason: 'Coincidencia por NIT candidato en HubSpot' });

/** hubspot 82 — nombre normalizado, SIN comparar país. DÉBIL. */
const hubspotName = (matchedDomain: string | null = null) =>
  match({ source: 'hubspot', status: 'existing_in_hubspot', confidence: 82, matchedId: 'h4', matchedDomain, matchedName: 'Servicios Integrales SAS', reason: 'Nombre normalizado exacto coincide en HubSpot' });

/** hubspot 65 / 50 — contenido de nombre / hit débil. DÉBIL. */
const hubspotNameContains = () =>
  match({ source: 'hubspot', status: 'possible_duplicate', confidence: 65, matchedId: 'h5', matchedName: 'Servicios', reason: 'Nombre similar por contenido en HubSpot' });
const hubspotWeakHit = () =>
  match({ source: 'hubspot', status: 'possible_duplicate', confidence: 50, matchedId: 'h6', matchedName: 'Algo', reason: 'similitud baja' });

function result(matches: DuplicateMatch[], input: Partial<DuplicateCheckInput> = {}): DuplicateCheckResult {
  return {
    status: 'new_candidate',
    confidence: 0,
    input: { name: 'Servicios Integrales S.A.S.', countryCode: 'CO', ...input } as DuplicateCheckInput,
    matches,
    summary: 'synthetic',
    checkedSources: ['sellup', 'hubspot'],
  };
}

const NO_GUARD = {
  matched: false as const,
  reason: null,
  matchedCandidateId: null,
  matchedDomain: null,
  matchedName: null,
};

// ══════════════════════════════════════════════════════════════════════════════
describe('CUT-L7 § 30 — matriz del lector COMPARTIDO', () => {
  it('ID-1 · sellup 95 (dominio exacto) es FUERTE', () => {
    const e = classifyDuplicateIdentityEvidence(sellupDomain());
    assert.equal(e.strength, 'strong');
    assert.equal(e.axis, 'exact_domain');
  });

  it('ID-2 · sellup 92 (identificador fiscal exacto) es FUERTE', () => {
    const e = classifyDuplicateIdentityEvidence(sellupTax());
    assert.equal(e.strength, 'strong');
    assert.equal(e.axis, 'exact_fiscal_identity');
  });

  it('M1 · ID-3 · sellup 88 (nombre + país) NO es fuerte', () => {
    const e = classifyDuplicateIdentityEvidence(sellupNameCountry());
    assert.equal(e.strength, 'weak');
    assert.equal(e.axis, 'normalized_name');
    assert.equal(hasStrongIdentityDuplicateMatch([sellupNameCountry()], 'sellup'), false);
  });

  it('ID-4 · hubspot 92 (dominio exacto) y hubspot 95 (fiscal oficial) son FUERTES', () => {
    assert.equal(classifyDuplicateIdentityEvidence(hubspotDomain()).strength, 'strong');
    assert.equal(classifyDuplicateIdentityEvidence(hubspotDomain()).axis, 'exact_domain');
    // 🔴 95 NO estaba en la lista del lector de Apollo, que sólo admitía [92]. Es
    // el MISMO eje que `sellup 92` y la política lo nombra fuerte.
    assert.equal(classifyDuplicateIdentityEvidence(hubspotTax()).strength, 'strong');
    assert.equal(classifyDuplicateIdentityEvidence(hubspotTax()).axis, 'exact_fiscal_identity');
  });

  it('M2 · ID-5 · hubspot 82 (nombre normalizado, sin país) NO es fuerte', () => {
    const e = classifyDuplicateIdentityEvidence(hubspotName());
    assert.equal(e.strength, 'weak');
    assert.equal(e.axis, 'normalized_name');
    assert.equal(hasStrongIdentityDuplicateMatch([hubspotName()], 'hubspot'), false);
  });

  it('ID-6 · hubspot 65 y 50 NO son fuertes; hubspot 85 (NIT CANDIDATO) tampoco', () => {
    assert.equal(classifyDuplicateIdentityEvidence(hubspotNameContains()).strength, 'weak');
    assert.equal(classifyDuplicateIdentityEvidence(hubspotWeakHit()).strength, 'weak');
    // El NIT candidato es una INFERENCIA que el propio checker marca
    // `requires_human_review`. Tratarlo como identidad fuerte convertiría una
    // suposición en una supresión.
    const e = classifyDuplicateIdentityEvidence(hubspotTaxCandidate());
    assert.equal(e.strength, 'weak');
    assert.equal(e.axis, 'candidate_fiscal_identity');
    assert.equal(e.softReason, 'candidate_fiscal_only');
  });

  it('sellup 65 (contenido de nombre) NO es fuerte', () => {
    assert.equal(classifyDuplicateIdentityEvidence(sellupNameContains()).strength, 'weak');
  });

  it('los buscadores devuelven la COINCIDENCIA, no un booleano: la evidencia no se pierde', () => {
    // Mezcla real: un eje fuerte y uno débil de la misma fuente.
    const matches = [sellupNameCountry('vieja.com'), sellupDomain('acme.com')];
    const strong = findStrongIdentityDuplicateMatch(matches, 'sellup', { candidateDomain: 'acme.com' });
    assert.equal(strong?.confidence, 95);
    assert.equal(strong?.matchedId, 'a1');
    const weak = findWeakIdentityDuplicateMatch(matches, 'sellup', { candidateDomain: 'acme.com' });
    assert.equal(weak?.confidence, 88);
    assert.equal(weak?.matchedName, 'Servicios Integrales S.A.S.');
    // Sin eje fuerte, el buscador fuerte devuelve null y el débil sigue trayendo evidencia.
    assert.equal(findStrongIdentityDuplicateMatch([sellupNameCountry()], 'sellup'), null);
    assert.equal(findWeakIdentityDuplicateMatch([sellupNameCountry()], 'sellup')?.confidence, 88);
  });

  it('fail-closed hacia la REVISIÓN: una confianza DESCONOCIDA es débil, jamás fuerte', () => {
    const weird = match({ source: 'sellup', status: 'existing_in_sellup', confidence: 100, reason: 'eje inventado' });
    const e = classifyDuplicateIdentityEvidence(weird);
    assert.equal(e.strength, 'weak');
    assert.equal(e.axis, 'unclassified');
    assert.equal(e.softReason, 'unclassified_axis');
  });

  it('los estados que NO son evidencia de identidad no pesan en ninguna dirección', () => {
    for (const status of ['insufficient_data', 'new_candidate', 'unchecked', 'error'] as const) {
      const e = classifyDuplicateIdentityEvidence(match({ source: 'sellup', status, confidence: 0 }));
      assert.equal(e.strength, 'none', status);
      assert.equal(e.axis, 'non_identity', status);
    }
  });

  it('🔴 las confianzas del lector son las de PRODUCCIÓN, contrastadas contra los checkers', () => {
    const sellup = read('src/server/agents/prospecting-toolkit/sellup-duplicate-checker.ts');
    const hubspot = read('src/server/agents/prospecting-toolkit/hubspot-duplicate-checker.ts');
    // Cada confianza que el lector clasifica EXISTE en el checker de su fuente.
    for (const c of [95, 92, 88, 65]) {
      assert.match(sellup, new RegExp(`confidence:\\s*${c}\\b`), `sellup ${c}`);
    }
    for (const c of [95, 92, 85, 82, 65, 50]) {
      assert.match(hubspot, new RegExp(`confidence:\\s*${c}\\b`), `hubspot ${c}`);
    }
    // Y a la inversa: ninguna confianza emitida por un checker se queda sin
    // clasificar en silencio. Si un checker añade un eje, esta prueba lo caza.
    //
    // 🔴 Sólo se leen las confianzas de un `DuplicateMatch` REAL —las que van
    // pegadas a un `source:` + `status:`—. Las de `resolveSellUpStatus` /
    // `resolveHubSpotStatus` (`new_candidate`, 85/80) no son ejes de
    // coincidencia: son el veredicto agregado, y confundirlas obligaría al
    // lector a clasificar un número que ningún match lleva encima.
    const emitted = (src: string) =>
      [...src.matchAll(/source: '(?:sellup|hubspot)',\s*\n\s*status: '[a-z_]+',\s*\n\s*confidence: (\d+)/g)]
        .map((m) => Number(m[1]))
        .filter((n) => n > 0);
    const sellupKnown = new Set([95, 92, 88, 65]);
    const hubspotKnown = new Set([95, 92, 85, 82, 65, 50]);
    for (const c of emitted(sellup)) assert.ok(sellupKnown.has(c), `sellup emite ${c} sin clasificar`);
    for (const c of emitted(hubspot)) assert.ok(hubspotKnown.has(c), `hubspot emite ${c} sin clasificar`);
  });

  it('🔴 el lector es PURO: sin fetch, sin env, sin Supabase', () => {
    const src = readCode('src/server/agents/prospecting-toolkit/strong-identity-duplicate-match.ts');
    assert.doesNotMatch(src, /\bfetch\s*\(/);
    assert.doesNotMatch(src, /process\.env/);
    assert.doesNotMatch(src, /supabase/i);
  });

  it('§ 4 · hay UN solo lector: el helper Apollo-scoped desapareció', () => {
    assert.throws(() =>
      read('src/server/agents/prospecting-toolkit/apollo-two-round/apollo-strong-identity-duplicate-match.ts'),
    );
    const runner = read('src/server/agents/prospecting-toolkit/apollo-two-round/production-runner.server.ts');
    assert.match(runner, /from '\.\.\/strong-identity-duplicate-match'/);
  });
});

// ══════════════════════════════════════════════════════════════════════════════
describe('CUT-L7 §§ 8, 31 — VETO por dominio contradictorio', () => {
  it('normaliza dominios antes de compararlos', () => {
    assert.equal(normalizeIdentityDomain('HTTPS://WWW.Acme.com/algo?x=1'), 'acme.com');
    assert.equal(normalizeIdentityDomain('   '), null);
    assert.equal(normalizeIdentityDomain(null), null);
  });

  it('la AUSENCIA nunca es contradicción', () => {
    assert.equal(hasContradictoryDomains(null, 'a.com'), false);
    assert.equal(hasContradictoryDomains('a.com', null), false);
    assert.equal(hasContradictoryDomains(null, null), false);
    assert.equal(hasContradictoryDomains('a.com', 'a.com'), false);
    assert.equal(hasContradictoryDomains('a.com', 'b.com'), true);
  });

  it('M3 · ID-7 · mismo nombre + país con dominios DISTINTOS ⇒ débil, con el motivo nombrado', () => {
    const e = classifyDuplicateIdentityEvidence(sellupNameCountry('old-acme.com'), {
      candidateDomain: 'new-acme.com',
    });
    assert.equal(e.strength, 'weak');
    assert.equal(e.softReason, 'domain_contradiction');
    assert.equal(
      hasStrongIdentityDuplicateMatch([sellupNameCountry('old-acme.com')], 'sellup', {
        candidateDomain: 'new-acme.com',
      }),
      false,
    );
  });

  it('M3 · el mismo veto sobre el respaldo por NOMBRE de HubSpot', () => {
    const e = classifyDuplicateIdentityEvidence(hubspotName('old-acme.com'), {
      candidateDomain: 'new-acme.com',
    });
    assert.equal(e.strength, 'weak');
    assert.equal(e.softReason, 'domain_contradiction');
  });

  it('M4 · ID-8 · mismo nombre + país SIN dominio del candidato ⇒ débil por `name_only`', () => {
    const e = classifyDuplicateIdentityEvidence(sellupNameCountry(null), { candidateDomain: null });
    assert.equal(e.strength, 'weak');
    assert.equal(e.softReason, 'name_only');
  });
});

// ══════════════════════════════════════════════════════════════════════════════
describe('CUT-L7 §§ 9, 10, 33 — la identidad FUERTE no se toca', () => {
  it('ID-9 · M9 · mismo dominio con nombre DISTINTO sigue siendo duplicado duro', () => {
    // candidato: ACME Colombia / acme.com — conocida: ACME Holdings / acme.com
    const m = sellupDomain('acme.com');
    m.matchedName = 'ACME Holdings';
    assert.equal(
      hasStrongIdentityDuplicateMatch([m], 'sellup', { candidateDomain: 'acme.com' }),
      true,
    );
    // Y la diferencia de nombre NO debilita el dominio.
    assert.equal(classifyDuplicateIdentityEvidence(m, { candidateDomain: 'acme.com' }).strength, 'strong');
  });

  it('ID-10 · M10 · identidad fiscal válida con nombre y dominio distintos sigue siendo dura', () => {
    assert.equal(
      hasStrongIdentityDuplicateMatch([sellupTax()], 'sellup', { candidateDomain: 'dominio-distinto.com' }),
      true,
    );
    assert.equal(
      hasStrongIdentityDuplicateMatch([hubspotTax()], 'hubspot', { candidateDomain: 'dominio-distinto.com' }),
      true,
    );
  });

  it('🔴 el veto de dominio NO se aplica a los ejes fuertes: sólo a los de NOMBRE', () => {
    // Un identificador fiscal exacto con dominio distinto sigue siendo fuerte:
    // dos dominios no desmienten una identidad legal afirmativa.
    const e = classifyDuplicateIdentityEvidence(sellupTax(), { candidateDomain: 'otro.com' });
    assert.equal(e.strength, 'strong');
    assert.equal(e.softReason, null);
  });

  it('M11 · el id de proveedor NO se promueve a identidad global: sigue con ámbito de LOTE', () => {
    const registry = read('src/server/agents/prospecting-toolkit/batch-identity-registry.ts');
    // TIER 3 compara el id del MISMO proveedor, con el namespace DENTRO de la clave.
    assert.match(registry, /providerEntityKey !== null &&\s*evidence\.providerEntityKey === other\.providerEntityKey/);
    // El lector compartido no sabe nada de ids de proveedor: no puede promoverlos.
    const reader = readCode('src/server/agents/prospecting-toolkit/strong-identity-duplicate-match.ts');
    assert.doesNotMatch(reader, /providerEntityKey/);
    assert.doesNotMatch(reader, /provider_seen/);
  });

  it('§ 24 · el registro de lote —el PRECEDENTE— conserva su semántica', () => {
    const evidence = (over: Partial<CompanyIdentityEvidence>): CompanyIdentityEvidence => ({
      fiscalIdentityKey: null,
      normalizedDomain: null,
      providerEntityKey: null,
      normalizedLinkedInCompany: null,
      canonicalName: null,
      countryNamespace: null,
      ...over,
    });
    // mismo nombre canónico, dominios distintos ⇒ posible duplicado TIER 5.
    let reg = createBatchIdentityRegistry('b1');
    reg = acceptIdentity(reg, evidence({ canonicalName: 'servicios integrales', normalizedDomain: 'alpha.com' }), 'c1');
    const soft = evaluateCandidateIdentity(reg, evidence({ canonicalName: 'servicios integrales', normalizedDomain: 'beta.com' }));
    assert.equal(soft.action, 'possible_duplicate');
    assert.equal(soft.matchedSignal, 'canonical_name');
    assert.equal(soft.matchedTier, 5);
    assert.equal(soft.softReason, 'name_only');
    // mismo dominio ⇒ duplicado duro.
    const hard = evaluateCandidateIdentity(reg, evidence({ canonicalName: 'otra cosa', normalizedDomain: 'alpha.com' }));
    assert.equal(hard.action, 'hard_duplicate');
    assert.equal(hard.matchedSignal, 'normalized_domain');
  });
});

// ══════════════════════════════════════════════════════════════════════════════
describe('CUT-L7 §§ 11-13, 36 — PRE-PAGO gratuito: el falso positivo GASTABA', () => {
  const MACRO = 'health_pharma';

  function company(over: Partial<CountrySourceCompany> & { recordIdentityKey: string }): CountrySourceCompany {
    return {
      legalName: `SERVICIOS INTEGRALES ${over.recordIdentityKey}`,
      normalizedLegalName: `servicios integrales ${over.recordIdentityKey}`,
      taxId: `9000000${over.recordIdentityKey}`,
      taxIdentifierType: 'NIT',
      countryCode: 'CO',
      city: 'BOGOTA',
      region: 'BOGOTA D.C.',
      domain: null,
      declaredIndustry: 'Fabricación de productos farmacéuticos',
      industryCode: '2100',
      coarseSector: 'MANUFACTURA',
      ...over,
    };
  }

  function adapterFor(companies: CountrySourceCompany[]): CountrySourceAdapter {
    return async () => ({ sourceKey: 'co_siis', companies, recordsRead: companies.length });
  }

  async function runFree(
    companies: CountrySourceCompany[],
    checker: (input: DuplicateCheckInput) => DuplicateCheckResult,
    requestedTarget = 2,
  ) {
    let checkerCalls = 0;
    const discovery = await runCountrySourcePrePaidDiscovery(
      { countryCode: 'CO', macroIndustryKey: MACRO, requestedTarget },
      {
        adapter: adapterFor(companies),
        checkCompanyDuplicate: async (input) => {
          checkerCalls++;
          return checker(input);
        },
      },
    );
    const context = buildPrePaidNoveltyContext({
      requestedTarget,
      countryCode: 'CO',
      macroIndustryKey: MACRO,
      freeSource: discovery.outcome,
      knownSellupCount: discovery.outcome.sellupKnown,
      knownHubspotCount: discovery.outcome.hubspotKnown,
    });
    return { discovery, context, checkerCalls };
  }

  it('M5 · § 11 · nombre + país (sellup 88) ya NO es `sellup_known`', async () => {
    const { discovery } = await runFree([company({ recordIdentityKey: '1' })], (input) =>
      result([sellupNameCountry()], input),
    );
    assert.equal(discovery.outcome.sellupKnown, 0);
    assert.equal(discovery.outcome.acceptedNovel, 1);
    assert.equal(discovery.acceptedCompanies.length, 1);
  });

  it('M2 · § 11 · nombre normalizado de HubSpot (82) ya NO es `hubspot_known`', async () => {
    const { discovery } = await runFree([company({ recordIdentityKey: '1' })], (input) =>
      result([hubspotName()], input),
    );
    assert.equal(discovery.outcome.hubspotKnown, 0);
    assert.equal(discovery.outcome.acceptedNovel, 1);
  });

  it('§ 12 · ID-7 · mismo nombre + país con dominio DISTINTO ⇒ novel, y el pago NO se dispara', async () => {
    // conocida: "Acme" CO old-acme.com · libre: "Acme" CO new-acme.com
    const free = company({ recordIdentityKey: '1', domain: 'new-acme.com' });
    const { discovery, context } = await runFree(
      [free],
      (input) => result([sellupNameCountry('old-acme.com')], input),
      1,
    );
    assert.equal(discovery.outcome.sellupKnown, 0);
    assert.equal(discovery.outcome.acceptedNovel, 1);
    // 🔴 El efecto económico: el hueco residual se cierra y el proveedor de PAGO
    // deja de ser necesario. Antes, el homónimo lo dejaba abierto.
    assert.equal(context.acceptedBeforeProvider, 1);
    assert.equal(context.residualGap, 0);
    assert.equal(context.providerRequired, false);
  });

  it('§ 13 · ID-8 · mismo nombre + país SIN dominio ⇒ NO conocida (llega a revisión)', async () => {
    const { discovery } = await runFree(
      [company({ recordIdentityKey: '1', domain: null })],
      (input) => result([sellupNameCountry(null)], input),
      1,
    );
    assert.equal(discovery.outcome.sellupKnown, 0);
    assert.equal(discovery.acceptedCompanies.length, 1);
  });

  it('§ 36 · REGRESIÓN P0 — el falso positivo por nombre GASTABA: dos empresas, cero pago', async () => {
    // Objetivo 2. Las DOS empresas libres son homónimas de cuentas conocidas y
    // ninguna comparte dominio ni NIT. Antes: 2 × `sellup_known` ⇒ hueco 2 ⇒ el
    // proveedor de PAGO recibía el objetivo ENTERO.
    const companies = [
      company({ recordIdentityKey: '1', domain: 'uno.com' }),
      company({ recordIdentityKey: '2', domain: 'dos.com' }),
    ];
    const { discovery, context } = await runFree(
      companies,
      (input) => result([sellupNameCountry('vieja.com'), hubspotName('vieja.com')], input),
      2,
    );
    assert.equal(discovery.outcome.sellupKnown, 0);
    assert.equal(discovery.outcome.hubspotKnown, 0);
    assert.equal(discovery.outcome.acceptedNovel, 2);
    assert.equal(context.residualGap, 0);
    // Ninguna llamada de PAGO se justifica por una colisión de nombre.
    assert.equal(context.providerRequired, false);
  });

  it('M9 · M12 · § 38 · el DOMINIO conocido sigue suprimiendo igual (CUT-L1 intacto)', async () => {
    const { discovery, context } = await runFree(
      [company({ recordIdentityKey: '1', domain: 'acme.com' })],
      (input) => result([sellupDomain('acme.com')], input),
      1,
    );
    assert.equal(discovery.outcome.sellupKnown, 1);
    assert.equal(discovery.outcome.acceptedNovel, 0);
    assert.equal(context.residualGap, 1);
    assert.equal(context.providerRequired, true);
  });

  it('M10 · la identidad FISCAL fuerte sigue suprimiendo, en las dos fuentes', async () => {
    const a = await runFree([company({ recordIdentityKey: '1' })], (input) => result([sellupTax()], input), 1);
    assert.equal(a.discovery.outcome.sellupKnown, 1);
    const b = await runFree([company({ recordIdentityKey: '1' })], (input) => result([hubspotTax()], input), 1);
    assert.equal(b.discovery.outcome.hubspotKnown, 1);
  });
});

// ══════════════════════════════════════════════════════════════════════════════
describe('CUT-L7 §§ 14-16, 37 — LUSHA post-pago: no pagar dos veces por un nombre', () => {
  it('M6 · § 14 · sellup 88 + hubspot 82 ⇒ `possible_duplicate`, NO `exact_duplicate`', () => {
    const r = resolveLushaCandidateDuplicateState(
      result([sellupNameCountry(), hubspotName()]),
      NO_GUARD,
    );
    assert.equal(r.dbDuplicateStatus, 'possible_duplicate');
    // 🔴 El candidato YA PAGADO sigue siendo útil: llega a revisión humana.
    assert.equal(isUsefulLushaResolution(r), true);
  });

  it('§ 14 · la evidencia NO se pierde: id, nombre, dominio y `reason` sobreviven', () => {
    const r = resolveLushaCandidateDuplicateState(
      result([sellupNameCountry('old-acme.com')], { domain: 'new-acme.com' }),
      NO_GUARD,
    );
    assert.equal(r.dbDuplicateStatus, 'possible_duplicate');
    assert.equal(r.matchedAccountId, null, 'a3 no es un UUID de cuenta válido');
    const detail = r.duplicateDetails?.sources.find((s) => s.source === 'sellup');
    assert.ok(detail, 'la fuente sellup sobrevive en el detalle del revisor');
    assert.equal(detail.strength, 'possible');
    assert.equal(detail.confidence, 88);
    assert.equal(detail.matchedName, 'Servicios Integrales S.A.S.');
    assert.equal(detail.matchedDomain, 'old-acme.com');
    assert.match(detail.reason ?? '', /Nombre normalizado exacto/);
    assert.match(r.duplicateDetails?.reviewerMessage ?? '', /Posible duplicado/);
  });

  it('§ 15 · ID-7 · mismo nombre + país con dominio DISTINTO ⇒ persiste, útil, sin top-up', () => {
    const r = resolveLushaCandidateDuplicateState(
      result([sellupNameCountry('old-acme.com')], { domain: 'new-acme.com' }),
      NO_GUARD,
    );
    assert.equal(r.dbDuplicateStatus, 'possible_duplicate');
    assert.equal(isUsefulLushaResolution(r), true);
    assert.equal(r.accountDuplicateCheck, 'performed_possible_duplicate');
  });

  it('M4 · § 16 · ID-8 · mismo nombre + país SIN dominio ⇒ `possible_duplicate`', () => {
    const r = resolveLushaCandidateDuplicateState(
      result([sellupNameCountry(null)], { domain: null }),
      NO_GUARD,
    );
    assert.equal(r.dbDuplicateStatus, 'possible_duplicate');
    assert.equal(isUsefulLushaResolution(r), true);
  });

  it('M9 · el DOMINIO exacto sigue siendo `exact_duplicate` y sigue siendo inútil', () => {
    const r = resolveLushaCandidateDuplicateState(
      result([sellupDomain('acme.com')], { domain: 'acme.com' }),
      NO_GUARD,
    );
    assert.equal(r.dbDuplicateStatus, 'exact_duplicate');
    assert.equal(isUsefulLushaResolution(r), false);
    assert.equal(r.accountDuplicateCheck, 'performed_matched');
  });

  it('M10 · la identidad FISCAL fuerte sigue siendo `exact_duplicate`, en las dos fuentes', () => {
    const a = resolveLushaCandidateDuplicateState(result([sellupTax()]), NO_GUARD);
    assert.equal(a.dbDuplicateStatus, 'exact_duplicate');
    const b = resolveLushaCandidateDuplicateState(result([hubspotTax()]), NO_GUARD);
    assert.equal(b.dbDuplicateStatus, 'exact_duplicate');
  });

  it('sin ninguna coincidencia sigue siendo `no_match` y sin detalle', () => {
    const r = resolveLushaCandidateDuplicateState(result([]), NO_GUARD);
    assert.equal(r.dbDuplicateStatus, 'no_match');
    assert.equal(r.duplicateDetails, null);
    assert.equal(r.accountDuplicateCheck, 'performed_no_match');
  });
});

// ══════════════════════════════════════════════════════════════════════════════
describe('CUT-L7 §§ 17-19, 35 — guarda de candidatos ACTIVOS', () => {
  const active = (over: Partial<ActiveCandidateRecord> = {}): ActiveCandidateRecord[] => [
    {
      id: 'cand-1',
      name: 'Acme',
      domain: 'a.com',
      inferredCompanyName: 'Acme',
      normalizedName: 'acme',
      status: 'needs_review',
      ...over,
    },
  ];

  it('el eje FUERTE de la guarda es el dominio, y sólo el dominio', () => {
    assert.deepEqual([...STRONG_ACTIVE_GUARD_REASONS].sort(), ['same_active_domain']);
    assert.deepEqual([...WEAK_ACTIVE_GUARD_REASONS].sort(), [
      'same_canonical_identity',
      'same_inferred_identity',
    ]);
    assert.equal(isStrongActiveGuardReason('same_active_domain'), true);
    assert.equal(isStrongActiveGuardReason('same_inferred_identity'), false);
    assert.equal(isWeakActiveGuardReason('same_inferred_identity'), true);
    assert.equal(isStrongActiveGuardReason(null), false);
  });

  it('M7 · ID-12 · § 18 · `same_inferred_identity` con dominios DISTINTOS ⇒ sin salto duro', () => {
    const m = checkActiveCandidateDuplicate(
      { name: 'Acme', domain: 'b.com', inferredCompanyName: 'Acme', normalizedName: 'acme' },
      active(),
    );
    assert.equal(m.matched, true);
    assert.equal(m.reason, 'same_inferred_identity');
    // El guard sigue REPORTANDO la coincidencia — la evidencia no se descarta —
    // pero deja de justificar un salto duro.
    assert.equal(isStrongActiveGuardMatch(m), false);
  });

  it('M7 · ID-13 · `same_inferred_identity` SIN dominio ⇒ sin salto duro, con evidencia', () => {
    const m = checkActiveCandidateDuplicate(
      { name: 'Acme', domain: null, inferredCompanyName: 'Acme', normalizedName: 'acme' },
      active({ domain: null }),
    );
    assert.equal(m.reason, 'same_inferred_identity');
    assert.equal(isStrongActiveGuardMatch(m), false);
    // …y en Lusha esa evidencia se convierte en posible duplicado revisable.
    const r = resolveLushaCandidateDuplicateState(result([]), m);
    assert.equal(r.dbDuplicateStatus, 'possible_duplicate');
    assert.equal(isUsefulLushaResolution(r), true);
    assert.equal(r.activeCandidateDuplicateCheck, 'performed_possible_duplicate');
    assert.equal(r.activeGuardReason, 'same_inferred_identity');
    const detail = r.duplicateDetails?.sources.find((s) => s.source === 'active_candidate');
    assert.ok(detail);
    assert.equal(detail.strength, 'possible');
    assert.equal(detail.matchedCandidateId, 'cand-1');
    assert.match(detail.reason ?? '', /nombre inferido/);
  });

  it('ID-14 · M9 · § 19 · el MISMO dominio activo sigue saltando DURO', () => {
    const m = checkActiveCandidateDuplicate(
      { name: 'Otro Nombre', domain: 'a.com', inferredCompanyName: 'Otro Nombre', normalizedName: 'otro nombre' },
      active(),
    );
    assert.equal(m.reason, 'same_active_domain');
    assert.equal(isStrongActiveGuardMatch(m), true);
  });

  it('`same_canonical_identity` conserva su comportamiento previo: posible duplicado', () => {
    const m = checkActiveCandidateDuplicate(
      { name: 'X', domain: null, inferredCompanyName: 'Distinto Del Activo', normalizedName: 'acme' },
      active({ inferredCompanyName: 'Nombre Comercial Distinto' }),
    );
    assert.equal(m.reason, 'same_canonical_identity');
    assert.equal(isStrongActiveGuardMatch(m), false);
    const r = resolveLushaCandidateDuplicateState(result([]), m);
    assert.equal(r.dbDuplicateStatus, 'possible_duplicate');
  });

  it('M7 · § 21 · los CUATRO consumidores de la guarda leen el MISMO criterio', () => {
    const writer = readCode('src/server/agents/prospecting-toolkit/candidate-writer.ts');
    const preWriter = readCode('src/server/agents/prospecting-toolkit/apollo-pre-writer-target-conditions.ts');
    const lusha = readCode('src/server/prospect-batches/lusha-pending-review.ts');
    for (const [label, src] of [['writer', writer], ['pre-writer', preWriter], ['lusha', lusha]] as const) {
      assert.match(src, /isStrongActiveGuardReason/, label);
      // 🔴 Ya NO queda ni una comparación cruda contra `same_inferred_identity`
      // que decida un bloqueo: el criterio vive en un solo sitio.
      assert.doesNotMatch(
        src,
        /reason === 'same_active_domain'\s*\|\|[\s\S]{0,80}?'same_inferred_identity'/,
        label,
      );
    }
  });
});

// ══════════════════════════════════════════════════════════════════════════════
describe('CUT-L7 §§ 20-21, 34 — APOLLO: paridad, sin cambio en su eje de NOMBRE', () => {
  const candidateWith = (matches: DuplicateMatch[]) =>
    ({ duplicateCheck: result(matches) }) as never;

  it('M8 · ID-11 · la MISMA entrada débil se clasifica igual en Apollo y en el lector', () => {
    for (const m of [sellupNameCountry(), sellupNameContains()]) {
      assert.equal(readDuplicateVerdict(candidateWith([m])).sellUpDuplicate, false);
      assert.equal(hasStrongIdentityDuplicateMatch([m], 'sellup'), false);
    }
    for (const m of [hubspotName(), hubspotNameContains(), hubspotWeakHit(), hubspotTaxCandidate()]) {
      assert.equal(readDuplicateVerdict(candidateWith([m])).hubSpotDuplicate, false);
      assert.equal(hasStrongIdentityDuplicateMatch([m], 'hubspot'), false);
    }
  });

  it('M8 · los ejes FUERTES siguen bloqueando en Apollo exactamente igual', () => {
    assert.equal(readDuplicateVerdict(candidateWith([sellupDomain()])).sellUpDuplicate, true);
    assert.equal(readDuplicateVerdict(candidateWith([sellupTax()])).sellUpDuplicate, true);
    assert.equal(readDuplicateVerdict(candidateWith([hubspotDomain()])).hubSpotDuplicate, true);
  });

  it('🔴 la ÚNICA diferencia de veredicto en Apollo: hubspot 95 (fiscal OFICIAL) pasa a fuerte', () => {
    // Antes se omitía de la lista `[92]` y una empresa que HubSpot ya tenía con
    // ese identificador fiscal podía comprarse otra vez. El cambio va en la
    // dirección conservadora y no toca ningún eje de NOMBRE.
    assert.equal(readDuplicateVerdict(candidateWith([hubspotTax()])).hubSpotDuplicate, true);
  });

  it('§ 20 · Apollo no gana ni pierde ninguna otra semántica: paginación/facturación intactas', () => {
    const runner = read('src/server/agents/prospecting-toolkit/apollo-two-round/production-runner.server.ts');
    // El único punto de lectura sigue siendo `readDuplicateVerdict`.
    const uses = [...runner.matchAll(/hasStrongIdentityDuplicateMatch\(/g)].length;
    assert.equal(uses, 2, 'sólo las dos lecturas de readDuplicateVerdict');
  });
});

// ══════════════════════════════════════════════════════════════════════════════
describe('CUT-L7 §§ 5, 23, 29, 40, 43 — alcance, fidelidad y cableado', () => {
  it('§ 5 · los checkers CRUDOS no cambian su contrato de salida', () => {
    const sellup = read('src/server/agents/prospecting-toolkit/sellup-duplicate-checker.ts');
    const hubspot = read('src/server/agents/prospecting-toolkit/hubspot-duplicate-checker.ts');
    // Siguen emitiendo la evidencia débil, que sigue siendo útil para revisión.
    assert.match(sellup, /confidence: 88/);
    assert.match(hubspot, /confidence: 82/);
    // Y siguen etiquetándola como `existing_in_*`: lo que se corrigió es la
    // INTERPRETACIÓN, no la evidencia.
    assert.match(sellup, /status: 'existing_in_sellup',\s*\n\s*confidence: 88/);
  });

  it('§ 41 · la identidad fiscal fuerte está ACOTADA POR PAÍS (deuda ya corregida)', () => {
    // 🔴 ENMIENDA DELIBERADA de política de pruebas, no churn.
    //
    // Esta prueba afirmaba lo contrario: que el bloque fiscal de
    // `sellup-duplicate-checker` NO contenía `country_code` y que la aguja era el
    // normalizador legacy `normalizedTaxId`. Es decir, TRINQUETABA EL DEFECTO: un
    // `123456789` colombiano igualaba a un `123456789` mexicano y esa igualdad
    // quedaba fijada por la suite, de modo que corregirla la habría reprobado.
    //
    // AGENT1-SHARED-FISCAL-IDENTITY-COUNTRY-SCOPE-CORRECTION cerró esa deuda. La
    // expectativa se INVIERTE al invariante corregido —no se borra la guarda—.
    const sellup = readCode('src/server/agents/prospecting-toolkit/sellup-duplicate-checker.ts');
    const taxBlock = sellup.slice(
      sellup.indexOf('const candidateFiscalScope'),
      sellup.indexOf('// ── 3. normalized_name'),
    );
    assert.ok(taxBlock.length > 0, 'el bloque de identidad fiscal debe existir');

    // 1. La identidad fiscal fuerte está acotada por PAÍS.
    assert.match(taxBlock, /matchedCountryCode: row\.country_code/);
    assert.match(taxBlock, /resolveFiscalCountryScope/);

    // 2. El helper canónico de CUT-3B1 es la autoridad importada y usada.
    assert.match(sellup, /from '\.\/fiscal-identity'/);
    assert.match(sellup, /from '\.\/fiscal-duplicate-classification'/);
    assert.match(taxBlock, /classifyFiscalDuplicateIdentity\(\{/);

    // 3. `normalizeTaxIdentifier` ya NO es la autoridad fiscal de este checker.
    assert.doesNotMatch(sellup, /normalizeTaxIdentifier/);
    assert.doesNotMatch(sellup, /normalizedTaxId/);

    // 4. El `92` vive detrás de la guarda del veredicto, nunca antes.
    const guard = taxBlock.indexOf('if (!verdict.proven) continue;');
    const strong = taxBlock.indexOf('confidence: 92');
    assert.ok(guard > 0 && strong > guard);
  });

  it('§ 41 · la suite dedicada de la corrección fiscal EXISTE y está cableada', () => {
    const suite = 'src/server/prospect-batches/__tests__/agent1-shared-fiscal-identity-country-scope.test.ts';
    assert.ok(read(suite).length > 0);
    const pkg = JSON.parse(read('package.json')) as { scripts: Record<string, string> };
    const script = pkg.scripts['test:a1-shared-fiscal-identity-country-scope'];
    assert.ok(script, 'debe existir el script npm de la suite');
    assert.match(script, /agent1-shared-fiscal-identity-country-scope\.test\.ts/);
    const ci = read('.github/workflows/automatic-routing-tests.yml');
    assert.match(ci, /npm run test:a1-shared-fiscal-identity-country-scope/);
  });

  it('M13 · § 29 · la confianza INVENTADA 90 de HubSpot no vuelve al fixture de paridad', () => {
    const parity = readCode('src/server/prospect-batches/__tests__/lusha-duplicate-parity.test.ts');
    assert.doesNotMatch(parity, /source: 'hubspot'[^}]*confidence: 90/);
    assert.match(parity, /source: 'hubspot'[^}]*confidence: 92/);
    // Y la otra fábrica sintética del pre-pago tampoco vuelve a `100`.
    const prepaid = readCode(
      'src/server/prospect-batches/country-source-discovery/__tests__/country-source-prepaid-discovery.test.ts',
    );
    assert.doesNotMatch(prepaid, /confidence: 100/);
    assert.match(prepaid, /confidence: 92, reason: 'tax_identifier'/);
    assert.match(prepaid, /confidence: 95, reason: 'nit'/);
  });

  it('M13 · § 29 · NINGUNA suite del área vuelve a inventar una confianza', () => {
    // 🔴 Guarda de fidelidad, no de estilo: la fuerza de identidad se lee de la
    // confianza, así que un valor inventado defiende un eje que no existe. Estas
    // cinco suites construían `DuplicateMatch` a mano con 90 o 100.
    const SUITES = [
      'src/server/prospect-batches/__tests__/lusha-duplicate-parity.test.ts',
      'src/server/prospect-batches/__tests__/agent1-prepaid-novelty-zero-page.test.ts',
      'src/server/prospect-batches/__tests__/agent1-provider-seen-executor.test.ts',
      'src/server/prospect-batches/provider-seen/__tests__/provider-seen-activation.test.ts',
      'src/server/prospect-batches/country-source-discovery/__tests__/country-source-prepaid-discovery.test.ts',
    ];
    const PRODUCTION_CONFIDENCES = new Set([0, 50, 65, 80, 82, 85, 88, 92, 95]);
    for (const rel of SUITES) {
      const code = readCode(rel);
      for (const m of code.matchAll(/confidence:\s*(\d+)/g)) {
        assert.ok(
          PRODUCTION_CONFIDENCES.has(Number(m[1])),
          `${rel} usa una confianza que producción NO emite: ${m[1]}`,
        );
      }
    }
  });

  it('§ 23 · `provider_seen` sigue siendo economía, sin evidencia de NOMBRE', () => {
    const seen = readCode('src/modules/prospect-batches/provider-seen/provider-seen-identity.ts');
    assert.doesNotMatch(seen, /normalizedName|canonicalName|normalized_name/);
  });

  it('§ 40 · CUT-L7 no añade ninguna migración: el techo lo movió F1-b a la 137', () => {
    assert.ok(read('supabase/migrations/135_agent1_lusha_prospecting_request_fence.sql').length > 0);
    assert.ok(read('supabase/migrations/136_agent1_lusha_prospecting_safe_retry_attempts.sql').length > 0);
    // 🔴 AGENT1-WIZARD-BUDGET-ADMIN-F1B reclamó la 137: la superficie ADMINISTRATIVA del
    // presupuesto del Wizard —`wizard_monthly_budget_periods.updated_by`, la bitácora
    // append-only `wizard_budget_period_changes` y dos funciones que escriben valor y bitácora
    // en una misma transacción—. Lo que esta guarda afirma —que CUT-L7 no aporta migración— NO
    // se relaja: en vez de dejar el 137 libre, se EXIGE por AUTORÍA que la 137 sea exactamente
    // la de F1-b y que su cuerpo no mencione CUT-L7 ni la identidad compartida que este corte
    // toca. Eso es estrictamente más fuerte que un número libre. AUTORADA y NO APLICADA.
    const migrations = readdirSync(join(repoRoot, 'supabase/migrations'));
    assert.deepEqual(
      migrations.filter((f) => /^137_/.test(f)),
      ['137_wizard_budget_period_admin_audit.sql'],
      'la 137 tiene que ser la auditoría administrativa del presupuesto del Wizard, y sólo ella',
    );
    const f1b = read('supabase/migrations/137_wizard_budget_period_admin_audit.sql');
    for (const foreign of ['CUT-L7', 'shared_fiscal_identity', 'provider_seen_entities', 'prospect_candidates']) {
      assert.equal(
        f1b.includes(foreign),
        false,
        `la 137 nombra ${foreign}: dejaría de ser ajena a CUT-L7`,
      );
    }
    // AGENT1-DISCARDED-PROSPECTS-REVIEW-1 reclamó la 138: la disposición durable de una empresa
    // descartada, para la pestaña "Descartadas" de Prospectos (issue #389). Misma exigencia por
    // AUTORÍA que la 137: se EXIGE que la 138 sea exactamente esa migración y que su cuerpo no
    // mencione CUT-L7 ni la identidad compartida que este corte toca.
    assert.deepEqual(
      migrations.filter((f) => /^138_/.test(f)),
      ['138_prospect_discarded_dispositions.sql'],
      'la 138 tiene que ser la disposición durable de descartes de Prospectos, y sólo ella',
    );
    const discardedDispositions = read('supabase/migrations/138_prospect_discarded_dispositions.sql');
    for (const foreign of ['CUT-L7', 'shared_fiscal_identity', 'provider_seen_entities']) {
      assert.equal(
        discardedDispositions.includes(foreign),
        false,
        `la 138 nombra ${foreign}: dejaría de ser ajena a CUT-L7`,
      );
    }
    // Ninguna 139 o superior, se llame como se llame.
    // 🔴 AGENT1-APOLLO-ROUND-EXECUTION-TIME-BUDGET reclamó después la 139: la cola DURABLE de
    // continuaciones de ronda (`apollo_round_continuation_jobs` + su reclamo atómico), para que
    // una ronda que se queda sin tiempo de ejecución termine sola en vez de esperar a que
    // alguien la reanude a mano. El proxy «el siguiente número está libre» se mueve por tanto
    // de la 139 a la 140, y el barrido de AUTORÍA —lo único que de verdad protege este corte—
    // se ENSANCHA para incluir la 139. Otra vez más fuerte que antes, no meramente desplazada:
    // un número libre nunca demostró nada.
    // 🔴 AGENT1-GLOBAL-COMPANY-IDENTITY-CLAIMS-1 reclamó después la 140: el reclamo global de
    // identidad de empresa que cierra la carrera de dos-vendedores-misma-empresa a escala de
    // TODA la cuenta. Misma exigencia por AUTORÍA que con la 137/138/139: se EXIGE que la 140
    // sea exactamente esa migración y que su cuerpo no mencione CUT-L7 ni la identidad
    // compartida que este corte toca.
    assert.deepEqual(
      migrations.filter((f) => /^140_/.test(f)),
      ['140_agent1_global_company_identity_claims.sql'],
      'la 140 tiene que ser el reclamo global de identidad, y sólo ella',
    );
    const globalIdentityClaims = read(
      'supabase/migrations/140_agent1_global_company_identity_claims.sql',
    );
    for (const foreign of ['CUT-L7', 'shared_fiscal_identity', 'provider_seen_entities']) {
      assert.equal(
        globalIdentityClaims.includes(foreign),
        false,
        `la 140 nombra ${foreign}: dejaría de ser ajena a CUT-L7`,
      );
    }
    // 🔴 SOURCES-US-EIN-BY-NAME-1 reclamó después la 141: sólo amplía el CHECK de
    // `tax_identifier_type` en `accounts` y `prospect_candidates` con 'EIN' y 'NIF'. Misma
    // exigencia por AUTORÍA que con la 137/138/139/140: se EXIGE que la 141 sea exactamente esa
    // migración y que su cuerpo no mencione CUT-L7 ni la identidad compartida que este corte
    // toca. AUTORADA y NO APLICADA.
    assert.deepEqual(
      migrations.filter((f) => /^141_/.test(f)),
      ['141_tax_identifier_type_ein_nif.sql'],
      'la 141 tiene que ser la ampliación de tipos fiscales con EIN y NIF, y sólo ella',
    );
    const taxIdentifierEinNif = read('supabase/migrations/141_tax_identifier_type_ein_nif.sql');
    for (const foreign of ['CUT-L7', 'shared_fiscal_identity', 'provider_seen_entities']) {
      assert.equal(
        taxIdentifierEinNif.includes(foreign),
        false,
        `la 141 nombra ${foreign}: dejaría de ser ajena a CUT-L7`,
      );
    }
    // 🔴 AGENT1-COMPANY-BANK reclamó después la 142: el banco de empresas (tabla aparte
    // `agent1_company_bank` y sus funciones, sólo service_role; no es de teléfono, ni del
    // catálogo, ni de BR, ni de CUT3B4). Misma exigencia por AUTORÍA que con la 137–141: se
    // EXIGE que la 142 sea exactamente esa migración y que su cuerpo no mencione CUT-L7 ni la
    // identidad compartida que este corte toca. AUTORADA y NO APLICADA.
    assert.deepEqual(
      migrations.filter((f) => /^142_/.test(f)),
      ['142_agent1_company_bank.sql'],
      'la 142 tiene que ser el banco de empresas, y sólo ella',
    );
    const companyBank = read('supabase/migrations/142_agent1_company_bank.sql');
    for (const foreign of ['CUT-L7', 'shared_fiscal_identity', 'provider_seen_entities']) {
      assert.equal(
        companyBank.includes(foreign),
        false,
        `la 142 nombra ${foreign}: dejaría de ser ajena a CUT-L7`,
      );
    }
    // 🔴 AGENT1-RUN-LIVE-PROGRESS-1 reclamó después la 143: el progreso en vivo de una corrida
    // del Agente 1 para el chat (tabla aparte `agent1_run_progress`; escribe service_role y cada
    // usuario lee sólo su fila; no es de teléfono, ni del catálogo, ni de BR, ni de CUT3B4).
    // Misma exigencia por AUTORÍA que con la 137–142: se EXIGE que la 143 sea exactamente esa
    // migración y que su cuerpo no mencione CUT-L7 ni la identidad compartida que este corte
    // toca. AUTORADA y NO APLICADA.
    assert.deepEqual(
      migrations.filter((f) => /^143_/.test(f)),
      ['143_agent1_run_progress.sql'],
      'la 143 tiene que ser el progreso en vivo de la corrida, y sólo ella',
    );
    const runProgress = read('supabase/migrations/143_agent1_run_progress.sql');
    for (const foreign of ['CUT-L7', 'shared_fiscal_identity', 'provider_seen_entities']) {
      assert.equal(
        runProgress.includes(foreign),
        false,
        `la 143 nombra ${foreign}: dejaría de ser ajena a CUT-L7`,
      );
    }
    // 🔴 AGENT1-PARALLEL-RUNS-PHASE2-1 reclamó después la 144: varias ejecuciones activas por
    // usuario en la reserva del piloto (índice no único + paso 9 de `try_reserve_wizard_credits`
    // que lee `max_active_executions_per_user`; ninguna fila de datos). No es de teléfono, ni del
    // catálogo, ni de BR, ni de CUT3B4. Misma exigencia por AUTORÍA que con la 137–143: se EXIGE
    // que la 144 sea exactamente esa migración y que su cuerpo no mencione CUT-L7 ni la identidad
    // compartida que este corte toca. AUTORADA y NO APLICADA.
    assert.deepEqual(
      migrations.filter((f) => /^144_/.test(f)),
      ['144_wizard_budget_concurrent_executions.sql'],
      'la 144 tiene que ser la de varias ejecuciones activas por usuario, y sólo ella',
    );
    const concurrentExecutions = read('supabase/migrations/144_wizard_budget_concurrent_executions.sql');
    for (const foreign of ['CUT-L7', 'shared_fiscal_identity', 'provider_seen_entities']) {
      assert.equal(
        concurrentExecutions.includes(foreign),
        false,
        `la 144 nombra ${foreign}: dejaría de ser ajena a CUT-L7`,
      );
    }
    // 🔴 BULK-COMPANY-ASSIGNMENT-1 reclamó después la 145: asignar prospectos por revisar a otra
    // persona (columnas nulas `assigned_to`/`assigned_by`/`assigned_at` en `prospect_candidates`
    // + `candidate_assigned` en el CHECK de `prospect_candidate_audit`; ninguna fila de datos). No
    // es de teléfono, ni del catálogo, ni de BR, ni de CUT3B4. Misma exigencia por AUTORÍA que con
    // la 137–144. AUTORADA y NO APLICADA.
    assert.deepEqual(
      migrations.filter((f) => /^145_/.test(f)),
      ['145_prospect_candidate_assignment.sql'],
      'la 145 tiene que ser la de asignar prospectos a otra persona, y sólo ella',
    );
    const candidateAssignment = read('supabase/migrations/145_prospect_candidate_assignment.sql');
    for (const foreign of ['CUT-L7', 'shared_fiscal_identity', 'provider_seen_entities']) {
      assert.equal(
        candidateAssignment.includes(foreign),
        false,
        `la 145 nombra ${foreign}: dejaría de ser ajena a CUT-L7`,
      );
    }
    // 🔴 SOURCES-VE-CLOSE-1 reclamó después la 146: los tipos de identificador fiscal aceptan 'RIF'
    // (amplía los CHECK `accounts_tax_identifier_type_check` y
    // `prospect_candidates_tax_identifier_type_check`, misma forma que la 141; ninguna fila de
    // datos). No es de teléfono, ni del catálogo, ni de BR, ni de CUT3B4. Misma exigencia por
    // AUTORÍA que con la 137–145. AUTORADA y NO APLICADA.
    assert.deepEqual(
      migrations.filter((f) => /^146_/.test(f)),
      ['146_tax_identifier_type_rif.sql'],
      'la 146 tiene que ser la de los tipos fiscales con RIF, y sólo ella',
    );
    const taxIdentifierRif = read('supabase/migrations/146_tax_identifier_type_rif.sql');
    for (const foreign of ['CUT-L7', 'shared_fiscal_identity', 'provider_seen_entities']) {
      assert.equal(
        taxIdentifierRif.includes(foreign),
        false,
        `la 146 nombra ${foreign}: dejaría de ser ajena a CUT-L7`,
      );
    }
    // 🔴 AI-USAGE-FASE-2 reclamó después la 147: cinco columnas nulas de dimensión en
    // `provider_usage_logs`, un disparador que sólo rellena NULL y su relleno idempotente. No es
    // de teléfono, ni del catálogo, ni de BR, ni de CUT3B4. Misma exigencia por AUTORÍA que con la
    // 137–146. AUTORADA y NO APLICADA.
    assert.deepEqual(
      migrations.filter((f) => /^147_/.test(f)),
      ['147_provider_usage_log_dimensions.sql'],
      'la 147 tiene que ser la de las dimensiones de las consultas, y sólo ella',
    );
    const usageLogDimensions = read('supabase/migrations/147_provider_usage_log_dimensions.sql');
    for (const foreign of ['CUT-L7', 'shared_fiscal_identity', 'provider_seen_entities']) {
      assert.equal(
        usageLogDimensions.includes(foreign),
        false,
        `la 147 nombra ${foreign}: dejaría de ser ajena a CUT-L7`,
      );
    }
    // 🔴 AGENT1-CORPORATE-TREE-1 reclamó después la 148: una tabla nueva
    // `agent1_company_relationships` (asociaciones entre empresas de la búsqueda en árbol), RLS de
    // lectura para usuarios activos y escritura sólo service_role. No es de teléfono, ni del
    // catálogo, ni de BR, ni de CUT3B4. Misma exigencia por AUTORÍA que con la 137–147. AUTORADA y
    // NO APLICADA.
    assert.deepEqual(
      migrations.filter((f) => /^148_/.test(f)),
      ['148_agent1_company_relationships.sql'],
      'la 148 tiene que ser la de las asociaciones entre empresas, y sólo ella',
    );
    const companyRelationships = read('supabase/migrations/148_agent1_company_relationships.sql');
    for (const foreign of ['CUT-L7', 'shared_fiscal_identity', 'provider_seen_entities']) {
      assert.equal(
        companyRelationships.includes(foreign),
        false,
        `la 148 nombra ${foreign}: dejaría de ser ajena a CUT-L7`,
      );
    }
    // 🔴 AGENT1-CORPORATE-TREE-2 reclamó después la 149: sin tabla nueva; CREATE OR REPLACE de
    // `provider_usage_batch_dimensions` para que `search_mode` prefiera la forma que declara el
    // lote (`prospect_batches.metadata->>'search_mode'`) y su relleno idempotente. No es de
    // teléfono, ni del catálogo, ni de BR, ni de CUT3B4. Misma exigencia por AUTORÍA que con la
    // 137–148. AUTORADA y NO APLICADA.
    assert.deepEqual(
      migrations.filter((f) => /^149_/.test(f)),
      ['149_provider_usage_search_mode_from_batch_metadata.sql'],
      'la 149 tiene que ser la de la forma de búsqueda del uso de IA, y sólo ella',
    );
    const usageSearchMode = read('supabase/migrations/149_provider_usage_search_mode_from_batch_metadata.sql');
    for (const foreign of ['CUT-L7', 'shared_fiscal_identity', 'provider_seen_entities']) {
      assert.equal(
        usageSearchMode.includes(foreign),
        false,
        `la 149 nombra ${foreign}: dejaría de ser ajena a CUT-L7`,
      );
    }
    // 🔴 AGENT1-SUPPLIER-SEARCH-CL-1 reclamó después la 150: una tabla nueva
    // `public_procurement_supplier_links` (resumen entidad compradora × proveedor de las compras
    // públicas), RLS activada SIN políticas: sólo service_role. No es de teléfono, ni del catálogo,
    // ni de BR, ni de CUT3B4. Misma exigencia por AUTORÍA que con la 137–149. AUTORADA y NO APLICADA.
    assert.deepEqual(
      migrations.filter((f) => /^150_/.test(f)),
      ['150_public_procurement_supplier_links.sql'],
      'la 150 tiene que ser la de los proveedores de compras públicas, y sólo ella',
    );
    const procurementSupplierLinks = read('supabase/migrations/150_public_procurement_supplier_links.sql');
    for (const foreign of ['CUT-L7', 'shared_fiscal_identity', 'provider_seen_entities']) {
      assert.equal(
        procurementSupplierLinks.includes(foreign),
        false,
        `la 150 nombra ${foreign}: dejaría de ser ajena a CUT-L7`,
      );
    }
    // 🔴 AGENT1-AUDIT-HARDENING-1 reclamó después la 151 y la 152: la 151 endurece
    // `claim_enrichment_jobs` (search_path fijo, recupera trabajos `processing` vencidos de
    // `prospect_enrichment_jobs`, EXECUTE sólo a service_role) y la 152 cruza NIT/dominio/LinkedIn en
    // los reclamos de identidad (`agent1_company_identity_claims`) y libera los reclamos de un lote
    // archivado. No son de teléfono, ni del catálogo, ni de BR, ni de CUT3B4. Misma exigencia por
    // AUTORÍA que con la 137–150. AUTORADAS y NO APLICADAS.
    assert.deepEqual(
      migrations.filter((f) => /^151_/.test(f)),
      ['151_claim_enrichment_jobs_hardening.sql'],
      'la 151 tiene que ser la del endurecimiento de claim_enrichment_jobs, y sólo ella',
    );
    const enrichmentJobsHardening = read('supabase/migrations/151_claim_enrichment_jobs_hardening.sql');
    for (const foreign of ['CUT-L7', 'shared_fiscal_identity', 'provider_seen_entities']) {
      assert.equal(
        enrichmentJobsHardening.includes(foreign),
        false,
        `la 151 nombra ${foreign}: dejaría de ser ajena a CUT-L7`,
      );
    }
    assert.deepEqual(
      migrations.filter((f) => /^152_/.test(f)),
      ['152_agent1_identity_claims_crosscheck.sql'],
      'la 152 tiene que ser la del cruce de los reclamos de identidad, y sólo ella',
    );
    const identityClaimsCrosscheck = read('supabase/migrations/152_agent1_identity_claims_crosscheck.sql');
    for (const foreign of ['CUT-L7', 'shared_fiscal_identity', 'provider_seen_entities']) {
      assert.equal(
        identityClaimsCrosscheck.includes(foreign),
        false,
        `la 152 nombra ${foreign}: dejaría de ser ajena a CUT-L7`,
      );
    }
    // AGENT3-FIRST-CALL-1 declara la 153: fichas y paquetes de primera llamada del Agente 3.
    assert.deepEqual(
      migrations.filter((f) => /^153_/.test(f)),
      ['153_agent3_first_call_prep.sql'],
      'la 153 tiene que ser la del Agente 3, y sólo ella',
    );
    const agent3FirstCall = read('supabase/migrations/153_agent3_first_call_prep.sql');
    for (const foreign of ['CUT-L7', 'shared_fiscal_identity', 'provider_seen_entities']) {
      assert.equal(agent3FirstCall.includes(foreign), false, `la 153 nombra ${foreign}: dejaría de ser ajena a CUT-L7`);
    }
    // APOLLO-SAVED-CONTACT-PHONES-1 declara la 155: importación de teléfonos guardados en Apollo.
    assert.deepEqual(
      migrations.filter((f) => /^155_/.test(f)),
      ['155_import_apollo_saved_contact_phones.sql'],
      'la 155 tiene que ser la de la importación de teléfonos, y sólo ella',
    );
    const savedContactImport = read('supabase/migrations/155_import_apollo_saved_contact_phones.sql');
    for (const foreign of ['CUT-L7', 'shared_fiscal_identity', 'provider_seen_entities']) {
      assert.equal(savedContactImport.includes(foreign), false, `la 155 nombra ${foreign}: dejaría de ser ajena a CUT-L7`);
    }
    // AGENT1-COMPETITOR-WATCH-1 declara la 156: tabla de referencias seguidas de Competidores
    // (sin teléfonos, contactos, presupuesto ni HubSpot).
    assert.deepEqual(
      migrations.filter((f) => /^156_/.test(f)),
      ['156_agent1_competitor_watches.sql'],
      'la 156 tiene que ser la de las referencias seguidas de Competidores, y sólo ella',
    );
    const competitorWatches = read('supabase/migrations/156_agent1_competitor_watches.sql');
    for (const foreign of ['CUT-L7', 'shared_fiscal_identity', 'provider_seen_entities']) {
      assert.equal(competitorWatches.includes(foreign), false, `la 156 nombra ${foreign}: dejaría de ser ajena a CUT-L7`);
    }
    // AGENT1-CORPORATE-TREE-PHASE-C declara la 157: columnas de nivel en agent1_company_relationships
    // (sin teléfonos, contactos, presupuesto ni HubSpot).
    assert.deepEqual(
      migrations.filter((f) => /^157_/.test(f)),
      ['157_agent1_company_relationships_levels.sql'],
      'la 157 tiene que ser la de las columnas de nivel del árbol de empresa, y sólo ella',
    );
    const companyRelationshipLevels = read('supabase/migrations/157_agent1_company_relationships_levels.sql');
    for (const foreign of ['CUT-L7', 'shared_fiscal_identity', 'provider_seen_entities']) {
      assert.equal(companyRelationshipLevels.includes(foreign), false, `la 157 nombra ${foreign}: dejaría de ser ajena a CUT-L7`);
    }
    // La 160 (dueña 28-10: reserva del asistente sin topes del piloto) es ajena a CUT-L7.
    const pilotLimits = read('supabase/migrations/160_wizard_reservation_without_pilot_limits.sql');
    for (const foreign of ['CUT-L7', 'shared_fiscal_identity', 'provider_seen_entities']) {
      assert.equal(pilotLimits.includes(foreign), false, `la 160 nombra ${foreign}: dejaría de ser ajena a CUT-L7`);
    }
    // Agente 2A (búsqueda con todos los dominios) declara la 172: estado `other_domain_pending`
    // en contact_enrichment_candidates + índice parcial (sin teléfonos, presupuesto ni HubSpot).
    assert.deepEqual(
      migrations.filter((f) => /^172_/.test(f)),
      ['172_contact_candidates_other_domain_pending.sql'],
      'la 172 tiene que ser la de «Posibles contactos con otros dominios», y sólo ella',
    );
    const otherDomainPending = read('supabase/migrations/172_contact_candidates_other_domain_pending.sql');
    for (const foreign of ['CUT-L7', 'shared_fiscal_identity', 'provider_seen_entities']) {
      assert.equal(otherDomainPending.includes(foreign), false, `la 172 nombra ${foreign}: dejaría de ser ajena a CUT-L7`);
    }
    // Ninguna 173 o superior, se llame como se llame. SALES-QUOTE-3 declara la 170 (cotizaciones y aprobadores del cotizador de Ventas: dos tablas nuevas, sólo service_role; sin teléfonos, contactos, presupuesto ni HubSpot). NO APLICADA.
    assert.equal(
      migrations.filter((f) => /^(17[4-9]|1[89]\d)_/.test(f)).length,
      0,
    );
  });

  it('M14 · § 43 · la suite está cableada al check OBLIGATORIO', () => {
    const pkg = read('package.json');
    assert.match(pkg, /"test:a1-lusha-cut-l7-shared-identity"/);
    assert.match(pkg, /cut-l7-shared-identity-correction\.test\.ts/);
    const ci = read('.github/workflows/automatic-routing-tests.yml');
    assert.match(ci, /npm run test:a1-lusha-cut-l7-shared-identity/);
  });

  it('§ 39 · CUT-L1..L5 intactos: ni página, ni reintentos, ni facturación, ni exclusión', () => {
    const contract = readCode('src/server/integrations/lusha-prospecting-contract.ts');
    assert.match(contract, /LUSHA_PROSPECTING_BILLING_BLOCK_SIZE\s*=\s*25/);
    assert.match(contract, /LUSHA_PROSPECTING_PAGE_SIZE\s*=\s*LUSHA_PROSPECTING_BILLING_BLOCK_SIZE/);
    const limits = readCode('src/server/prospect-batches/lusha-pending-review-limits.ts');
    assert.match(limits, /LUSHA_PENDING_REVIEW_MAX_PAGES\s*=\s*2/);
    const reader = readCode('src/server/agents/prospecting-toolkit/strong-identity-duplicate-match.ts');
    // El lector de identidad no sabe nada de proveedor, páginas ni créditos.
    assert.doesNotMatch(reader, /credit|page|retry|attempt|fence/i);
  });
});
