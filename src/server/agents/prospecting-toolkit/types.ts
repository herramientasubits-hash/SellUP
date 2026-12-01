/**
 * Prospecting Toolkit — Tipos base.
 *
 * Contiene los contratos de deduplicación y del catálogo de fuentes.
 * No contienen lógica. La única dependencia es el módulo hermano PURO de
 * readiness de persistencia, del que se reutiliza el contrato de resultado en
 * vez de redeclararlo aquí (dos copias del mismo tipo se desincronizan).
 */

import type { HubSpotChurnInfo } from '@/server/integrations/hubspot-free-company-policy';

import type { CandidatePersistenceOutcome } from './prospect-candidate-persistence-readiness';
import type { ApolloSubindustryCatalogTermsResolution } from './apollo-subindustry-catalog-terms-resolution';
import type { ResolveExtraBatchMetadata } from './writer-metadata-resolution';
import type { PersistedCandidateAcceptance } from './candidate-accepted-for-target-trace';
import type { GlobalIdentityClaim } from './global-identity-claims';

export type DuplicateStatus =
  | "new_candidate"
  | "existing_in_sellup"
  | "existing_in_hubspot"
  | "possible_duplicate"
  | "insufficient_data"
  | "unchecked"
  | "error";

export type DuplicateCheckInput = {
  name: string;
  legalName?: string | null;
  normalizedName?: string | null;
  website?: string | null;
  domain?: string | null;
  country?: string | null;
  countryCode?: string | null;
  taxIdentifier?: string | null;
  taxIdentifierCandidate?: string | null;
  /** Página de LinkedIn de la empresa: cuarta llave contra HubSpot (posible duplicado). */
  linkedinUrl?: string | null;
};

export type DuplicateMatch = {
  source: "sellup" | "hubspot";
  status: DuplicateStatus;
  confidence: number;
  matchedId?: string | null;
  matchedName?: string | null;
  matchedDomain?: string | null;
  matchedWebsite?: string | null;
  matchedTaxIdentifier?: string | null;
  reason: string;
  raw?: unknown;
  /**
   * HUBSPOT-FREE-POOL-SOURCE-1 — la empresa de HubSpot está LIBRE para tomarla
   * (reciclada, en bolsa, sin dueño o con dueño desactivado). Presente sólo con la
   * bandera encendida; entonces el `status` de la coincidencia ya NO es
   * `existing_in_hubspot` sino `new_candidate`, y nadie la descarta como duplicada.
   */
  hubspotFreeToTake?: HubSpotFreeToTake;
};

/** HUBSPOT-FREE-POOL-SOURCE-1 — por qué una empresa de HubSpot se puede tomar. */
export type HubSpotFreeToTake = {
  hubspotCompanyId: string;
  reason: 'recycled' | 'pool_owner' | 'no_owner' | 'deactivated_owner';
  /** Dueño actual en HubSpot (una bolsa, una persona desactivada o nadie). */
  ownerId: string | null;
  /** FEEDBACK 24-11 — fue cliente de UBITS y se fue (churn): cuándo y por qué. */
  churn?: HubSpotChurnInfo;
};

export type DuplicateCheckResult = {
  status: DuplicateStatus;
  confidence: number;
  input: DuplicateCheckInput;
  matches: DuplicateMatch[];
  summary: string;
  checkedSources: Array<"sellup" | "hubspot">;
  errors?: string[];
  /**
   * HUBSPOT-FREE-POOL-SOURCE-1 — la coincidencia con HubSpot es una empresa LIBRE:
   * se puede tomar, y al aprobar se enlaza a esa ficha de HubSpot.
   */
  hubspotFreeToTake?: HubSpotFreeToTake;
};

// ============================================================
// Catalog Context Retriever — tipos
// ============================================================

export type SearchDepth = "basic" | "standard" | "deep";

export type SourcePriority = "P0" | "P1" | "P2";

/**
 * Estado operativo formal de una fuente del catálogo (Hito 16AA.3).
 *
 * Determina programáticamente si una fuente puede usarse para discovery automático,
 * requiere acción previa, o solo es útil para validación/señal.
 *
 * - operational_verified: acceso público/API/bulk validado, lista para alimentar Inventory Engine.
 * - connection_required: alto potencial, requiere credencial/acuerdo/token/endpoint o validación ToS.
 * - pending_validation: prometedora, sin extracción mínima probada.
 * - manual_signal_only: útil como señal/gremio/evento; no usar automáticamente.
 * - validation_only: para validar o enriquecer empresas ya conocidas, no discovery masivo.
 * - discarded_paid_or_tos: no usable por costo, ToS o riesgo legal.
 * - discarded_low_value: no recomendada por bajo volumen, baja calidad o ruido.
 */
// ─── Catálogo operativo — clasificación funcional (Hito 16AK) ─────────────

export type SellupUse =
  | 'discovery'
  | 'enrichment'
  | 'legal_validation'
  | 'validation_only'
  | 'commercial_signal'
  | 'contextual_signal'
  | 'technical_container'
  | 'manual_reference'
  | 'not_for_ai_flow'
  | 'pending_classification';

export type AiFlowStatus =
  | 'connected'
  | 'connected_post_approval'
  | 'eligible_not_connected'
  | 'partial_pending_data'
  | 'source_guided'
  | 'manual_only'
  | 'signal_connected_read_only'
  | 'snapshot_persisted'
  | 'dry_run_validated'
  // Piloto controlado: snapshot productivo cargado y adapter conectado, pero el
  // flujo IA sigue en piloto controlado (NO live automático). Presentacional.
  | 'controlled_pilot'
  // Expansión limitada manual: existe política oficial de expansión limitada
  // manual-controlada (EC-SCVS-18). El operador humano puede ejecutar lotes
  // limitados bajo esa política. NO implica generación live automática ni
  // expansión completa. Presentacional.
  | 'limited_manual_expansion'
  // Pendiente diseño de integración: la fuente está clasificada e identificada,
  // pero todavía NO existe un diseño de integración. No es apta para conexión
  // inmediata. Presentacional — no habilita ningún flujo.
  | 'pending_integration_design'
  // Requiere validación: la fuente necesita validación de uso, cobertura,
  // términos y legalidad antes de considerar cualquier diseño de integración.
  // No es fuente operativa. Presentacional — no habilita ningún flujo.
  | 'requires_validation'
  // Conectada a la identidad en cada corrida: el Agente 1 usa la carga ya
  // hecha de esta fuente para completar el número fiscal por nombre de empresa
  // (Apollo, Lusha e importación). Presentacional — NO entra en
  // recommendedSources ni cambia la puntuación de candidatos.
  | 'connected_identity_in_run'
  // Conectada como capa gratuita por industria: propone empresas del país por
  // industria antes de pagar a Apollo/Lusha. Presentacional — NO entra en
  // recommendedSources ni cambia la puntuación de candidatos.
  | 'connected_free_discovery'
  // Proveedor pagado conectado al Agente 1 (Apollo, Lusha, Tavily): busca
  // empresas con créditos. Presentacional — NO entra en recommendedSources ni
  // cambia la puntuación de candidatos (los proveedores globales se piden por
  // su clave, no por este estado).
  | 'connected_paid_provider'
  | 'paused'
  | 'not_applicable'
  | 'pending_classification';

export type ConnectionMode =
  | 'wizard_discovery'
  | 'automatic_enrichment'
  | 'source_guided_query'
  | 'offline_signal'
  | 'credential_configured'
  | 'read_only_signal'
  | 'read_only_snapshot'
  // Backend conectado: reader/adapter listos contra snapshot productivo, sin
  // conexión live automática ni credenciales de usuario. Presentacional.
  | 'backend_connected'
  | 'not_connected'
  | 'not_persisted'
  | 'not_applicable';

export type CatalogSourceOperationalStatus =
  | 'operational_verified'
  | 'connection_required'
  | 'pending_validation'
  | 'dry_run_validated'
  // Validada: fuente validada con snapshot productivo cargado. Estado intermedio
  // entre pendiente y operativa-verificada; NO implica live/expansión.
  | 'validated'
  | 'partial_snapshot'
  | 'manual_signal_only'
  | 'validation_only'
  | 'discarded_paid_or_tos'
  | 'discarded_low_value'
  | 'mvp_inferred_sector';

export type CatalogSource = {
  key: string;
  name: string;
  countryCodes: string[];
  sectors: string[];
  priority: SourcePriority;
  type:
    | "official_registry"
    | "public_dataset"
    | "procurement"
    | "industry_association"
    | "commercial_provider"
    | "web_search"
    | "other";
  url?: string | null;
  automationLevel: "high" | "medium" | "low" | "manual";
  operationalStatus: CatalogSourceOperationalStatus;
  recommendedUse: string;
  limitations?: string[];
  riskNotes?: string[];
  /** Clasificación funcional: para qué sirve la fuente en SellUp */
  sellupUse?: SellupUse;
  /** Estado de la fuente en el flujo IA */
  aiFlowStatus?: AiFlowStatus;
  /** Cómo se conecta la fuente al sistema */
  connectionMode?: ConnectionMode;
  /** Texto corto de siguiente acción para UI */
  nextAction?: string;
  /**
   * Clave técnica canónica usada por los contratos de parser/staging/dry-run
   * cuando difiere de `key` (la clave del registry/UI). Se documenta para
   * reconciliar sin duplicar la fuente ni renombrar la clave existente.
   */
  canonicalTechnicalSourceKey?: string;
  /**
   * Reconciliación explícita entre la clave del registry/UI y la clave técnica
   * canónica. Presentacional/documental — no altera rutas ni contratos.
   */
  sourceKeyReconciliation?: {
    registrySourceKey: string;
    canonicalTechnicalSourceKey: string;
    reason: string;
  };
};

export type CatalogContextInput = {
  country: string;
  countryCode: string;
  industry: string;
  searchDepth?: SearchDepth;
};

export type CatalogContextResult = {
  country: string;
  countryCode: string;
  industry: string;
  searchDepth: SearchDepth;
  fiscalIdentifierLabel: string | null;
  recommendedSources: CatalogSource[];
  sectorSources: CatalogSource[];
  risks: string[];
  operatingRules: string[];
  coverageNotes: string[];
  promptContext: string;
};

// ============================================================
// Web Search Tool — tipos (Hito 3A)
// ============================================================

export type WebSearchProviderKey =
  | "mock"
  | "tavily"
  | "google_cse"
  | "brave"
  | "serpapi"
  | "exa"
  | "firecrawl"
  | "apollo_organizations"
  // Agente 1 · Fase B paso 2 — Claude con búsqueda web (piloto, flag apagado).
  | "claude";

export type WebSearchIntent =
  | "company_discovery"
  | "website_discovery"
  | "linkedin_company_discovery"
  | "source_validation";

export type WebSearchInput = {
  query: string;
  country?: string | null;
  countryCode?: string | null;
  industry?: string | null;
  intent?: WebSearchIntent;
  maxResults?: number;
  provider?: WebSearchProviderKey;
  searchDepth?: SearchDepth;
  /**
   * AGENT1-TAVILY-V2-1 § 2 — dominios que Tavily NO debe devolver
   * (`exclude_domains`, máx. 150). Sólo Tavily lo usa; los demás lo ignoran.
   */
  excludeDomains?: string[];
  /**
   * Subindustrias canónicas resueltas del catálogo (L2.7).
   * Usadas por Apollo para priorizar keywords específicas sobre el sector padre.
   * Tavily no las usa — fluye por el texto original del wizard.
   */
  subindustries?: string[];
  /**
   * CATALOG SOURCE-OF-TRUTH FINAL ADDENDUM § 2 (CASO B) — términos de
   * `subindustry_search_terms` de la versión PUBLICADA, ya resueltos.
   *
   * Viajan como dato porque la ruta de construcción de la consulta es pura: la única
   * lectura ocurre una vez por corrida en la frontera del wizard
   * (`loadApolloSubindustryCatalogTerms`), con el mismo cliente que resolvió la
   * selección. Llevan consigo la versión y el digest de origen, y el gate del § 3
   * exige que esa versión sea la MISMA con la que se resolvió la selección antes de
   * permitir cualquier gasto.
   *
   * Tavily no los usa.
   */
  subindustryCatalogTerms?: ApolloSubindustryCatalogTermsResolution | null;
  /**
   * § 3 — versión del catálogo con la que se resolvió la SELECCIÓN del usuario
   * (`active_industry_catalog.catalog_version`, la misma que `resolveWizardCatalog`
   * verifica). Es el lado izquierdo del invariante
   * `selection_catalog_version == search_term_catalog_version`.
   */
  selectionCatalogVersion?: string | null;
  /**
   * Tokens comerciales extraídos del criterio adicional libre del usuario (L2.7).
   * Producidos por parseAdditionalCriteriaTokens en wizard-context-normalizer.ts.
   * Usados por Apollo para enriquecer q_organization_keyword_tags con señales del usuario.
   * Tavily no los usa — sigue con el texto original.
   */
  additionalCriteriaTokens?: string[];
  /**
   * L2.11: Umbral mínimo de empleados derivado del ICP del wizard.
   * Cuando está presente, Apollo Organization Search incluye organization_num_employees_ranges
   * con todos los rangos desde este umbral en adelante.
   * Null/undefined → no se envía filtro de tamaño.
   */
  targetEmployeeThreshold?: number | null;
  /**
   * A1-APOLLO-QUERY-QUALITY-V3-A § 2 — familia semántica de la macro industria
   * que ESTA búsqueda emite.
   *
   * Sólo la consume la taxonomía macro (`resolveApolloMacroIndustryRequest`).
   * Ausente o desconocida ⇒ la consulta se redacta con el conjunto completo de
   * términos específicos, como antes del hito. Tavily no la usa.
   */
  macroQueryVariantKey?: string | null;
};

export type WebSearchResult = {
  title: string;
  url: string;
  snippet?: string | null;
  source?: string | null;
  rank: number;
  provider: WebSearchProviderKey;
  confidence?: number | null;
  metadata?: Record<string, unknown>;
};

export type WebSearchOutput = {
  provider: WebSearchProviderKey;
  query: string;
  results: WebSearchResult[];
  resultsCount: number;
  skipped: boolean;
  skipReason?: string | null;
  estimatedCostUsd?: number | null;
  metadata?: Record<string, unknown>;
};

// ============================================================
// Candidate Scorer — tipos (Hito 3C)
// ============================================================

export type CandidateQualityLabel =
  | "high_quality_new"
  | "needs_review"
  | "duplicate"
  | "insufficient_data"
  | "discard";

export type CandidateRecommendedAction =
  | "approve_for_review"
  | "review_manually"
  | "exclude_existing"
  | "enrich_before_review"
  | "discard";

export type CandidateScoringInput = {
  name: string;
  legalName?: string | null;
  country?: string | null;
  countryCode?: string | null;
  industry?: string | null;
  subsector?: string | null;
  city?: string | null;
  region?: string | null;
  website?: string | null;
  domain?: string | null;
  linkedinCompanyUrl?: string | null;
  taxIdentifier?: string | null;
  companySize?: string | null;
  sourcePrimary?: string | null;
  sourcePriority?: SourcePriority | null;
  reasonForFit?: string | null;
  websiteVerification?: WebsiteVerificationOutput | null;
  duplicateCheck?: DuplicateCheckResult | null;
  catalogContext?: CatalogContextResult | null;
  /** Source title from search result — used for commercial fit calibration (v1.11) */
  sourceTitle?: string | null;
  /** Source snippet from search result — used for commercial fit calibration (v1.11) */
  sourceSnippet?: string | null;
  /** Country evidence level — used for commercial fit calibration (v1.11) */
  countryEvidenceLevel?: 'strong' | 'weak' | 'query_only' | null;
};

export type CandidateScoreBreakdown = {
  existenceSignals: number;
  websiteSignals: number;
  duplicateSignals: number;
  sourceSignals: number;
  fitSignals: number;
  completenessSignals: number;
  penalties: number;
};

/** Commercial fit calibration breakdown — v1.11 */
export type FitBreakdown = {
  product_fit: number;
  country_fit: number;
  b2b_signal: number;
  duplicate_penalty: number;
  country_evidence_penalty: number;
  generic_agency_penalty: number;
  commercial_calibration_delta: number;
  final_fit_score: number;
  fit_label: 'high' | 'medium' | 'low' | 'reject';
  fit_reasons: string[];
  fit_penalties: string[];
};

export type CandidateScoringOutput = {
  confidenceScore: number;
  fitScore: number;
  dataCompletenessScore: number;
  qualityLabel: CandidateQualityLabel;
  recommendedAction: CandidateRecommendedAction;
  breakdown: CandidateScoreBreakdown;
  reasons: string[];
  warnings: string[];
  blockers: string[];
  fitBreakdown?: FitBreakdown | null;
  metadata?: Record<string, unknown>;
};

// ============================================================
// LinkedIn Company Enrichment — tipos (Hito v1.15)
// ============================================================

export type LinkedInEnrichmentStatus =
  | 'not_found'
  | 'found'
  | 'ambiguous'
  | 'rejected'
  | 'skipped';

export type LinkedInEnrichmentSignals = {
  name_match: boolean;
  domain_match: boolean;
  country_match: boolean;
  is_company_page: boolean;
};

export type LinkedInEnrichmentSource =
  | 'provided_search_result'
  | 'existing_candidate_metadata'
  | 'manual_input'
  | 'tavily_linkedin_search'
  | 'mock_linkedin_search'
  | 'controlled_linkedin_search'
  // v1.16K-R: company LinkedIn URL returned by Apollo's organization search.
  // Cost-zero — the URL is already in the Apollo payload; we only preserve it.
  | 'apollo'
  // v1.16K-R-G: LinkedIn URL found by fetching the company's official website.
  // Cost-zero — no external search API. Runs before Tavily as a free first pass.
  | 'website_social_link'
  | 'future_provider'
  | 'none';

export type LinkedInEnrichmentMetadata = {
  enabled: boolean;
  status: LinkedInEnrichmentStatus;
  company_url?: string | null;
  normalized_company_slug?: string | null;
  confidence: number;
  match_reason?: string | null;
  signals?: LinkedInEnrichmentSignals | null;
  warnings: string[];
  source: LinkedInEnrichmentSource;
  checked_at: string;
  // v1.16K-R-H: present when status=ambiguous and company_url is a valid company page.
  // Signals that the URL is a reviewable suggestion, not a confirmed match.
  review_required?: boolean;
  suggestion_type?: 'linkedin_company_candidate';
};

// ============================================================
// Prospecting Pipeline — tipos (Hito 4)
// ============================================================

export type ProspectingPipelineInput = {
  country: string;
  countryCode: string;
  industry: string;
  searchDepth?: SearchDepth;
  targetCount?: number;
  webSearchProvider?: WebSearchProviderKey;
  mode?: 'single_query' | 'multi_query' | 'tavily_llm_evaluator';
  maxResultsPerQuery?: number;
  /** When true, runs the LLM evaluator on Tavily raw results before candidate scoring. */
  useLLMEvaluator?: boolean;
  /** Optional query overrides for multi-query mode. When provided, these queries
   * replace the standard buildCleanMultiQueryDiscoveryQueries output.
   * Used by the incremental search orchestrator (Hito 16T.1). */
  queryOverrides?: string[];
  /**
   * AGENT1-TAVILY-V2-1 § 2 — dominios que Tavily NO debe devolver
   * (`exclude_domains`, máx. 150). Sólo Tavily lo usa; los demás lo ignoran.
   */
  excludeDomains?: string[];
  /** Contexto de uso económico por ronda. Asignado server-side; no proviene del cliente. */
  usageContext?: import('./tavily-usage-logging').TavilyUsageContext | null;
  /** Subindustrias canónicas del catálogo (L2.7). Solo para Apollo; Tavily las ignora aquí. */
  subindustries?: string[];
  /**
   * CATALOG SOURCE-OF-TRUTH FINAL ADDENDUM § 2 — términos de la versión publicada, ya
   * resueltos, y la versión con la que se resolvió la selección. Se transportan sin
   * interpretarlos hasta `WebSearchInput`; sólo Apollo los consume.
   */
  subindustryCatalogTerms?: ApolloSubindustryCatalogTermsResolution | null;
  selectionCatalogVersion?: string | null;
  /** Tokens del criterio adicional del usuario (L2.7). Solo para Apollo; Tavily los ignora. */
  additionalCriteriaTokens?: string[];
  /**
   * A1-APOLLO-EMPLOYEE-FILTER-200-1 § 3 — umbral mínimo de empleados del ICP.
   * Se transporta sin interpretarlo hasta `WebSearchInput`; sólo Apollo lo consume.
   */
  targetEmployeeThreshold?: number | null;
  /**
   * AGENT1-APOLLO-DEFAULT-PATH-NET-NEW-PAGINATION — opciones opacas del
   * provider Apollo (netNewTarget, evaluateCandidateAcceptance, valla durable
   * de página, resume). Se transportan sin interpretarlas hasta
   * `dispatchToProvider`; sólo `apollo_organizations` las consume, cualquier
   * otro provider las ignora. Ausente ⇒ comportamiento previo al corte, byte
   * a byte (una invocación = una página).
   */
  apolloSearchOptions?:
    | import('./web-search-providers/apollo-organizations-search-provider').ApolloOrgsSearchOptions
    | null;
};

/**
 * De dónde salió el nombre de la candidata.
 *
 * X6.11-B añade `provider_structured`: el proveedor entregó un nombre de base
 * de datos y se transcribió tal cual. No es una inferencia — por eso se
 * distingue de las tres heurísticas de título web, y por eso permite auditar
 * qué candidatas dejaron de pasar por ellas.
 */
export type NameInferenceSource =
  | 'title_prefix'
  | 'domain'
  | 'title_fallback'
  | 'provider_structured';

export type ProspectingPipelineCandidate = {
  name: string;
  /** Raw name before normalization (Hito 16W.2). Present only when wasNormalized is true. */
  originalName?: string | null;
  website: string | null;
  domain: string | null;
  country: string;
  countryCode: string;
  industry: string;
  sourceUrl: string | null;
  sourceTitle: string | null;
  sourceSnippet: string | null;
  /**
   * AGENT1-SUPPLIER-SEARCH-1 — por qué esta empresa encaja en una búsqueda de
   * «Proveedores de una empresa»: a quién le vende y la página que lo prueba. Sólo
   * trazabilidad para quien revisa; nunca identidad. Ausente en el resto.
   */
  relationshipEvidence?: CandidateRelationshipEvidence | null;
  inferredNameSource?: NameInferenceSource | null;
  websiteVerification: WebsiteVerificationOutput | null;
  duplicateCheck: DuplicateCheckResult | null;
  scoring: CandidateScoringOutput;
  /** Company size hint — snake_case variant (v1.16J.1). Used by ICP Size Gate resolver (Fuente 2). */
  company_size?: string | number | null;
  /** Company size hint — camelCase variant (v1.16J.1). Used by ICP Size Gate resolver (Fuente 2). */
  companySize?: string | number | null;
  /** Employee count hint — snake_case variant (v1.16J.1). Used by ICP Size Gate resolver (Fuente 2). */
  employee_count?: number | string | null;
  /** Employee count hint — camelCase variant (v1.16J.1). Used by ICP Size Gate resolver (Fuente 2). */
  employeeCount?: number | string | null;
  /** Present when the candidate was created via the LLM evaluator pipeline (Hito 16H). */
  llmEvaluation?: import('./llm-evaluator-types').LLMEvaluationMetadata | null;
  /** Query trazabilidad: identifica qué query generó este candidato (Hito 16Z.2). */
  searchTrace?: SearchTrace | null;
  /**
   * A1-APOLLO-LINKEDIN-EMPLOYEES-1 — LinkedIn empresarial y número de empleados
   * tal como los devolvió Apollo, con su estado y procedencia.
   *
   * Antes existía `employee_count` pero NADIE lo poblaba y no había campo alguno
   * para el LinkedIn: los dos valores morían en el constructor del candidato y el
   * writer los reportaba como «el proveedor no los devolvió». Este campo es el
   * puente que faltaba entre el payload del proveedor y la persistencia.
   */
  providerCompanyFields?: import('./apollo-company-fields-mapping').ApolloCompanyFieldsCapture | null;
  /** LinkedIn empresarial canónico, plano, para los consumidores que sólo leen la URL. */
  companyLinkedInUrl?: string | null;
  /**
   * AGENT1-STRUCTURAL-OWNERSHIP-TRANSPORT-X6.10-B — alias de dominio que el
   * PROVEEDOR declara para esta organización (`all_domains` de Apollo).
   *
   * Es la evidencia que consume `evaluateStructuralDomainOwnership`, y viaja con
   * el candidato porque el gate de ownership corre sobre el CANDIDATO, no sobre
   * el resultado de búsqueda. Antes moría en `normalizeApolloOrg`.
   *
   * `undefined` cuando la modalidad no lo produce; `[]` cuando el proveedor no
   * lo aportó. Ninguno de los dos se rellena con suposiciones, y ninguno de los
   * dos cambia hoy el desenlace de una candidata: X6.10-B transporta y observa.
   */
  providerDomainAliases?: readonly string[] | null;
  /**
   * AGENT1-APOLLO-NULL-DOMAIN-IDENTITY-1 § 7 — id de organización que Apollo
   * emitió para este candidato.
   *
   * Viaja CON el candidato porque es la identidad estable de una organización
   * que Apollo devolvió SIN dominio. Antes moría en `result.metadata` y el
   * writer, que sólo veía `domain`, componía `identity_key='domain:apollo.io'`
   * —el dominio fabricado desde la URL de perfil— para todas ellas por igual.
   * `null`/ausente en candidatos que no vienen de Apollo: su comportamiento no
   * cambia.
   */
  apolloOrganizationId?: string | null;
  /**
   * Estado de la evidencia sectorial cuando la modalidad la calcula (Apollo dos
   * rondas). `undefined` cuando el camino no la evalúa: la regla de completitud
   * es fail-closed, así que la ausencia nunca cuenta como confirmada.
   */
  sectorEvidenceState?:
    | import('./apollo-two-round/enrichment-ranking').CandidateSectorEvidenceState
    | null;
  /**
   * A1-APOLLO-QUALITY-PERSISTENCE-HARDENING-1 § 4 — ciudad, clasificación de
   * subindustria y procedencia tal como el enrichment las devolvió.
   *
   * Existe porque el perfil enriquecido moría en `metadata.apollo_profile` del
   * resultado de búsqueda: la corrida `be181d2d` pagó cinco enrichments y
   * persistió dos candidatos con `city`, `subindustry`, `sector_code` y
   * `classification_*` en null. Este campo es el puente entre lo que se compró y
   * lo que se guarda.
   *
   * NO transporta el número de empleados ni el LinkedIn empresarial: esos dos los
   * cubre A1-APOLLO-LINKEDIN-EMPLOYEES-1 por su propia vía, y duplicar la
   * escritura de una columna desde dos rutas es cómo se consiguen dos verdades.
   *
   * `undefined` cuando el camino no ejecuta enrichment de organización: la
   * ausencia nunca se rellena con suposiciones.
   */
  providerEnrichmentCapture?:
    | import('./apollo-enrichment-persistence-capture').ApolloEnrichmentPersistenceCapture
    | null;
  /**
   * AGENT1-APOLLO-SHARED-INTAKE-ADOPTION-1 — official-source identity (tax
   * ID / legal name) produced by the shared, provider-neutral intake seam
   * (`@/server/agents/prospect-intake`) via
   * `deriveOfficialIdentityForApolloCandidate`. `undefined` when the seam
   * did not run for this candidate; `strongIdentityAvailable: false` when it
   * ran but found no strong match — never invented.
   */
  officialSourceIdentity?: {
    officialSourceMetadata: ReturnType<
      typeof import('@/server/agents/prospect-intake').buildOfficialSourceEnrichmentMetadata
    >;
    typedColumns: ReturnType<
      typeof import('@/server/agents/prospect-intake').buildOfficialSourceTypedColumns
    >;
    strongIdentityAvailable: boolean;
  } | null;
};

export type ProspectingPipelineSummary = {
  requested: number;
  searched: number;
  returned: number;
  highQualityNew: number;
  needsReview: number;
  duplicates: number;
  insufficientData: number;
  discarded: number;
  unchecked: number;
};

export type ProspectingPipelineOutput = {
  input: ProspectingPipelineInput;
  catalogContext: CatalogContextResult;
  searchQuery: string;
  webSearch: WebSearchOutput;
  candidates: ProspectingPipelineCandidate[];
  summary: ProspectingPipelineSummary;
  warnings: string[];
  metadata?: Record<string, unknown>;
};

// ============================================================
// Candidate Writer — tipos (Hito 5)
// ============================================================

export type CandidateWriterSource = "agent_1" | "mock" | "web_search";

export type CandidateWriterStatus =
  | "success"
  | "partial_success"
  | "failed"
  | "dry_run";

export type CandidateWriterInput = {
  pipelineOutput: ProspectingPipelineOutput;
  triggeredByUserId?: string | null;
  ownerId?: string | null;
  batchName?: string | null;
  source?: CandidateWriterSource;
  dryRun?: boolean;
  extraBatchMetadata?: Record<string, unknown> | null;
  /**
   * AGENT1-LOCAL-CUT8 · DECISIÓN B — metadata ADITIVA que sólo puede resolverse
   * cuando el resultado del writer ya se conoce.
   *
   * 🔴 Es hermana de `extraBatchMetadata`, no su sustituta: aquélla lleva hechos
   * previos a la corrida, ésta lleva hechos que dependen de lo que la corrida
   * escribió. Se invoca UNA vez, dentro de la publicación de metadata que el
   * writer ya hacía; NO abre una segunda escritura sobre `prospect_batches`.
   * Omitida = comportamiento byte-for-byte previo al corte.
   */
  resolveExtraBatchMetadata?: ResolveExtraBatchMetadata | null;
  /**
   * When provided, the writer reuses this batch instead of creating a new one.
   * The batch must exist, belong to the requesting user, have source='agent_1',
   * and be in a state compatible with receiving pipeline results ('draft' or 'generating').
   * The existing metadata is preserved and merged with the pipeline metadata.
   * Internal-only — not exposed to any UI or external client.
   */
  existingBatchId?: string | null;
  /**
   * Maximum number of candidates to persist in this run (Hito 16AB.43.27).
   * Candidates are ranked before applying the cap.
   * When undefined, all eligible candidates are persisted (legacy behavior).
   */
  targetPersistibleCandidates?: number | null;
  /**
   * AGENT1-DELIVERY-CAP-1 — máximo de empresas que UNA escritura entrega a un
   * vendedor (`resolveMaxDeliveredCandidates`). Completas primero. Lo que no cabe
   * no se persiste ni se reclama. Ausente/`null` ⇒ sin tope (X6.13).
   */
  maxDeliveredCandidates?: number | null;
  /**
   * AGENT1-COMPANY-BANK-FIRST-1 — `true` ⇒ el escritor NO sella el estado del lote
   * (`ready_for_review` / `completed` / `failed`). Lo usa el banco cuando escribe
   * ANTES que el resto de la búsqueda: las piernas siguientes adoptan el lote sólo
   * si sigue en `draft`/`generating`. La metadata sí se escribe.
   */
  holdBatchStatus?: boolean;
  /**
   * AGENT1-COMPANY-BANK-FIRST-1 — las filas son de Apollo aunque esta escritura no
   * sea una búsqueda de Apollo (vienen del banco): `source_primary = 'apollo'` y
   * su rastro de proveedor, como cuando las escribió la corrida original.
   */
  candidateProvenance?: 'apollo' | null;
};

export type CandidateWriterSkipped = {
  name: string;
  reason: string;
  domain?: string | null;
  previous_candidate_ids?: string[];
  previous_batch_ids?: string[];
  searchTrace?: SearchTrace | null;
};

export type CandidateWriterOutput = {
  dryRun: boolean;
  batchId: string | null;
  candidatesCreated: number;
  candidatesSkipped: number;
  createdCandidateIds: string[];
  skipped: CandidateWriterSkipped[];
  status: CandidateWriterStatus;
  errors: string[];
  /**
   * A1-APOLLO-PERSISTENCE-READINESS-4 § 7 — resultado REAL de la escritura.
   *
   * Antes, un INSERT fallido sólo dejaba rastro en `skipped` con el mensaje
   * crudo del motor, que no encajaba en ningún bucket de descarte y por tanto
   * desaparecía: la corrida terminaba indistinguible de un vacío legítimo.
   * Estas cifras hacen la diferencia explícita y viajan hasta la UI.
   */
  persistence: CandidatePersistenceOutcome;
  /**
   * 🔴 A1-APOLLO-ACCEPTED-FOR-TARGET-TRACEABILITY § D.1 — el veredicto de
   * aceptación de CADA fila escrita, emparejado con su `candidateId`.
   *
   * Existía ya como decisión (`targetEligibility.countsTowardTarget`) y como
   * CONTADOR (`persistence.completeValidCandidates`), pero no como par. Sin el
   * par, «¿fue aceptada ESTA empresa?» sólo se podía responder dividiendo un
   * agregado, que es exactamente la inferencia que D.1 prohíbe.
   *
   * Aditivo y OBSERVACIONAL: ningún consumidor existente lo lee, y el contador
   * sigue siendo la autoridad que gobierna el objetivo.
   *
   * 🔴 OPCIONAL a propósito, y con una guarda estática que lo compensa. Hacerlo
   * obligatorio forzaba a declararlo en ~10 dobles de prueba de hitos ajenos a
   * D.1 —un diff grande en ficheros que este corte no toca— sin ganar nada
   * funcional. Que el writer REAL lo rellene siempre lo fija una guarda estática
   * sobre su código, no el compilador: ver la suite de D.1 § I.
   */
  acceptedForTargetByCandidate?: readonly PersistedCandidateAcceptance[];
  /**
   * AGENT1-DELIVERY-CAP-STAYS-FREE-1 — empresas elegibles que el tope de ENTREGA
   * dejó fuera (no persistidas, no reclamadas). El llamador las registra en
   * «Descartadas» (`target_cap_reached`) para que la exclusión de Apollo NO las
   * oculte 30 días: tienen que quedar libres para otro vendedor.
   */
  deliveryCappedCompanies?: readonly DeliveryCappedCompany[];
};

export type DeliveryCappedCompany = {
  name: string;
  domain: string | null;
  linkedinUrl: string | null;
  countryCode: string | null;
  /**
   * AGENT1-COMPANY-BANK — lo que el banco necesita. Opcionales: los dobles de
   * prueba anteriores no los traen y la ruta de «Descartadas» no los lee.
   */
  providerOrganizationId?: string | null;
  /** `true` ⇒ completa (entra al banco como `ready`). */
  countsTowardTarget?: boolean;
  /** Las MISMAS claves de reclamo global que la fila habría tomado al persistirse. */
  claims?: readonly GlobalIdentityClaim[];
  /**
   * AGENT1-COMPANY-BANK-FIRST-1 — el candidato completo (acotado) para que el
   * banco pueda entregarlo antes que cualquier proveedor. `null` si no cabe.
   */
  bankCandidate?: Record<string, unknown> | null;
};

// Combined output for runAndWriteProspectingPipeline
export type ProspectingPipelineWriteOutput = {
  pipeline: ProspectingPipelineOutput;
  writer: CandidateWriterOutput;
};

// ============================================================
// Website Verifier — tipos (Hito 3B)
// ============================================================

export type WebsiteVerificationStatus =
  | "verified"
  | "inferred"
  | "mismatch"
  | "not_found"
  | "error";

export type WebsiteVerificationInput = {
  candidateName: string;
  websiteOrDomain?: string | null;
  country?: string | null;
  countryCode?: string | null;
  expectedDomain?: string | null;
  timeoutMs?: number;
};

export type WebsiteVerificationOutput = {
  status: WebsiteVerificationStatus;
  website: string | null;
  domain: string | null;
  finalUrl: string | null;
  finalDomain: string | null;
  httpStatus: number | null;
  redirected: boolean;
  redirectChain: string[];
  title?: string | null;
  metaDescription?: string | null;
  evidence: string[];
  confidence: number;
  skipped: boolean;
  skipReason?: string | null;
  error?: string | null;
  metadata?: Record<string, unknown>;
};

// ============================================================
// Search Trace — tipos (Hito 16Z.2)
// ============================================================

export type SearchQueryType =
  | 'standard'
  | 'expanded'
  | 'source_guided'
  | 'override'
  | 'unknown';

export type SearchTrace = {
  query_text: string;
  query_type: SearchQueryType;
  query_source_key: string | null;
  round_number?: number;
  provider_rank?: number;
};

// ============================================================
// Multi-Query Web Search — tipos (Hito 12B)
// ============================================================

export type MultiQuerySearchInput = {
  country: string;
  countryCode?: string | null;
  industry: string;
  provider?: WebSearchProviderKey;
  queries?: string[];
  maxResultsPerQuery?: number;
  targetCount?: number;
  searchDepth?: SearchDepth;
  /**
   * AGENT1-TAVILY-V2-1 § 2 — dominios que Tavily NO debe devolver
   * (`exclude_domains`, máx. 150). Sólo Tavily lo usa; los demás lo ignoran.
   */
  excludeDomains?: string[];
  /** Contexto de uso económico por ronda. Asignado server-side; no proviene del cliente. */
  usageContext?: import('./tavily-usage-logging').TavilyUsageContext | null;
  /** Subindustrias canónicas del catálogo (L2.7). Solo para Apollo; Tavily las ignora. */
  subindustries?: string[];
  /**
   * CATALOG SOURCE-OF-TRUTH FINAL ADDENDUM § 2 — términos de la versión publicada, ya
   * resueltos, y la versión de la selección. Último tramo antes de `WebSearchInput`.
   */
  subindustryCatalogTerms?: ApolloSubindustryCatalogTermsResolution | null;
  selectionCatalogVersion?: string | null;
  /** Tokens del criterio adicional del usuario (L2.7). Solo para Apollo; Tavily los ignora. */
  additionalCriteriaTokens?: string[];
  /**
   * A1-APOLLO-EMPLOYEE-FILTER-200-1 § 3 — umbral mínimo de empleados del ICP.
   * Último tramo antes de `WebSearchInput`. Sólo Apollo lo consume.
   */
  targetEmployeeThreshold?: number | null;
  /**
   * AGENT1-APOLLO-DEFAULT-PATH-NET-NEW-PAGINATION — ver `ProspectingPipelineInput`.
   * Se reenvía tal cual a `dispatchToProvider` por cada query Apollo de esta
   * invocación; Tavily y mock la ignoran.
   */
  apolloSearchOptions?:
    | import('./web-search-providers/apollo-organizations-search-provider').ApolloOrgsSearchOptions
    | null;
};

export type MultiQueryQueryResult = {
  query: string;
  rawResultsCount: number;
  keptCount: number;
  filteredOutCount: number;
  skipped: boolean;
  skipReason?: string | null;
};

export type MultiQuerySearchResultEntry = WebSearchResult & {
  originQuery: string;
};

export type MultiQueryWebSearchOutput = {
  queryResults: MultiQueryQueryResult[];
  rawResultsCount: number;
  dedupedResultsCount: number;
  filteredOutCount: number;
  keptCount: number;
  results: MultiQuerySearchResultEntry[];
  estimatedCreditCount: number;
  metadata?: Record<string, unknown>;
};

// ============================================================
// Search Strategy v1.8 — Source Catalog vs Search Strategy Separation
// ============================================================

/**
 * Rol de discovery asignado a una fuente del catálogo.
 *
 * - discovery_seed: fuente primaria de discovery (genera candidatos directamente)
 * - sector_signal: señal sectorial válida, puede guiar queries de búsqueda
 * - validation_only: solo para validar empresas ya encontradas (alias de legal_registry para fuentes no legales)
 * - enrichment_only: solo para enriquecer post-discovery, no genera prospectos
 * - legal_registry: registro legal/NIT, no discovery comercial
 * - contextual_signal: señal contextual/gremial, puede orientar queries pero no es seed
 * - manual_signal_only: solo uso manual, no automático
 * - blocked_from_discovery: excluida explícitamente del discovery
 */
export type SourceDiscoveryRole =
  | 'discovery_seed'
  | 'sector_signal'
  | 'validation_only'
  | 'enrichment_only'
  | 'legal_registry'
  | 'contextual_signal'
  | 'manual_signal_only'
  | 'blocked_from_discovery';

export type SourceRoleDecision = {
  sourceKey: string;
  sourceName: string;
  role: SourceDiscoveryRole;
  /** True solo para discovery_seed — puede generar prospectos directamente */
  allowedForDiscovery: boolean;
  /** True para discovery_seed, sector_signal y contextual_signal no pausados */
  allowedForSourceGuidedQueries: boolean;
  reason: string;
};

/**
 * Estrategia de búsqueda materializada para una combinación país/industria/subindustria.
 * Separa explícitamente qué fuentes sirven para discovery vs enrichment vs validación.
 */
export type SearchStrategyV1 = {
  version: 'search_strategy_v1_8';
  countryCode: string;
  industry: string;
  subindustries: string[];
  fintechSignal: boolean;
  b2gSignal: boolean;
  sourceRoles: {
    discovery_seed: string[];
    sector_signal: string[];
    validation_only: string[];
    enrichment_only: string[];
    legal_registry: string[];
    contextual_signal: string[];
    manual_signal_only: string[];
    blocked_from_discovery: string[];
  };
  sourceDecisions: SourceRoleDecision[];
  queryStrategy: {
    /** Source keys (catálogo + intents virtuales) permitidos para source-guided queries */
    sourceGuidedQuerySeeds: string[];
    /** Source keys bloqueados de cualquier generación de queries */
    blockedSourceKeys: string[];
    fintechGated: boolean;
    b2gConditional: boolean;
  };
  evidenceRequirements: {
    requiresOfficialCompanySite: boolean;
    requiresCountryEvidence: boolean;
    allowsQueryOnlyCountry: boolean;
    queryOnlyConfidenceCap: number;
    blocksMediaDirectoriesMarketplaces: boolean;
  };
};

/** La relación que justifica a un candidato de «Proveedores» o «Competidores». */
export type CandidateRelationshipEvidence = {
  kind: 'supplier_of' | 'competitor_of';
  referenceCompanyName: string;
  /** Página que prueba la relación (caso de éxito, «nuestros clientes»…). */
  evidenceUrl: string | null;
  /** Frase de esa página. */
  evidence: string | null;
};
