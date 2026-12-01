// Agente 2A — Contact Enrichment Toolkit Types (server-side)
// Hito 17A.1

// Re-exporta tipos compartidos para evitar duplicación
export type {
  Agent2AInput,
  CompanyCandidate,
  CompanyResolutionResult,
  ContactEnrichmentRunResult,
  ContactEnrichmentRunStatus,
  ContactCandidateStatus,
  ContactDuplicateStatus,
  ContactSource,
  ContactSeniority,
  ContactEnrichmentProviderResult,
  ContactEnrichmentSummary,
} from '@/modules/contact-enrichment/types';

// Tipos internos del toolkit — no expuestos al módulo de cliente

export interface SellUpAccountMatch {
  id: string;
  name: string;
  domain: string | null;
  country: string | null;
  country_code: string | null;
  hubspot_company_id: string | null;
  linkedin_url?: string | null;
  /** Responsable y creador: deciden si la cuenta está en el alcance de quien busca. */
  owner_id?: string | null;
  created_by?: string | null;
}

export interface HubSpotCompanyMatch {
  id: string;
  name: string | null;
  domain: string | null;
  website: string | null;
  country?: string | null;
  city?: string | null;
  /**
   * Dominio por el que se encontró, cuando es un SECUNDARIO de la ficha (fusiones). Para
   * buscar contactos se usa éste y no el principal: la ficha agrupada puede ser de otro país.
   */
  matchedAdditionalDomain?: string | null;
}

export interface CompanyResolverDeps {
  searchSellUpByAccountId?: (id: string) => Promise<SellUpAccountMatch | null>;
  searchSellUpByHubSpotId?: (hsId: string) => Promise<SellUpAccountMatch[]>;
  searchSellUpByDomain?: (domain: string) => Promise<SellUpAccountMatch[]>;
  searchSellUpByName?: (name: string) => Promise<SellUpAccountMatch[]>;
  /**
   * `null` ⇒ HubSpot no se pudo consultar (no conectado, sin token, error o
   * techo de espera agotado). Es DISTINTO de `[]`, que significa «HubSpot
   * contestó y no hay coincidencias»: el resolver solo declara
   * `skippedHubSpot` con `null`, y de eso depende que la UI avise en vez de
   * afirmar que la empresa no está en HubSpot (AGENT2A-PROD-INCIDENT).
   */
  searchHubSpot?: (opts: {
    domain?: string;
    name?: string;
  }) => Promise<HubSpotCompanyMatch[] | null>;
  /**
   * AGENT2A-HUBSPOT-ID-RESOLUTION — lee UNA empresa de HubSpot por Company ID.
   * Mismo contrato que `searchHubSpot`: `null` ⇒ no se pudo consultar;
   * `[]` ⇒ HubSpot contestó que ese ID no existe; `[empresa]` ⇒ encontrada.
   */
  getHubSpotCompanyById?: (companyId: string) => Promise<HubSpotCompanyMatch[] | null>;
  /**
   * Alcance comercial de quien busca (en cascada): las cuentas de SellUp que se ofrecen son
   * sólo las suyas o de su equipo (responsable o creador en la lista). `null`/ausente ⇒ sin
   * filtro (admin, bandera apagada o llamadas internas). Lo de HubSpot no se filtra.
   */
  sellupScopeUserIds?: readonly string[] | null;
}
