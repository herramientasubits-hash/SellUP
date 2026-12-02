// Agente 2A — Contact Enrichment Types
// Hito 17A.2A — Snapshot de contactos existentes

// Type-only import (borrado en compilación): el contrato de evidencia de
// identidad vive junto a su lógica pura en el toolkit del servidor. No
// arrastra código de servidor al bundle del cliente.
import type { LushaPersonIdentityEvidenceV1 } from '@/server/agents/contact-enrichment-toolkit/lusha-person-identity-evidence';
import type { ApolloPersonIdentityObservationV1 } from '@/server/agents/contact-enrichment-toolkit/apollo-person-identity-observation';
import type { PhoneType, PhoneSource } from '@/server/agents/contact-enrichment-toolkit/phone-classification';
import type { CurrentEmploymentCheck } from './current-employment-check';

export type { LushaPersonIdentityEvidenceV1, ApolloPersonIdentityObservationV1 };
export type { PhoneType, PhoneSource };

export type ContactEnrichmentRunStatus =
  | 'pending'
  | 'resolving'
  | 'ready_to_enrich'
  | 'enriching'
  | 'ready_for_review'
  | 'completed'
  | 'failed'
  | 'superseded';

export type ContactCandidateStatus =
  | 'pending_review'
  | 'approved'
  | 'discarded'
  | 'duplicate'
  /**
   * Propuesta 01-12 (migración 172) — «Posibles contactos con otros dominios»: Lusha la trajo con
   * un dominio que no es de la empresa y cumple el perfil. Sin revelar; NO sale en «Por revisar».
   */
  | 'other_domain_pending';

export type ContactDuplicateStatus =
  | 'unchecked'
  | 'no_match'
  | 'possible_duplicate'
  | 'exact_duplicate';

export type ContactSource = 'apollo' | 'lusha' | 'hubspot' | 'manual' | 'mock';

export type ContactSeniority =
  | 'c_level'
  | 'vp'
  | 'director'
  | 'manager'
  | 'individual_contributor'
  | 'unknown';

export interface Agent2AInput {
  companyName?: string;
  companyDomain?: string;
  companyCountryCode?: string;
  hubspotCompanyId?: string;
  sellupAccountId?: string;
  linkedinCompanyUrl?: string;
  targetDepartments?: string[];
  targetSeniorities?: ContactSeniority[];
}

export interface CompanyCandidate {
  source: 'sellup' | 'hubspot' | 'manual';
  sellupAccountId?: string;
  hubspotCompanyId?: string;
  name: string;
  domain?: string | null;
  country?: string | null;
  countryCode?: string | null;
  linkedinUrl?: string | null;
  matchConfidence: number;
}

export interface CompanyResolutionResult {
  resolved: boolean;
  singleMatch: boolean;
  candidates: CompanyCandidate[];
  selected?: CompanyCandidate;
  skippedHubSpot: boolean;
  error?: string;
}

export interface ContactEnrichmentProviderResult {
  providerKey: 'apollo' | 'lusha' | 'hubspot' | 'mock';
  success: boolean;
  candidatesReturned: number;
  estimatedCostUsd: number;
  durationMs: number;
  error?: string;
  creditsUsed?: number;
}

export interface ContactEnrichmentSummary {
  totalCandidates: number;
  newCandidates: number;
  alreadyInHubSpot: number;
  possibleDuplicates: number;
  approved: number;
  discarded: number;
  providerResults: ContactEnrichmentProviderResult[];
  totalEstimatedCostUsd: number;
}

// ── Snapshot de contactos existentes (Hito 17A.2A) ──────────────

export interface ExistingContactSnapshot {
  id?: string;
  source: 'sellup' | 'hubspot';
  fullName: string;
  firstName?: string | null;
  lastName?: string | null;
  email?: string | null;
  phone?: string | null;
  linkedinUrl?: string | null;
  title?: string | null;
  /** Dueño del contacto en HubSpot (`hubspot_owner_id`). Sólo en contactos de HubSpot. */
  ownerId?: string | null;
  /**
   * Contacto de SellUp: su vínculo con HubSpot (`contacts.hubspot_contact_id`). «Primero HubSpot»
   * no vuelve a ofrecer a revisión a quien ya está en SellUp con ese ID (AGENT2A-HUBSPOT-IMPORT-
   * APPROVED-CANDIDATE: un contacto traído sin correo ni LinkedIn volvía a salir en «Por revisar»).
   */
  hubspotContactId?: string | null;
  completeness: {
    hasEmail: boolean;
    hasPhone: boolean;
    hasLinkedin: boolean;
  };
}

export interface ExistingContactsSourceResult {
  status: 'success' | 'skipped' | 'error';
  contacts: ExistingContactSnapshot[];
  count: number;
  reason?: string;
}

export interface ExistingContactsCombined {
  totalExistingContacts: number;
  existingContactNames: string[];
  existingEmails: string[];
  existingLinkedinUrls: string[];
  incompleteContacts: {
    missingEmail: number;
    missingPhone: number;
    missingLinkedin: number;
  };
  sourceCounts: {
    sellup: number;
    hubspot: number;
  };
}

export interface ExistingContactsSnapshotResult {
  sellup: ExistingContactsSourceResult;
  hubspot: ExistingContactsSourceResult;
  combined: ExistingContactsCombined;
}

// Resultado del runner (Hito 17A.2A — con snapshot de contactos existentes)
export interface ContactEnrichmentRunResult {
  runId: string;
  agentRunId: string;
  status: 'ready_to_enrich';
  candidatesCount: 0;
  existingContactsSnapshot?: ExistingContactsSnapshotResult;
}

// ── Candidatos por revisar (Hito 17A.4A) ────────────────────────
// Veredicto de relevancia/calidad escrito por el filtro 17A.3B dentro de
// `contact_enrichment_candidates.enrichment_metadata.relevance`. Espejo del
// shape producido por `relevanceMetadata()` en apollo-enrichment-runner.ts.

export type ContactRelevanceStatus =
  | 'high_relevance'
  | 'medium_relevance'
  | 'low_relevance'
  | 'not_relevant'
  | 'insufficient_data';

export interface ContactCandidateRelevanceMetadata {
  status?: ContactRelevanceStatus;
  score?: number;
  quality_score?: number;
  matched_keywords?: string[];
  matched_category?: string | null;
  rejection_reasons?: string[];
}

// ── Company consistency metadata (Hito 17A.9G) ──────────────────

export type CompanyConsistencyStatus =
  | 'match'
  | 'possible_mismatch'
  | 'possible_related_domain'
  | 'unknown';

export interface ContactCandidateCompanyConsistency {
  status: CompanyConsistencyStatus;
  email_domain: string | null;
  expected_domain: string | null;
  organization_name: string | null;
  organization_domain: string | null;
  signals: string[];
  review_required: boolean;
  explanation: string;
}

/**
 * Metadata de teléfono conservada desde el proveedor (PHONE-3A). Aditiva y
 * opcional: candidatos previos al hito no la tienen y el teléfono nunca es
 * obligatorio. En PHONE-3A el único emisor es Apollo search (`apollo_search`),
 * que entrega el tipo gratis sin reveal ni costo adicional.
 */
export interface ContactCandidatePhoneMetadata {
  number?: string | null;
  type?: PhoneType | string | null;
  source?: PhoneSource | string | null;
  raw_type?: string | null;
}

// ── Auditoría de phone reveal (PHONE-3D.2) ──────────────────────
// Vocabularios aprobados por legal/producto para el FUTURO Apollo phone reveal
// (PHONE-3D.3 server action + PHONE-3D.4 UI modal). Espejo del vocabulario de
// la migración 095_candidate_phone_reveal_audit.sql. En este hito NO se revela
// nada: estos tipos solo describen las columnas aditivas y nullable.

/**
 * Estado del intento de reveal de teléfono. `requested`/`pending` son estados
 * EN VUELO del flujo asíncrono (APOLLO-PHONE-ASYNC-1): la solicitud fue aceptada
 * por Apollo y se espera el webhook (o un poll de recuperación). El teléfono
 * solo existe en estado `revealed`.
 */
export type PhoneRevealStatus =
  | 'not_requested'
  | 'requested'
  | 'pending'
  | 'revealed'
  | 'no_phone_found'
  | 'error';

/** Proveedor usado para el reveal. Solo Apollo (sin fallback Lusha). */
export type PhoneRevealProvider = 'apollo';

/** Base de tratamiento (habeas data) registrada en el path de reveal. */
export type PhoneProcessingBasis =
  | 'legitimate_interest_b2b'
  | 'consent_obtained'
  | 'existing_business_relationship'
  | 'customer_requested_contact'
  | 'other_approved_basis';

/**
 * Traza de auditoría del reveal de teléfono en un candidato (PHONE-3D.2).
 * Aditiva y opcional/nullable: los candidatos existentes no la tienen y el
 * enforcement obligatorio (basis requerido, nota si `other_approved_basis`)
 * será del futuro server action, no de filas legacy. El reveal real, el costo
 * y la llamada a Apollo llegan en PHONE-3D.3/3D.4.
 */
export interface ContactCandidatePhoneRevealAudit {
  phone_reveal_status?: PhoneRevealStatus | null;
  phone_revealed_at?: string | null;
  phone_revealed_by?: string | null;
  phone_reveal_provider?: PhoneRevealProvider | null;
  phone_reveal_cost_credits?: number | null;
  phone_reveal_cost_usd?: number | null;
  phone_reveal_error_code?: string | null;
  phone_processing_basis?: PhoneProcessingBasis | null;
  phone_processing_basis_note?: string | null;
  // ── Correlación async (APOLLO-PHONE-ASYNC-1, migración 097) ──
  /** Id de correlación de Apollo para el reveal async (opaco, no PII). */
  phone_reveal_request_id?: string | null;
  phone_reveal_requested_at?: string | null;
  phone_reveal_completed_at?: string | null;
  phone_reveal_webhook_received_at?: string | null;
  phone_reveal_attempt_count?: number | null;
  phone_reveal_last_checked_at?: string | null;
  // ── Apollo person id (APOLLO-PHONE-CACHE-1a, migración 098) ──
  /**
   * Apollo person id (MongoDB ObjectId, 24 hex) resuelto durante el reveal
   * (start/webhook/recovery). Id opaco de correlación, NO PII. Prerrequisito
   * técnico reutilizable para una FUTURA caché de teléfonos Apollo; este hito no
   * construye ni sirve caché. Nunca un id Lusha `v1.<token>`.
   */
  apollo_person_id?: string | null;
}

export interface ContactCandidateEnrichmentMetadata {
  relevance?: ContactCandidateRelevanceMetadata;
  apollo_search_attempt?: string | null;
  company_consistency?: ContactCandidateCompanyConsistency | null;
  /**
   * CONTACT-CURRENT-EMPLOYMENT-1: empresa y cargo ACTUALES según el historial laboral de Apollo
   * (people/match). Ausente cuando no se pidió la ficha completa.
   */
  current_employment?: CurrentEmploymentCheck | null;
  /**
   * Tipo/fuente de teléfono conservado desde el payload del proveedor
   * (PHONE-3A). Ausente cuando no hay teléfono utilizable. No obligatorio.
   */
  phone?: ContactCandidatePhoneMetadata | null;
  /**
   * 164: el número que trajo Apollo / Lusha cuando el candidato ya tenía uno de HubSpot
   * (que se conserva en `phone`). La UI lo muestra como «Teléfono Apollo / Lusha».
   */
  provider_phone?: ContactCandidatePhoneMetadata | null;
  /**
   * Evidencia de consistencia de identidad de persona para candidatos Lusha
   * company-first (17B.4W.6). Ausente en candidatos legacy previos al hito.
   */
  person_identity?: LushaPersonIdentityEvidenceV1 | null;
  /**
   * Observación (no bloqueante) de identidad de persona search→match para
   * candidatos Apollo (17B.4X.3). Modo OBSERVATION_FIRST: no participa en el
   * gate de identidad de aprobación, que solo lee `person_identity`.
   */
  apollo_person_identity_observation?: ApolloPersonIdentityObservationV1 | null;
  [key: string]: unknown;
}

/**
 * Candidato en staging listo para revisión humana, con el contexto de empresa
 * resuelto desde `contact_enrichment_runs`. Es una proyección de solo lectura:
 * no incluye payloads crudos del proveedor. Aprobar/rechazar llega en 17A.4B.
 */
export interface PendingContactCandidate {
  id: string;
  full_name: string;
  title: string | null;
  email: string | null;
  linkedin_url: string | null;
  /**
   * Identificador de persona del proveedor (Apollo person id / Lusha contact id).
   * Proyectado como señal de identidad para la elegibilidad del reveal
   * (PHONE-3D.6B): espejo de `buildApolloPhoneRevealMatchParams`, donde
   * `source_contact_id` cuenta como identidad fuerte junto a email/LinkedIn. Es
   * un id interno del proveedor, no dato personal de contacto, y NUNCA se envía
   * al server action (solo viaja `candidateId`).
   */
  source_contact_id: string | null;
  /**
   * Apollo person id persistido en el candidato (`apollo_person_id`, mig. 098). Id
   * OPACO de correlación (24 hex), NO dato personal de contacto: no es teléfono,
   * email, nombre ni LinkedIn.
   *
   * Se proyecta —y NO se muestra— por una sola razón
   * (AGENT2A-P0-PREAPPROVAL-PHONE-IDENTITY-2): junto con `source`,
   * `source_contact_id` y `account_id` es lo que permite a la UI evaluar, con la
   * MISMA función pura que usa el servidor, si la supresión de este candidato es
   * siquiera consultable. Sin él el botón «Revelar teléfono» se ofrecía habilitado a
   * candidatos que el backend iba a bloquear fail-closed desde PR #289.
   *
   * OPCIONAL a propósito: aditivo, así que fixtures y proyecciones previas siguen
   * siendo válidas y la elegibilidad simplemente cae al resto de señales.
   */
  apollo_person_id?: string | null;
  phone: string | null;
  source: ContactSource;
  status: ContactCandidateStatus;
  duplicate_status: ContactDuplicateStatus;
  confidence: number;
  enrichment_metadata: ContactCandidateEnrichmentMetadata;
  enrichment_run_id: string | null;
  created_at: string;
  /**
   * Estado del reveal de teléfono (PHONE-3D.2 audit column). Solo lectura para
   * la UI de revisión: alimenta la elegibilidad del botón "Revelar teléfono"
   * (PHONE-3D.4) — `revealed`/`no_phone_found` ocultan el botón. `null` en
   * candidatos legacy previos a la migración 095. El reveal real y su
   * enforcement siguen siendo autoridad del server action (PHONE-3D.3).
   */
  phone_reveal_status: PhoneRevealStatus | null;
  /**
   * Última vez que SellUp comprobó el resultado de un reveal en vuelo
   * (APOLLO-PHONE-RECOVERY-CRON-1). Lo escribe el recovery en cada poll. Solo
   * lectura y solo informativo: la UI lo muestra mientras el estado es
   * `requested`/`pending` para que el spinner no parezca abandonado. `null`
   * cuando todavía no se ha hecho ninguna comprobación.
   *
   * OPCIONAL a propósito: es aditivo e informativo, así que las proyecciones y
   * fixtures que no lo traen siguen siendo válidas y la UI simplemente no muestra
   * la línea de "última revisión".
   */
  phone_reveal_last_checked_at?: string | null;
  /**
   * Momento en que se solicitó el reveal (`phone_reveal_requested_at`). Alimenta la
   * ventana de la revisión manual L3 (APOLLO-PHONE-RECOVERY-L3): la UI solo ofrece
   * "Revisar resultado ahora" cuando han pasado al menos 2 min desde la solicitud.
   *
   * OPCIONAL a propósito: aditivo, así que las proyecciones y fixtures que no lo
   * traen siguen siendo válidas y la UI simplemente no ofrece el CTA (fail-closed).
   */
  phone_reveal_requested_at?: string | null;
  /**
   * `true` si el candidato tiene el id de correlación del reveal
   * (`phone_reveal_request_id`) persistido. Es un BOOLEANO derivado: el id NUNCA se
   * proyecta ni se muestra. Sin él no hay nada que recuperar, así que la UI no
   * ofrece el CTA de revisión manual (APOLLO-PHONE-RECOVERY-L3). El id real de
   * recuperación (apollo_http_request_id) lo resuelve el servidor del START log.
   */
  phone_reveal_recovery_id_present?: boolean;
  /**
   * Proveedor del último reveal registrado (`apollo` | `lusha`). Es un CÓDIGO
   * mecánico, no PII, y es lo que permite a la UI distinguir un `no_phone_found` de
   * APOLLO de uno de LUSHA sin adivinar (AGENT2A-PHONE-WATERFALL-2): solo el primero
   * habilita la ruta legacy de solo-Lusha.
   *
   * OPCIONAL a propósito: aditivo, así que las proyecciones y fixtures que no lo
   * traen siguen siendo válidas y la UI simplemente no ofrece la ruta legacy
   * (fail-closed). El servidor revalida la evidencia contra las columnas canónicas.
   */
  phone_reveal_provider?: string | null;
  // Contexto de empresa (desde el run que originó al candidato)
  company_name: string | null;
  company_domain: string | null;
  account_id: string | null;
  hubspot_company_id: string | null;
  /**
   * Página web de la empresa asociada EN ESTE MOMENTO (la cuenta SellUp a la que apunta el
   * candidato, reasignación incluida). Sólo la conoce la cuenta: el run no la guarda.
   * OPCIONAL a propósito: aditivo, así que fixtures y proyecciones previas siguen valiendo.
   */
  company_website?: string | null;
  /** País de la persona según el proveedor (Apollo, a veces Lusha). OPCIONAL: aditivo. */
  contact_country?: string | null;
  /** País de la empresa asociada (cuenta SellUp). Respaldo cuando el contacto no trae país. */
  account_country?: string | null;
  /** Quién lo revisó (en «Rechazados»: quién lo descartó) — id de `internal_users`. */
  reviewed_by?: string | null;
  reviewed_at?: string | null;
  /** Nombre de quien lo descartó, resuelto en la lectura de «Rechazados». */
  reviewed_by_name?: string | null;
}
