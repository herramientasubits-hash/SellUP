/**
 * structured-source-canonical-dedupe.ts — segunda opinión de duplicados para las
 * fuentes públicas (catálogos por país).
 *
 * FEEDBACK 11-12 (México Retail, egarcia 20:10) — «GRUPO TRACSA» (grupotracsa.mx) entró
 * como «Sin coincidencia en HubSpot ni en SellUp» aunque HubSpot tenía «Tracsa Cat»
 * (tracsa.com.mx), de Sebastián Mejía con actividad del 07-12. El escritor de fuentes
 * públicas usaba sólo su chequeo comercial (NIT y dominio exacto) y no veía nada de lo
 * que sí ven los demás caminos: misma marca y país, subdominios, dominios de SellUp,
 * «Ya es tuya en HubSpot» y la regla de 90 días de las recicladas.
 *
 * Cuando el chequeo comercial no encuentra nada, se pide el chequeo canónico
 * (`checkCompanyDuplicate`) y su veredicto se traduce aquí. Puro, para probarlo sin red.
 */

import type { DuplicateCheckResult, DuplicateMatch } from './types';
import {
  findStrongIdentityDuplicateMatch,
  findWeakIdentityDuplicateMatch,
} from './strong-identity-duplicate-match';

export type StructuredCanonicalVerdict =
  /** Ya existe (SellUp o HubSpot tomada): no entra a «Por revisar». */
  | 'duplicate'
  /** Hay un indicio: entra a revisión como posible duplicado. */
  | 'possible'
  /** Está en HubSpot pero libre: entra y al aprobar se enlaza a esa ficha. */
  | 'free'
  /** Nada nuevo que decir: manda el chequeo comercial. */
  | 'none';

export type StructuredCanonicalOpinion = {
  verdict: StructuredCanonicalVerdict;
  summary: string | null;
  matches: Array<Record<string, unknown>>;
  /** Igual que el escritor común: `metadata.hubspot_free_pool`. */
  hubspotFreePool: Record<string, unknown> | null;
};

const NONE: StructuredCanonicalOpinion = { verdict: 'none', summary: null, matches: [], hubspotFreePool: null };

function toDcMatch(match: DuplicateMatch): Record<string, unknown> {
  return {
    source: match.source,
    status: match.status,
    confidence: match.confidence,
    matched_name: match.matchedName ?? null,
    matched_domain: match.matchedDomain ?? null,
    matched_website: match.matchedWebsite ?? null,
    matched_id: match.matchedId ?? null,
    reason: match.reason,
  };
}

function freePoolMetadata(result: DuplicateCheckResult): Record<string, unknown> | null {
  const free = result.hubspotFreeToTake;
  if (!free) return null;
  return {
    company_id: free.hubspotCompanyId,
    reason: free.reason,
    owner_id: free.ownerId,
    ...(free.churn ? { ex_customer: { churned_at: free.churn.churnedAt, churn_reason: free.churn.reason } } : {}),
  };
}

/** Traduce el veredicto canónico a lo que entiende el escritor de fuentes públicas. */
export function resolveStructuredCanonicalOpinion(result: DuplicateCheckResult | null): StructuredCanonicalOpinion {
  // Un fallo del chequeo canónico no cambia lo que ya dijo el comercial.
  if (!result || result.status === 'error' || result.status === 'unchecked') return NONE;
  const context = { candidateDomain: result.input?.domain ?? null };
  const relevant = result.matches.filter((m) => m.status !== 'new_candidate' || m.source === 'hubspot');

  const strongSellUp = findStrongIdentityDuplicateMatch(result.matches, 'sellup', context);
  const strongHubSpot = findStrongIdentityDuplicateMatch(result.matches, 'hubspot', context);
  const takenHubSpot = strongHubSpot && strongHubSpot.status !== 'new_candidate' ? strongHubSpot : null;
  if (strongSellUp || takenHubSpot) {
    const decisive = (strongSellUp ?? takenHubSpot) as DuplicateMatch;
    return {
      verdict: 'duplicate',
      summary: `Ya existe: ${decisive.reason}`,
      matches: relevant.map(toDcMatch),
      hubspotFreePool: null,
    };
  }

  const weak =
    findWeakIdentityDuplicateMatch(result.matches, 'hubspot', context) ??
    findWeakIdentityDuplicateMatch(result.matches, 'sellup', context);
  if (weak && weak.status !== 'new_candidate') {
    return {
      verdict: 'possible',
      summary: `Posible duplicado: ${weak.reason}`,
      matches: relevant.map(toDcMatch),
      hubspotFreePool: null,
    };
  }

  const freePool = freePoolMetadata(result);
  if (freePool) {
    return { verdict: 'free', summary: result.summary, matches: relevant.map(toDcMatch), hubspotFreePool: freePool };
  }
  return NONE;
}
