// Server-only: this module reads process.env and must never be imported from
// client components. The values are resolved at request time by server
// components and server actions, then sent to the client as plain booleans.

import { isEnvFlagConfigured, isEnvFlagEnabled } from '@/lib/env-flag-parser';

/**
 * Returns true when ENABLE_PROSPECT_CHAT_WIZARD_EXECUTION is "true"
 * (case-insensitive, leading/trailing whitespace ignored).
 */
export function isProspectChatWizardExecutionEnabled(): boolean {
  return (
    process.env.ENABLE_PROSPECT_CHAT_WIZARD_EXECUTION?.trim().toLowerCase() ===
    'true'
  );
}

/** Flag name constant for the Agente 1 conversational "Generar con IA" wizard. */
export const PROSPECT_CHAT_WIZARD_FLAG = 'ENABLE_PROSPECT_CHAT_WIZARD';

/**
 * Returns true when ENABLE_PROSPECT_CHAT_WIZARD is exactly "true"
 * (case-insensitive, leading/trailing whitespace ignored).
 *
 * A1-LEGACY-PATH-FENCE-1 (P0): this flag was previously read in
 * prospects-module-panel with a strict `process.env.X === 'true'`, so the values
 * `"TRUE"`, `" true"` and `"true\n"` read as OFF in the panel. Combined with the
 * old resolver — which degraded to the legacy Apollo form whenever the wizard
 * looked disabled — a whitespace/case variant in the environment was enough to
 * silently route a search to legacy Apollo. The flag is declared `sensitive` in
 * Vercel, so its literal value is not recoverable from outside; the deployed
 * code must therefore interpret ANY value correctly rather than assume one.
 * Default: false (absent or invalid value ⇒ OFF, fail-closed).
 */
export function isProspectChatWizardEnabled(): boolean {
  return process.env[PROSPECT_CHAT_WIZARD_FLAG]?.trim().toLowerCase() === 'true';
}

/** Flag name constant for the catalog-driven exploratory search form (v2). */
export const EXPLORATORY_SEARCH_FORM_V2_FLAG =
  'ENABLE_EXPLORATORY_SEARCH_FORM_V2';

/**
 * Returns true when ENABLE_EXPLORATORY_SEARCH_FORM_V2 is exactly "true"
 * (case-insensitive, leading/trailing whitespace ignored).
 *
 * Same canonical-parser rationale as isProspectChatWizardEnabled.
 * Default: false, fail-closed.
 */
export function isExploratorySearchFormV2Enabled(): boolean {
  return (
    process.env[EXPLORATORY_SEARCH_FORM_V2_FLAG]?.trim().toLowerCase() === 'true'
  );
}

/** Flag name constant for the legacy Apollo prospect generation capability. */
export const LEGACY_APOLLO_PROSPECT_GENERATION_FLAG =
  'ENABLE_LEGACY_APOLLO_PROSPECT_GENERATION';

/**
 * Returns true when ENABLE_LEGACY_APOLLO_PROSPECT_GENERATION is exactly "true"
 * (case-insensitive, leading/trailing whitespace ignored).
 *
 * A1-LEGACY-PATH-FENCE-1 (P0) — server-side capability gate for
 * `generateAIProspectBatch`, the legacy Agente 1 company-discovery action. That
 * action used to be reachable implicitly: a failed industry catalog load became
 * `catalog=null`, which the experience resolver turned into `legacy`, which
 * rendered the legacy form, whose CTA called this action and spent up to 25
 * Apollo credits per click with no reservation, no spend confirmation and no
 * idempotency.
 *
 * With this flag OFF (the default, and the value in every environment as of this
 * milestone) the action returns a typed `legacy_path_blocked` result BEFORE any
 * batch creation, agent run, IA call, provider call, billing or usage logging:
 * zero writes, zero provider calls, zero credits.
 *
 * This is a capability gate, NOT a routing switch: turning it on does not enable
 * Apollo. The legacy Apollo branch additionally requires
 * ENABLE_APOLLO_COMPANY_SEARCH (see isApolloCompanySearchEnabled), which is
 * enforced authoritatively at runtime immediately before each Apollo call.
 *
 * Never exposed to the client and never accepted from client-supplied input:
 * no `source`, `origin` or `legacyAllowed` field can substitute for it.
 * Must not be enabled in any environment by this milestone.
 */
export function isLegacyApolloProspectGenerationEnabled(): boolean {
  return (
    process.env[LEGACY_APOLLO_PROSPECT_GENERATION_FLAG]
      ?.trim()
      .toLowerCase() === 'true'
  );
}

/** Flag name constant for post-approval source enrichment. */
export const POST_APPROVAL_SOURCE_ENRICHMENT_FLAG =
  'ENABLE_POST_APPROVAL_SOURCE_ENRICHMENT';

/**
 * Returns true when ENABLE_POST_APPROVAL_SOURCE_ENRICHMENT is "true".
 * Default: false. NIT-first strategy only. No LinkedIn, no Tavily, no LLM.
 */
export function isPostApprovalSourceEnrichmentEnabled(): boolean {
  return (
    process.env[POST_APPROVAL_SOURCE_ENRICHMENT_FLAG]?.trim().toLowerCase() ===
    'true'
  );
}

/** Flag name constant for the global commercial visibility scope layer. */
export const COMMERCIAL_SCOPE_FLAG = 'ENABLE_COMMERCIAL_SCOPE';

/**
 * Returns true when ENABLE_COMMERCIAL_SCOPE is "true".
 *
 * Default: false. When disabled (the production default), every operativa
 * surface behaves exactly as before: Empresas/Prospectos remain visible to all
 * active users and Uso de IA stays admin-only. When enabled, the commercial
 * scope layer (src/modules/access/commercial-scope.ts) restricts each surface
 * server-side by role + hierarchy: admin sees everything, líder/manager see
 * their group subtree and direct reports, vendedor/BD see only their own data.
 *
 * Gated so the rollout is reversible: it must be turned on only after the
 * role/group assignments in the live database have been verified, otherwise
 * users with unpopulated role/group data could lose visibility.
 */
export function isCommercialScopeEnabled(): boolean {
  return (
    process.env[COMMERCIAL_SCOPE_FLAG]?.trim().toLowerCase() === 'true'
  );
}

/** Flag name constant for controlled LinkedIn company URL search (v1.16K-R). */
export const LINKEDIN_COMPANY_SEARCH_FLAG = 'ENABLE_LINKEDIN_COMPANY_SEARCH';

/**
 * Returns true when ENABLE_LINKEDIN_COMPANY_SEARCH is "true".
 *
 * Default: false. When disabled (the production default), the writer pipeline
 * runs with NO LinkedIn company search override — i.e. zero Tavily calls and no
 * change in cost or behavior. When enabled, Agent 1's incremental search wires a
 * strictly-capped Tavily LinkedIn company search into the writer so company
 * pages can be resolved before human review. Real calls happen ONLY when this
 * flag is "true"; it is not enabled in any environment by this milestone.
 */
export function isLinkedInCompanySearchEnabled(): boolean {
  return (
    process.env[LINKEDIN_COMPANY_SEARCH_FLAG]?.trim().toLowerCase() === 'true'
  );
}

/** Flag name constant for Apollo company discovery in Agent 1 (v1.16K-W). */
export const APOLLO_COMPANY_SEARCH_FLAG = 'ENABLE_APOLLO_COMPANY_SEARCH';

/**
 * Returns true when ENABLE_APOLLO_COMPANY_SEARCH is "true".
 *
 * Default: false. When disabled (the production default), the apollo_organizations
 * provider returns a dry-run skipped output with zero cost and no API calls.
 * When enabled, real Apollo organization searches are wired into Agent 1's
 * discovery pipeline. Must not be enabled until pricing migration is applied
 * and the real Apollo API integration is validated.
 */
/**
 * A1-APOLLO-BUDGET-RECONCILIATION-1: routed through the canonical env parser so
 * this read and wizard-provider-resolver's can never drift apart — the provider
 * indicator and the code that spends credits must resolve the same flag the
 * same way. Behaviour is unchanged: only the exact token `true` enables Apollo.
 */
export function isApolloCompanySearchEnabled(): boolean {
  return isEnvFlagEnabled(process.env[APOLLO_COMPANY_SEARCH_FLAG]);
}

/** Flag name constant for Apollo Organization Enrichment cascade in Agent 1 (L2.15). */
export const APOLLO_ORGANIZATION_ENRICHMENT_CASCADE_FLAG =
  'ENABLE_APOLLO_ORGANIZATION_ENRICHMENT_CASCADE';

/**
 * Returns true when ENABLE_APOLLO_ORGANIZATION_ENRICHMENT_CASCADE is "true".
 *
 * Default: false. When disabled, Organization Search results flow directly to the
 * sector gate without enrichment — behavior is identical to L2.14.
 * When enabled, each search result with a resolvable domain is enriched via
 * Apollo's /organizations/enrich endpoint before the sector gate, giving the gate
 * richer signals (industry, keywords, descriptions, employee count).
 *
 * Hard cap: at most AGENT1_APOLLO_MAX_ENRICHMENTS_PER_RUN enrichments per run
 * (env var, default 1, max 3). Must not be enabled until the enrichment pricing
 * entry (operation_key='organization_enrichment') is confirmed in production.
 */
export function isApolloOrganizationEnrichmentCascadeEnabled(): boolean {
  // A1-APOLLO-BUDGET-RECONCILIATION-1: same canonical parser as the company
  // search flag. This flag also drives how many enrichment credits the wizard
  // reserves, so estimation and execution must read it identically.
  return isEnvFlagEnabled(process.env[APOLLO_ORGANIZATION_ENRICHMENT_CASCADE_FLAG]);
}

/**
 * Flag name constant for writing spend-correlation COLUMNS on
 * provider_usage_logs (A1-APOLLO-BUDGET-RECONCILIATION-1, migration 100).
 */
export const PROVIDER_USAGE_CORRELATION_COLUMNS_FLAG =
  'ENABLE_PROVIDER_USAGE_CORRELATION_COLUMNS';

/**
 * Returns true when ENABLE_PROVIDER_USAGE_CORRELATION_COLUMNS is "true".
 *
 * Default: false, and it must stay false until migration 100 has been applied —
 * writing a column that does not exist fails the whole insert, and usage
 * logging failing would lose the very spend record this milestone is about.
 *
 * The feature does NOT depend on this flag. The same correlation values are
 * always written to `metadata.run_correlation`, and the reconciliation reads
 * columns first, metadata second. Turning the flag on after the migration adds
 * indexable columns for new rows; historic rows keep answering from metadata,
 * so no backfill is needed.
 */
export function isProviderUsageCorrelationColumnsEnabled(): boolean {
  return isEnvFlagEnabled(process.env[PROVIDER_USAGE_CORRELATION_COLUMNS_FLAG]);
}

/**
 * Returns the max enrichments per run for the Organization Enrichment cascade.
 * Reads AGENT1_APOLLO_MAX_ENRICHMENTS_PER_RUN; clamps to [1, 3].
 * Default: 1.
 */
export function resolveApolloMaxEnrichmentsPerRun(): number {
  const raw = process.env['AGENT1_APOLLO_MAX_ENRICHMENTS_PER_RUN'];
  if (!raw) return 1;
  const parsed = parseInt(raw.trim(), 10);
  if (!Number.isFinite(parsed) || parsed < 1) return 1;
  return Math.min(parsed, 3); // hard cap 3
}

/**
 * Flag name constant for the Apollo two-round adaptive discovery modality
 * (A1-APOLLO-TWO-ROUND-QUALITY-1).
 */
export const APOLLO_TWO_ROUND_DISCOVERY_FLAG = 'ENABLE_APOLLO_TWO_ROUND_DISCOVERY';

/**
 * Returns true when ENABLE_APOLLO_TWO_ROUND_DISCOVERY is "true".
 *
 * Default: false. This flag governs the SHAPE of an Apollo run (two adaptive
 * rounds, target of five eligible companies, at most two enrichments) — it does
 * NOT authorise Apollo. ENABLE_APOLLO_COMPANY_SEARCH remains the kill switch:
 * with it off, no Apollo call happens whatever this flag says.
 *
 * Kept separate on purpose. Conflating "may Apollo run" with "how should an
 * Apollo run be shaped" would mean a routing experiment could silently switch
 * the provider on.
 */
export function isApolloTwoRoundDiscoveryEnabled(): boolean {
  return isEnvFlagEnabled(process.env[APOLLO_TWO_ROUND_DISCOVERY_FLAG]);
}

/**
 * Flag name constant for per-run discovery provider selection
 * (A1-APOLLO-TWO-ROUND-QUALITY-1 § 1).
 */
export const WIZARD_RUN_PROVIDER_OVERRIDE_FLAG =
  'ENABLE_WIZARD_RUN_PROVIDER_OVERRIDE';

/**
 * Returns true when ENABLE_WIZARD_RUN_PROVIDER_OVERRIDE is "true".
 *
 * Default: false. With it off, a per-run provider request is ignored and the
 * global default decides — exactly today's behaviour. The flag never widens who
 * may request a provider: the admin / internal-contract authorisation check
 * applies on top of it, not instead of it.
 */
export function isWizardRunProviderOverrideEnabled(): boolean {
  return isEnvFlagEnabled(process.env[WIZARD_RUN_PROVIDER_OVERRIDE_FLAG]);
}

// ============================================================
// Lusha Contact Enrichment (Agente 2A · 17B)
// ============================================================

/** Flag name constant for the Lusha contact enrichment provider. */
export const LUSHA_CONTACT_ENRICHMENT_FLAG = 'ENABLE_LUSHA_CONTACT_ENRICHMENT';

/**
 * Returns true when ENABLE_LUSHA_CONTACT_ENRICHMENT is "true".
 *
 * Default: false. Lusha is a secondary/challenger provider behind this flag.
 * Apollo People Search remains the primary contact enrichment provider and must
 * not be affected by this flag. (Unrelated to Apollo Organizations company
 * discovery, which is a separate pipeline — see APOLLO_COMPANY_SEARCH_FLAG.)
 * Do not enable until the live integration (17B.4) is validated.
 */
export function isLushaContactEnrichmentEnabled(): boolean {
  return (
    process.env[LUSHA_CONTACT_ENRICHMENT_FLAG]?.trim().toLowerCase() === 'true'
  );
}

/**
 * AGENT2A-LUSHA-EMAIL-FALLBACK-1 — correo en cascada Apollo → Lusha por persona.
 * Cuando Apollo completa a una persona y no trae correo, se le pide sólo el correo a
 * Lusha. Apagada por defecto; además exige ENABLE_LUSHA_CONTACT_ENRICHMENT (el
 * interruptor general de Lusha en Agente 2A).
 */
export const AGENT2A_LUSHA_EMAIL_FALLBACK_FLAG = 'ENABLE_AGENT2A_LUSHA_EMAIL_FALLBACK';

export function isAgent2aLushaEmailFallbackEnabled(): boolean {
  return (
    isEnvFlagEnabled(process.env[AGENT2A_LUSHA_EMAIL_FALLBACK_FLAG]) &&
    isLushaContactEnrichmentEnabled()
  );
}

/**
 * Returns the max candidates per Lusha run.
 * Reads LUSHA_MAX_CANDIDATES_PER_RUN; clamps to [1, 10]. Default: 5.
 */
export function resolveLushaMaxCandidatesPerRun(): number {
  const raw = process.env['LUSHA_MAX_CANDIDATES_PER_RUN'];
  if (!raw) return 5;
  const parsed = parseInt(raw.trim(), 10);
  if (!Number.isFinite(parsed) || parsed < 1) return 5;
  return Math.min(parsed, 10);
}

/**
 * Returns the Lusha API timeout in ms.
 * Reads LUSHA_SEARCH_TIMEOUT_MS; clamps to [5000, 60000]. Default: 20000.
 */
export function resolveLushaSearchTimeoutMs(): number {
  const raw = process.env['LUSHA_SEARCH_TIMEOUT_MS'];
  if (!raw) return 20_000;
  const parsed = parseInt(raw.trim(), 10);
  if (!Number.isFinite(parsed) || parsed < 5_000) return 20_000;
  return Math.min(parsed, 60_000);
}

/**
 * Phone reveal is intentionally disabled for all Lusha calls in v1.
 * This function always returns false and must never be changed to read an env var.
 */
export function isLushaPhoneRevealEnabled(): false {
  return false;
}

// ============================================================
// Local reviewable candidate reuse gate
// (Agente 2A · AGENT2A-LOCAL-REVIEWABLE-CANDIDATE-REUSE-1.1)
// ============================================================

/** Flag name constant for the pre-provider local reviewable candidate reuse gate. */
export const CONTACT_ENRICHMENT_LOCAL_REUSE_GATE_FLAG = 'ENABLE_CONTACT_ENRICHMENT_LOCAL_REUSE_GATE';

/**
 * Returns true when ENABLE_CONTACT_ENRICHMENT_LOCAL_REUSE_GATE is exactly "true"
 * (case-insensitive, leading/trailing whitespace ignored).
 *
 * Default: false — fail-closed, and deliberately NOT enabled in any
 * environment by this milestone. Adding the flag is a code-level addition
 * only; activation is a separate, explicit owner decision.
 *
 * What it turns on: inside the AUTOMATIC contact-enrichment router, once the
 * Apollo attempt has already produced zero reviewable candidates and the
 * policy would recommend the Lusha fallback, the router first asks a
 * read-only, PROVIDER-AGNOSTIC local question — "does SellUp already hold at
 * least one actionable same-company candidate in pending_review, from Apollo
 * OR from Lusha?" — and, when the answer is yes, terminates the operation
 * successfully WITHOUT resolving Lusha availability or its API key, WITHOUT
 * evaluating the fallback budget, WITHOUT creating attempt_order=2 and WITHOUT
 * any Lusha network call. The existing pending_review candidate stays the
 * reviewable deliverable, under its own original source.
 *
 * Admitting Apollo-sourced candidates is what closes the actual cost leak: the
 * router's fallback signal comes from attempt1Result.candidatesCreated, and
 * #315 removes already-known Apollo person_ids BEFORE the paid /people/match
 * leg, so a repeat run can reach candidatesCreated=0 while an actionable
 * Apollo candidate for the same company is already waiting for review. This is
 * a COMPANY-LEVEL reviewability question only — it asserts no equivalence
 * between an Apollo person_id and a Lusha contactId, creates no alias, and
 * suppresses no specific provider-native id.
 *
 * What it does NOT change in either state:
 *   * ENABLE_CONTACT_ENRICHMENT_AUTOMATIC_ROUTING — still the flag that
 *     authorizes the automatic router to do anything at all. With it off this
 *     flag is unreachable.
 *   * ENABLE_LUSHA_CONTACT_ENRICHMENT — still the flag that authorizes a Lusha
 *     contact-enrichment call. This gate only avoids reaching it.
 *   * The provider-native novelty gate (AGENT2A-PROVIDER-NOVELTY-AND-REUSE-
 *     GATE-1), which keeps guarding the paid leg AFTER Lusha Prospecting on
 *     every run where this gate does not hit.
 *
 * With this flag OFF the router behaves exactly as before: the reuse reader is
 * never called, no extra query is issued, and every existing branch, outcome
 * and telemetry shape is byte-for-byte unchanged.
 */
export function isContactEnrichmentLocalReuseGateEnabled(): boolean {
  return isEnvFlagEnabled(process.env[CONTACT_ENRICHMENT_LOCAL_REUSE_GATE_FLAG]);
}

/**
 * AGENT2-HUBSPOT-FIRST-1 — «Primero HubSpot, luego Apollo/Lusha». Con esta variable en
 * false/ausente (el DEFAULT del código; no afirma lo que Producción tenga puesto) el
 * orquestador no lee HubSpot, no escribe candidatos y no cambia ninguna rama: Apollo y
 * Lusha corren exactamente como antes.
 */
export const CONTACT_ENRICHMENT_HUBSPOT_FIRST_FLAG = 'ENABLE_CONTACT_ENRICHMENT_HUBSPOT_FIRST';

export function isContactEnrichmentHubSpotFirstEnabled(): boolean {
  return isEnvFlagEnabled(process.env[CONTACT_ENRICHMENT_HUBSPOT_FIRST_FLAG]);
}

/**
 * AGENT2A-LINKEDIN-CONTACT-SEARCH (F1/F2) — modo «Buscar contacto por LinkedIn» del panel del
 * agente. Con esta variable en false/ausente (el DEFAULT del código; no afirma lo que Producción
 * tenga puesto) el botón de LinkedIn no aparece y la acción del servidor se niega antes de
 * llamar a cualquier proveedor.
 */
export const CONTACT_ENRICHMENT_LINKEDIN_SEARCH_FLAG = 'CONTACT_ENRICHMENT_LINKEDIN_SEARCH_ENABLED';

export function isContactEnrichmentLinkedInSearchEnabled(): boolean {
  return isEnvFlagEnabled(process.env[CONTACT_ENRICHMENT_LINKEDIN_SEARCH_FLAG]);
}

/**
 * AGENT2-CONTACT-BANK-1 — banco de contactos por empresa: antes de Apollo/Lusha se ofrece lo que
 * SellUp ya conocía de otra ficha de la misma compañía (archivada o del mismo responsable). Con
 * esta variable en false/ausente (el DEFAULT del código; no afirma lo que Producción tenga
 * puesto) el orquestador no lee esas fichas, no escribe candidatos y no cambia ninguna rama.
 */
export const CONTACT_ENRICHMENT_CONTACT_BANK_FLAG = 'ENABLE_CONTACT_ENRICHMENT_CONTACT_BANK';

export function isContactEnrichmentContactBankEnabled(): boolean {
  return isEnvFlagEnabled(process.env[CONTACT_ENRICHMENT_CONTACT_BANK_FLAG]);
}

/**
 * AGENT2-APOLLO-PEOPLE-SEARCH-V2-1 — búsqueda de personas de Apollo con el formato que documenta
 * Apollo (filtros en la URL, sin departamento ni nombre de empresa). Sigue siendo gratis. Con
 * esta variable en false/ausente (el DEFAULT del código; no afirma lo que Producción tenga
 * puesto) el adaptador usa exactamente los intentos de siempre.
 */
export const APOLLO_PEOPLE_SEARCH_V2_FLAG = 'ENABLE_APOLLO_PEOPLE_SEARCH_V2';

export function isApolloPeopleSearchV2Enabled(): boolean {
  return isEnvFlagEnabled(process.env[APOLLO_PEOPLE_SEARCH_V2_FLAG]);
}

/**
 * AGENT2-COMPANY-SITE-PEOPLE-1 — cuando Apollo no deja ningún candidato, leer el sitio oficial de
 * la empresa (equipo, «nosotros», sostenibilidad, prensa) y ofrecer a las personas que nombra con
 * su cargo. Usa Claude (se registra en Uso de IA y respeta el presupuesto). Con esta variable en
 * false/ausente (el DEFAULT del código; no afirma lo que Producción tenga puesto) no se lee nada.
 */
export const CONTACT_ENRICHMENT_COMPANY_SITE_FLAG = 'ENABLE_CONTACT_ENRICHMENT_COMPANY_SITE';

export function isContactEnrichmentCompanySiteEnabled(): boolean {
  return isEnvFlagEnabled(process.env[CONTACT_ENRICHMENT_COMPANY_SITE_FLAG]);
}

/**
 * ¿Existe la variable `ENABLE_CONTACT_ENRICHMENT_LOCAL_REUSE_GATE` en este runtime?
 *
 * PRESENCIA, nunca el valor — mismo par presencia/resolución que
 * `isPhoneRevealWaterfallFlagConfigured` y hermanos, resuelto con el predicado
 * canónico `isEnvFlagConfigured` para que no exista una segunda definición de
 * «configurada».
 *
 * Motivo concreto por el que se añade
 * (AGENT2A-LOCAL-REUSE-PROD-OBSERVABILITY-1): el valor de este flag en Producción
 * era ILEGIBLE para cualquier agente —los flags de Vercel son `type: sensitive` y
 * el token local de Vercel está caducado— y NINGÚN endpoint lo publicaba. La
 * consecuencia no es cosmética: con el flag OFF la protección PRE-Lusha-Prospecting
 * de #318 simplemente NO existe, y el síntoma observable —una corrida que sí llama
 * a Lusha— es idéntico al de una corrida donde la puerta se evaluó y no acertó.
 * Sin esta señal las dos cosas no se pueden separar, así que «la protección está
 * activa» sólo se podía suponer.
 *
 * Leer esto no activa nada: es presencia de una variable, no una decisión.
 */
export function isContactEnrichmentLocalReuseGateFlagConfigured(): boolean {
  return isEnvFlagConfigured(process.env[CONTACT_ENRICHMENT_LOCAL_REUSE_GATE_FLAG]);
}

// ============================================================
// Apollo Phone Reveal Recovery L2 cron (Agente 2A · RECOVERY-CRON-1)
// ============================================================

/** Flag name constant for the scheduled Apollo phone-reveal recovery (L2). */
export const APOLLO_PHONE_REVEAL_RECOVERY_CRON_FLAG =
  'ENABLE_APOLLO_PHONE_REVEAL_RECOVERY_CRON';

/**
 * Returns true when ENABLE_APOLLO_PHONE_REVEAL_RECOVERY_CRON is exactly "true"
 * (case-insensitive, leading/trailing whitespace ignored).
 *
 * Default: false, fail-closed. Gates ONLY the scheduled trigger of the already
 * merged recovery core (`/api/cron/phone-reveal-recovery`): with the flag OFF the
 * endpoint authenticates the caller and then returns 200 `disabled` without
 * selecting candidates, without the Apollo `webhook_result` GET and without any
 * write. Deploying this milestone therefore starts no polling by itself.
 *
 * When ON, each run recovers up to 5 (hard cap 10) Apollo reveals that stayed
 * in-flight for at least 15 minutes because the webhook never landed, with ONE GET
 * per candidate per run, no retry loop, no new reveal and 0 new credits — it only
 * reads a result a previously authorized reveal already produced. Unrelated to
 * ENABLE_APOLLO_PHONE_REVEAL (which gates the START, i.e. the creation of new
 * reveals) and to ENABLE_APOLLO_PHONE_CACHE. Suppression tombstones are enforced
 * inside the recovery core regardless of every one of these flags.
 */
export function isApolloPhoneRevealRecoveryCronEnabled(): boolean {
  return (
    process.env[APOLLO_PHONE_REVEAL_RECOVERY_CRON_FLAG]?.trim().toLowerCase() ===
    'true'
  );
}

// ============================================================
// Lusha Company Discovery Preview (Agente 1 · Q3F-5BB.3 / 10C2)
// ============================================================

/** Flag name constant for the Lusha "Generar con IA" company discovery preview. */
export const LUSHA_PREVIEW_FLAG = 'ENABLE_LUSHA_PREVIEW';

/**
 * Returns true when ENABLE_LUSHA_PREVIEW is exactly "true"
 * (case-insensitive, leading/trailing whitespace ignored).
 *
 * Default: false. This gates the whole Lusha company-discovery preview + the
 * "Buscar con IA" pending-review persistence. It was previously enforced ONLY in
 * the UI (see prospects-module-panel), which meant a direct call to the server
 * actions could still reach Lusha. Q3F-5BB.10C2 makes the gate authoritative
 * SERVER-SIDE: with the flag off, `previewLushaCompaniesAction` and
 * `generateLushaPendingReviewBatchAction` return a safe blocked result WITHOUT
 * building the Lusha client, running a search, or writing to the database. Must
 * not be enabled in any environment by this milestone.
 */
export function isLushaPreviewEnabled(): boolean {
  return process.env[LUSHA_PREVIEW_FLAG]?.trim().toLowerCase() === 'true';
}

// ============================================================
// Apollo Phone Reveal (Agente 2A · PHONE-3D.1)
// ============================================================

/** Flag name constant for explicit Apollo phone reveal (PHONE-3D.1). */
export const APOLLO_PHONE_REVEAL_FLAG = 'ENABLE_APOLLO_PHONE_REVEAL';

/**
 * Returns true when ENABLE_APOLLO_PHONE_REVEAL is exactly "true"
 * (case-insensitive, leading/trailing whitespace ignored).
 *
 * Default: false, fail-closed.
 *
 * CORRECCIÓN DOCUMENTAL (AGENT2A-LOCAL-REUSE-PROD-OBSERVABILITY-1) — el texto
 * anterior decía que este flag «scaffolds the FUTURE explicit Apollo phone reveal»
 * y que «as of PHONE-3D.1 it gates nothing at runtime: no route, server action,
 * runner or UI reads it, so enabling it has no effect and spends no credits».
 * Eso dejó de ser cierto y describía un flag INERTE que hoy gobierna una
 * operación PAGADA — el peor sentido en el que un comentario puede envejecer,
 * porque invita a encenderlo como si no tuviera consecuencias. Lo que gobierna
 * hoy, verificado en el código de este mismo commit:
 *   * `revealCandidatePhoneAction` (src/modules/contact-enrichment/
 *     phone-reveal-actions.ts) — con el flag OFF corta ANTES de resolver actor o
 *     tocar la DB; con el flag ON INICIA el reveal asíncrono real vía Apollo;
 *   * `contact-candidates-panel.tsx` (server component) — con el flag OFF el
 *     botón «Revelar teléfono» NO se renderiza.
 * Encenderlo, por tanto, SÍ tiene efecto y SÍ puede consumir créditos.
 *
 * Sigue siendo cierto —y sigue siendo el reparto de responsabilidades— que la
 * completación automática, el runner de Apollo y el fallback de enrutado omiten
 * `reveal_phone_number` por completo (ver
 * contact-completion-adapter.buildMatchParams): el ÚNICO punto autorizado para
 * `reveal_phone_number: true` + `webhook_url` es apollo-phone-reveal.ts, la ruta
 * explícita que este flag gobierna. No hay reveal implícito en ningún otro camino.
 *
 * Estado en Producción: NO asumirlo desde este comentario. El valor de los
 * registros de Vercel es ilegible (`type: sensitive`), así que el estado real se
 * comprueba en runtime — GET /api/debug/agent2a-phone-waterfall-config
 * (admin-only), que publica presencia y resolución por separado para los flags de
 * teléfono. El «must not be enabled in any environment by this milestone» del
 * texto anterior era la instrucción de SU hito, no una descripción vigente del
 * entorno, y por eso se retira de aquí.
 *
 * Sin relación con Lusha, cuyo phone reveal es hard-off y no depende de ningún env
 * (ver isLushaPhoneRevealEnabled). El comportamiento del flag NO cambia en este
 * hito: sólo se corrige lo que este comentario afirmaba.
 */
export function isApolloPhoneRevealEnabled(): boolean {
  return (
    process.env[APOLLO_PHONE_REVEAL_FLAG]?.trim().toLowerCase() === 'true'
  );
}

// ============================================================
// Apollo Phone Cache (Agente 2A · APOLLO-PHONE-CACHE-1b)
// ============================================================

/** Flag name constant for the Apollo phone reveal cache fast path. */
export const APOLLO_PHONE_CACHE_FLAG = 'ENABLE_APOLLO_PHONE_CACHE';

/**
 * Returns true when ENABLE_APOLLO_PHONE_CACHE is exactly "true"
 * (case-insensitive, leading/trailing whitespace ignored).
 *
 * Default: false, fail-closed. With the flag OFF (the production default) the
 * whole APOLLO-PHONE-CACHE-1b path is inert: no cache READ before an Apollo
 * reveal, no cache WRITE when a reveal/webhook/recovery lands, and therefore no
 * behavioural change whatsoever versus the pre-cache Apollo reveal — the core
 * short-circuits before touching the cache store.
 *
 * When ON, an Apollo phone reveal that was already paid for can be reused for
 * the SAME account and the SAME country for 90 days, at 0 credits, with
 * provenance `apollo_cache` and a mandatory lawful processing basis. Suppression
 * (hard delete + tombstone) works regardless of this flag so a DSAR is never
 * blocked by a flag being off.
 *
 * This milestone does NOT enable the flag in any environment.
 */
export function isApolloPhoneCacheEnabled(): boolean {
  return process.env[APOLLO_PHONE_CACHE_FLAG]?.trim().toLowerCase() === 'true';
}

// ============================================================
// Lusha Phone Reveal Fallback — SCAFFOLD ONLY (Agente 2A · LUSHA-PHONE-FALLBACK-1S)
// ============================================================

/** Flag name constant for the Lusha phone reveal fallback scaffold. */
export const LUSHA_PHONE_REVEAL_FALLBACK_FLAG =
  'ENABLE_LUSHA_PHONE_REVEAL_FALLBACK';

/**
 * Returns true when ENABLE_LUSHA_PHONE_REVEAL_FALLBACK is exactly "true"
 * (case-insensitive, leading/trailing whitespace ignored).
 *
 * Default: false, fail-closed. This flag does NOT replace, weaken or
 * substitute isLushaPhoneRevealEnabled(): false above — that hard, non-env
 * ban on phone reveal for the existing V3 email-only client (enrichLushaContactsV3)
 * stays exactly as-is and is unaffected by this flag in either state.
 *
 * This is a SEPARATE flag for a distinct action: a manual, single-candidate
 * Lusha phone reveal fallback, offered only after Apollo's own phone reveal
 * already returned `no_phone_found`. Approved internally as Legal/Compliance GO,
 * Product GO (manual fallback), Spend GO (conditioned), single-candidate,
 * non-bulk, non-automatic, no-retry, no HubSpot write.
 *
 * The senior Lusha support ticket that used to gate it RESOLVED on 2026-07-31:
 * `v1.`-prefixed V3 contact ids may be reused later for /v3/contacts/enrich, and
 * `reveal:["phones"]` needs no entitlement beyond Enrich Contacts access plus
 * credits. Accordingly `LUSHA_CONTACT_ID_REUSE_CONFIRMED` and
 * `LUSHA_PHONE_ENTITLEMENT_CONFIRMED` (lusha-phone-fallback-core.ts) are both
 * `true`, so `evaluateLushaPhoneFallbackEligibility` CAN now reach `eligible` —
 * the opposite of what this comment said while the ticket was open. A 403 in
 * practice is still handled fail-closed as `provider_permission_error`.
 *
 * STATUS (actualizado en AGENT2A-PHONE-REVEAL-UI-STATE-1 § 9 — el texto anterior
 * afirmaba que este flag no estaba configurado en ningún entorno de Vercel y que
 * ninguna ruta, server action o componente lo leía; las dos afirmaciones dejaron
 * de ser ciertas y describían el estado congelado de LUSHA-PHONE-FALLBACK-1S):
 *   * el flag SÍ está registrado en Vercel y el fallback manual de Lusha es una
 *     ruta VIVA en Producción cuando resuelve a `"true"` (LUSHA-PHONE-FALLBACK-1
 *     y su cap de créditos posterior);
 *   * lo leen server actions y UI reales — `lusha-phone-fallback-actions.ts`, el
 *     drawer de candidatos y la 2ª pata del waterfall —, así que cambiar su valor
 *     SÍ tiene efecto en vivo;
 *   * su valor concreto no se puede leer desde el código ni desde `vercel env ls`
 *     (`type: sensitive`): sólo se confirma en runtime.
 *
 * Lo que NO cambió: sigue siendo fail-closed y por defecto `false`, y con el flag
 * OFF toda función que lo lee evalúa a ineligible/disabled ANTES de cualquier
 * llamada de red. Tampoco debilita `isLushaPhoneRevealEnabled(): false`, ni
 * autoriza por sí solo ningún gasto: cada reveal exige además su autorización
 * explícita.
 */
export function isLushaPhoneRevealFallbackEnabled(): boolean {
  return isEnvFlagEnabled(process.env[LUSHA_PHONE_REVEAL_FALLBACK_FLAG]);
}

/**
 * ¿La variable `ENABLE_LUSHA_PHONE_REVEAL_FALLBACK` EXISTE en este runtime?
 *
 * PRESENCIA, nunca el valor. Espejo EXACTO de `isPhoneRevealWaterfallFlagConfigured`, y
 * existe por la misma razón: en Vercel estos flags son `type: sensitive`, así que su valor
 * es ilegible para siempre (ni la API con `?decrypt=true` lo devuelve, ni hay `env get`) y
 * `vercel env ls` sólo prueba presencia. Sin este par de señales, «la variable está
 * ausente» y «la variable está presente con un valor que no es exactamente "true"» son
 * indistinguibles — y las dos dejan el fallback de Lusha APAGADO.
 *
 * Motivo concreto por el que se añade (AGENT2A-SEARCH-MORE-PHONES-1E): con este flag OFF el
 * planificador de «Buscar más números» devuelve `feature_disabled`, y el copy de ese motivo
 * es `null` a propósito (§ «un permiso de producto apagado se resuelve NO RENDERIZANDO»,
 * la lección de #287). El resultado visible es EXACTAMENTE «no hay CTA y no hay
 * explicación», que es indistinguible a ojo de un defecto del preflight. Distinguir las dos
 * cosas exige leer el flag en el runtime que se está mirando.
 *
 * Nunca devuelve, registra ni deriva el valor crudo — sólo su longitud tras `trim()`,
 * reducida a un booleano.
 */
export function isLushaPhoneRevealFallbackFlagConfigured(): boolean {
  const raw = process.env[LUSHA_PHONE_REVEAL_FALLBACK_FLAG];
  return typeof raw === 'string' && raw.trim().length > 0;
}

// ============================================================
// «Buscar más números» — flag DEDICADO de rollout (Agente 2A ·
// AGENT2A-SEARCH-MORE-PHONES-1H)
// ============================================================

/** Flag name constant for the dedicated «Buscar más números» rollout switch. */
export const SEARCH_MORE_PHONES_FLAG = 'ENABLE_SEARCH_MORE_PHONES';

/**
 * Returns true when ENABLE_SEARCH_MORE_PHONES is exactly "true"
 * (case-insensitive, leading/trailing whitespace ignored).
 *
 * Default: false, fail-closed. This is the ONLY permiso de producto que gobierna la
 * operación «Buscar más números» — el CTA del candidato, su preflight y su ejecución
 * pagada (`getSearchMorePhonesPreflightAction`, `searchMoreCandidatePhonesAction`,
 * `executeSearchMorePhonesForCandidate`).
 *
 * 1E→1H, un cambio de producto deliberado: hasta 1G, «Buscar más números» reutilizaba
 * `isLushaPhoneRevealFallbackEnabled()` — el kill switch del fallback MANUAL de
 * Lusha— con el argumento de que es "el kill switch real de cualquier reveal de
 * Lusha". Eso acopla dos rollouts que el producto quiere independientes: encender
 * «Buscar más números» para QA encendía TAMBIÉN el fallback manual, el
 * `legacy_lusha_only` y la pata Lusha del waterfall — tres caminos pagados
 * preexistentes que nadie pidió activar. Este flag rompe ese acoplamiento:
 *
 *   * ENABLE_SEARCH_MORE_PHONES gobierna EXCLUSIVAMENTE «Buscar más números»;
 *   * ENABLE_LUSHA_PHONE_REVEAL_FALLBACK sigue gobernando EXACTAMENTE lo que
 *     gobernaba antes de este hito — el fallback manual, un candidato a la vez—, y
 *     no se lee en ningún punto de «Buscar más números» a partir de 1H.
 *
 * Ninguno de los dos activa al otro, en ninguna dirección: ver el test de
 * independencia en `feature-flags.server.ts` §matrix y la guarda estática de
 * `search-more-phones-flag-independence-static.test.ts`.
 *
 * No se ha añadido a Vercel en ningún entorno por este hito: con la variable ausente
 * (el estado real hoy) el planificador de «Buscar más números» sigue devolviendo
 * `feature_disabled`, exactamente como antes de este cambio — sólo cambia CUÁL
 * variable hay que encender para autorizarlo cuando la dueña lo decida.
 */
export function isSearchMorePhonesEnabled(): boolean {
  return process.env[SEARCH_MORE_PHONES_FLAG]?.trim().toLowerCase() === 'true';
}

/**
 * ¿Existe la variable `ENABLE_SEARCH_MORE_PHONES` en este runtime?
 *
 * PRESENCIA, nunca el valor. Mismo motivo y misma forma que
 * `isLushaPhoneRevealFallbackFlagConfigured` / `isPhoneRevealWaterfallFlagConfigured`:
 * en Vercel estos flags son `type: sensitive`, así que sólo la presencia es legible
 * desde fuera del runtime, nunca el contenido.
 */
export function isSearchMorePhonesFlagConfigured(): boolean {
  const raw = process.env[SEARCH_MORE_PHONES_FLAG];
  return typeof raw === 'string' && raw.trim().length > 0;
}

// ============================================================
// Apollo → Lusha phone reveal WATERFALL (Agente 2A · AGENT2A-PHONE-WATERFALL-1)
// ============================================================

/** Flag name constant for the Apollo → Lusha phone reveal waterfall. */
export const PHONE_REVEAL_WATERFALL_FLAG = 'ENABLE_PHONE_REVEAL_WATERFALL';

/**
 * Returns true when ENABLE_PHONE_REVEAL_WATERFALL is exactly "true"
 * (case-insensitive, leading/trailing whitespace ignored).
 *
 * Default: false, fail-closed. Nunca es una variable pública del cliente: se resuelve
 * server-side y viaja al cliente solo como booleano, igual que
 * `isApolloPhoneRevealEnabled` / `isLushaPhoneRevealFallbackEnabled`.
 *
 * PRESENCIA (verificado 2026-08-04, AGENT2A-PHONE-REVEAL-UI-STATE-1): la variable
 * SÍ está registrada en el entorno Production de Vercel. El texto anterior decía
 * «NOT configured in any environment as of AGENT2A-PHONE-WATERFALL-1» y dejó de ser
 * cierto.
 *
 * Estar registrada NO significa estar encendida: el registro es `Encrypted`, así que
 * su valor es ilegible desde el código y desde `vercel env ls`, y cualquier valor que
 * no sea exactamente `"true"` deja el waterfall APAGADO. Confirmar el estado real
 * exige runtime: GET /api/debug/agent2a-phone-waterfall-config (admin-only) publica
 * `phone_reveal_waterfall_flag_configured` y
 * `phone_reveal_waterfall_enabled_resolved` por separado justamente para que
 * «listada» y «activa» no se confundan. No dar por supuesto ninguno de los dos.
 *
 * What it turns on: ONE operator click on "Revelar teléfono" authorizes a
 * two-leg reveal — Apollo first and, only if Apollo terminates as
 * `no_phone_found`, Lusha automatically underneath, with no second click and no
 * second modal. It reuses the reveal's own role authority — admin AND
 * commercial_manager (AGENT2A-WATERFALL-DEFAULT-REVEAL-BEHAVIOR-1): the waterfall
 * is the NORMAL behavior of the button for anyone who could already reveal, and
 * this flag is the only switch. With it off, every role keeps the Apollo-only flow.
 *
 * What it does NOT change in either state:
 *   * `isLushaPhoneRevealEnabled(): false` — the hard, non-env ban on phone
 *     reveal for the V3 email-only client (enrichLushaContactsV3) is untouched.
 *   * `ENABLE_LUSHA_PHONE_REVEAL_FALLBACK` — still the flag that authorizes any
 *     Lusha phone reveal at all. This flag only automates WHEN that already
 *     authorized fallback runs; with the fallback flag OFF the Lusha leg is
 *     `feature_disabled` no matter what this flag says. Both must be ON.
 *   * `ENABLE_APOLLO_PHONE_REVEAL` — still the flag that authorizes creating an
 *     Apollo reveal at all.
 *
 * With this flag OFF the waterfall path is inert: no run row is created, the
 * continuation hooks are never wired into the webhook / recovery cores, and the
 * UI renders exactly the pre-waterfall controls (Apollo reveal + the separate
 * manual Lusha button when it applies).
 */
export function isPhoneRevealWaterfallEnabled(): boolean {
  return isEnvFlagEnabled(process.env[PHONE_REVEAL_WATERFALL_FLAG]);
}

/**
 * ¿Existe la variable `ENABLE_PHONE_REVEAL_WATERFALL` en este runtime?
 *
 * PRESENCIA, no valor (AGENT2A-PHONE-REVEAL-UI-STATE-1 § 11). Devuelve `true`
 * cuando la variable está definida y no está vacía, sin revelar su contenido.
 * Existe porque «configurada» y «resuelta como activa» son preguntas distintas y
 * confundirlas es lo que hace imposible diagnosticar el estado real: una variable
 * presente con un valor que no sea exactamente `"true"` deja el waterfall APAGADO,
 * y sin este par de señales ese caso es indistinguible de la variable ausente.
 *
 * En Vercel los flags son `type: sensitive`: su valor es ilegible para siempre
 * (ni la API con `?decrypt=true` lo devuelve), así que `vercel env ls` sólo prueba
 * presencia. Este helper es el equivalente en runtime de esa comprobación, y el
 * endpoint de diagnóstico lo publica JUNTO a `isPhoneRevealWaterfallEnabled()`
 * para que el operador pueda distinguir los tres casos: ausente, presente-pero-no-
 * `"true"`, y presente-y-activa.
 *
 * Nunca devuelve, registra ni deriva el valor crudo — sólo su longitud tras
 * `trim()`, reducida a un booleano.
 */
export function isPhoneRevealWaterfallFlagConfigured(): boolean {
  const raw = process.env[PHONE_REVEAL_WATERFALL_FLAG];
  return typeof raw === 'string' && raw.trim().length > 0;
}

// ============================================================
// HubSpot Contact Auto-Sync (Agente 2A · AGENT2-CONTACT-HUBSPOT-AUTOSYNC-CUT3B)
// ============================================================

/**
 * Nombre de la variable que habilita la sincronización AUTOMÁTICA de un contacto oficial hacia
 * HubSpot justo después de aprobar su candidato.
 */
export const HUBSPOT_CONTACT_AUTO_SYNC_FLAG = 'HUBSPOT_CONTACT_AUTO_SYNC_ENABLED';

/**
 * ¿Puede la aprobación intentar sincronizar sola?
 *
 * Fail-closed vía el parser canónico: sólo el token exacto `true` la enciende, y CUALQUIER otra
 * cosa —ausente, vacía, `1`, `yes`, `TRUE!`— la deja APAGADA. En CUT-3B la variable no existe en
 * ningún entorno, así que el valor efectivo es `false` en todas partes: nada cambia para nadie
 * hasta que alguien la declare a propósito.
 *
 * Este lector es la ÚNICA puerta que consulta el entorno. El motor del autosync recibe el
 * booleano ya resuelto, para que las pruebas puedan inyectar `true` sin tocar `process.env` y
 * sin que exista una segunda forma de encenderlo.
 */
export function isHubSpotContactAutoSyncEnabled(): boolean {
  return isEnvFlagEnabled(process.env[HUBSPOT_CONTACT_AUTO_SYNC_FLAG]);
}

// ============================================================
// HubSpot Contact Auto PHONE UPDATE
// (Agente 2A · AGENT2-CONTACT-HUBSPOT-AUTO-PHONE-UPDATE-CUT3C)
// ============================================================

/**
 * Nombre de la variable que habilita el PATCH AUTOMÁTICO del teléfono de un contacto YA
 * vinculado, cuando un cambio local lo dejó pendiente.
 */
export const HUBSPOT_CONTACT_AUTO_PHONE_UPDATE_FLAG =
  'HUBSPOT_CONTACT_AUTO_PHONE_UPDATE_ENABLED';

/**
 * ¿Puede un cambio de teléfono viajar solo a HubSpot?
 *
 * Bandera SEPARADA de `HUBSPOT_CONTACT_AUTO_SYNC_ENABLED`, y la separación es el contrato, no un
 * detalle de implementación. Son dos políticas con dos riesgos distintos:
 *
 *   * el autosync (CUT-3B) CREA un contacto en el CRM del cliente. Se ejecuta una vez, sobre una
 *     ficha que una persona acababa de aprobar mirándola;
 *   * esto ACTUALIZA una ficha que ya vive en el CRM, y se dispara desde caminos que nadie está
 *     mirando —un merge, una edición, mañana un reveal—, potencialmente meses después.
 *
 * Un operador puede querer exactamente una de las dos. Reutilizar la bandera del autosync
 * convertiría «quiero que los contactos nuevos lleguen a HubSpot» en «autorizo escrituras
 * automáticas indefinidas sobre fichas existentes», que es una decisión que nadie tomó.
 *
 * Fail-closed vía el parser canónico: sólo el token exacto `true` la enciende. En CUT-3C la
 * variable no existe en ningún entorno, así que el valor efectivo es `false` en todas partes.
 *
 * Este lector es la ÚNICA puerta que consulta el entorno; el ejecutor recibe el booleano ya
 * resuelto para que las pruebas no tengan que tocar `process.env` y para que no exista una
 * segunda forma de encenderlo.
 */
export function isHubSpotContactAutoPhoneUpdateEnabled(): boolean {
  return isEnvFlagEnabled(process.env[HUBSPOT_CONTACT_AUTO_PHONE_UPDATE_FLAG]);
}

// ════════════════════════════════════════════════════════════════════════════
// Agente 1 · WATERFALL Apollo → Lusha (AGENT1-APOLLO-LUSHA-WATERFALL · CORTE 4)
// ════════════════════════════════════════════════════════════════════════════

export const AGENT1_APOLLO_LUSHA_WATERFALL_FLAG = 'ENABLE_AGENT1_APOLLO_LUSHA_WATERFALL';

/**
 * ¿Puede una ejecución del wizard continuar AUTOMÁTICAMENTE con Lusha cuando
 * Apollo terminó por debajo del objetivo de empresas útiles?
 *
 * ── 🔴 Qué automatiza y qué NO autoriza ──────────────────────────────────────
 *
 * Automatiza el MOMENTO: hoy la pierna Lusha existe pero sólo la dispara una
 * persona haciendo clic; con esta bandera encendida la dispara el hueco. No
 * autoriza a Lusha ni relaja ninguna otra puerta:
 *
 *   · `ENABLE_LUSHA_PREVIEW` sigue siendo el interruptor de Lusha. Con esa
 *     bandera apagada la pierna no corre aunque ésta esté encendida;
 *   · el presupuesto sigue siendo el de Lusha, con su propia reserva sobre
 *     `wizard_monthly_budget_periods`. Esta bandera no crea presupuesto, no
 *     crea reglas por agente y no toca la reserva de Apollo;
 *   · si Apollo ya cubrió el objetivo, la pierna no corre y no consume nada.
 *
 * ── 🔴 Fail-closed y por defecto APAGADA ─────────────────────────────────────
 *
 * Sólo el token exacto `true` la enciende (parser canónico). Ausente, vacía o
 * con cualquier otro token (`1`, `yes`, `on`) el waterfall NO existe: Apollo se
 * comporta exactamente como hoy y CERO llamadas a Lusha salen del wizard.
 *
 * En este hito la variable no está definida en ningún entorno, así que el valor
 * efectivo es `false` en todas partes, Producción incluida.
 */
export function isAgent1ApolloLushaWaterfallEnabled(): boolean {
  return isEnvFlagEnabled(process.env[AGENT1_APOLLO_LUSHA_WATERFALL_FLAG]);
}

/**
 * ¿Existe la variable en este runtime? PRESENCIA, nunca el valor.
 *
 * "Configurada" y "resuelta como activa" son preguntas distintas: en Vercel los
 * flags son `type: sensitive`, así que desde fuera sólo se puede probar que la
 * variable existe, no qué dice.
 */
export function isAgent1ApolloLushaWaterfallFlagConfigured(): boolean {
  return isEnvFlagConfigured(process.env[AGENT1_APOLLO_LUSHA_WATERFALL_FLAG]);
}

// ════════════════════════════════════════════════════════════════════════════
// Agente 1 · cursor de página de Lusha (AGENT1-LUSHA-PAGE-CURSOR-1)
// ════════════════════════════════════════════════════════════════════════════

export const AGENT1_LUSHA_PAGE_CURSOR_FLAG = 'ENABLE_AGENT1_LUSHA_PAGE_CURSOR';

/**
 * ¿Arranca cada rama de Lusha en la primera página que su búsqueda todavía no
 * pagó, en vez de en la 0?
 *
 * 🔴 No autoriza más gasto: las páginas por corrida, el techo de peticiones y la
 * reserva son los mismos. Cambia QUÉ páginas se piden, no cuántas.
 *
 * 🔴 Fail-closed y por defecto APAGADA: sólo el token exacto `true` la enciende.
 * Apagada, toda corrida arranca en la página 0, exactamente como antes.
 */
export function isAgent1LushaPageCursorEnabled(): boolean {
  return isEnvFlagEnabled(process.env[AGENT1_LUSHA_PAGE_CURSOR_FLAG]);
}

// ════════════════════════════════════════════════════════════════════════════
// Agente 1 · proveedor automático Apollo → Lusha (AGENT1-AUTO-PROVIDER-CASCADE-1)
// ════════════════════════════════════════════════════════════════════════════

export const AGENT1_AUTO_PROVIDER_CASCADE_FLAG = 'ENABLE_AGENT1_AUTO_PROVIDER_CASCADE';

/**
 * ¿Decide el SISTEMA con qué proveedor busca el Agente 1, sin preguntarle a nadie?
 *
 * Decisión de producto del 2026-09-24 (comparación Apollo vs Lusha con precios
 * reales): Apollo es el principal y Lusha el respaldo. Encendida:
 *
 *   · toda corrida del wizard va a Apollo (si su interruptor
 *     `ENABLE_APOLLO_COMPANY_SEARCH` está encendido; si no, Tavily, como hoy);
 *   · si Apollo no completa el objetivo, la pierna Lusha corre sola — con esta
 *     bandera la cascada queda encendida aunque `ENABLE_AGENT1_APOLLO_LUSHA_WATERFALL`
 *     no lo esté. `ENABLE_LUSHA_PREVIEW` y el presupuesto de Lusha siguen
 *     mandando: esta bandera no crea créditos ni relaja ninguna reserva;
 *   · desaparecen el selector «Proveedor de esta corrida» y el panel aparte de
 *     Lusha («Buscar con IA»): una petición de proveedor por corrida se ignora.
 *
 * 🔴 Fail-closed y por defecto APAGADA: sólo el token exacto `true` la enciende.
 * Apagada, todo funciona exactamente como antes de este corte.
 */
export function isAgent1AutoProviderCascadeEnabled(): boolean {
  return isEnvFlagEnabled(process.env[AGENT1_AUTO_PROVIDER_CASCADE_FLAG]);
}

/**
 * ¿Corre la pierna Lusha cuando Apollo se queda corto? La bandera propia del
 * waterfall O el modo automático. Es la ÚNICA pregunta que deben hacer los
 * caminos de ejecución; la observabilidad sigue publicando cada bandera por
 * separado.
 */
export function isAgent1LushaFallbackEffective(): boolean {
  return isAgent1ApolloLushaWaterfallEnabled() || isAgent1AutoProviderCascadeEnabled();
}

/**
 * ¿Puede un administrador elegir el proveedor de UNA corrida? Sólo con
 * `ENABLE_WIZARD_RUN_PROVIDER_OVERRIDE` y FUERA del modo automático: con el modo
 * automático encendido el proveedor lo decide el sistema, así que la petición se
 * ignora en el servidor y el selector no se ofrece en la pantalla.
 */
export function isWizardRunProviderOverrideEffective(): boolean {
  return isWizardRunProviderOverrideEnabled() && !isAgent1AutoProviderCascadeEnabled();
}

// ════════════════════════════════════════════════════════════════════════════
// Agente 1 · Tavily primero (AGENT1-TAVILY-FIRST-1)
// ════════════════════════════════════════════════════════════════════════════

export const AGENT1_TAVILY_FIRST_FLAG = 'ENABLE_AGENT1_TAVILY_FIRST';

/**
 * ¿Corre Tavily (gratis, 1.000 créditos al mes) ANTES de Apollo en el modo
 * automático? Si deja suficientes empresas para revisar, Apollo y Lusha no se
 * pagan. Sólo tiene sentido DENTRO del modo automático.
 *
 * 🔴 Fail-closed y por defecto APAGADA: sólo el token exacto `true` la enciende.
 */
export function isAgent1TavilyFirstEffective(): boolean {
  return isEnvFlagEnabled(process.env[AGENT1_TAVILY_FIRST_FLAG]) && isAgent1AutoProviderCascadeEnabled();
}

// ════════════════════════════════════════════════════════════════════════════
// Agente 1 · exclusión de dominios ya vistos en Apollo (AGENT1-APOLLO-SEEN-DOMAIN-EXCLUSION-1)
// ════════════════════════════════════════════════════════════════════════════

export const AGENT1_APOLLO_SEEN_DOMAIN_EXCLUSION_FLAG = 'ENABLE_AGENT1_APOLLO_SEEN_DOMAIN_EXCLUSION';

/**
 * ¿Le pide el wizard a Apollo que NO devuelva lo que ya es nuestro ni lo que
 * pagamos por ver en los últimos 30 días (`not_organization_websites_list`)?
 *
 * Apagada, la petición a Apollo es exactamente la de antes. Encendida, una
 * búsqueda agotada vuelve vacía —y Apollo no cobra las páginas vacías— en vez de
 * cobrar por traer las mismas empresas otra vez.
 *
 * 🔴 Fail-closed y por defecto APAGADA: sólo el token exacto `true` la enciende.
 */
export function isAgent1ApolloSeenDomainExclusionEnabled(): boolean {
  return isEnvFlagEnabled(process.env[AGENT1_APOLLO_SEEN_DOMAIN_EXCLUSION_FLAG]);
}

// ════════════════════════════════════════════════════════════════════════════
// Agente 1 · exclusión de dominios nuestros en Lusha (AGENT1-LUSHA-DOMAIN-EXCLUSION-1)
// ════════════════════════════════════════════════════════════════════════════

export const AGENT1_LUSHA_DOMAIN_EXCLUSION_FLAG = 'ENABLE_AGENT1_LUSHA_DOMAIN_EXCLUSION';

/**
 * ¿Le pide la pierna Lusha a Lusha que NO devuelva lo que ya es nuestro
 * (`filters.companies.exclude.domains`)?
 *
 * Apagada, la petición a Lusha es exactamente la de antes. Encendida, deja de
 * pagar por empresas que ya tenemos (Lusha cobra 1 crédito por cada 25 resultados).
 *
 * 🔴 Fail-closed y por defecto APAGADA: sólo el token exacto `true` la enciende.
 * Así, si Lusha rechazara el campo, se apaga y la pierna sigue como hoy.
 */
export function isAgent1LushaDomainExclusionEnabled(): boolean {
  return isEnvFlagEnabled(process.env[AGENT1_LUSHA_DOMAIN_EXCLUSION_FLAG]);
}

// ════════════════════════════════════════════════════════════════════════════
// Agente 1 · clasificador Claude de sector/tamaño (AGENT1-CLAUDE-CLASSIFIER-1)
// ════════════════════════════════════════════════════════════════════════════

export const AGENT1_CLAUDE_CLASSIFIER_FLAG = 'ENABLE_AGENT1_CLAUDE_CLASSIFIER';

/**
 * ¿Puede una persona pedir que Claude sugiera sector y tamaño (con fuente) para
 * los candidatos «para revisión» de un lote?
 *
 * Sólo SUGIERE: escribe `metadata.claude_classification` y NUNCA cambia el
 * estado del candidato. Usa el modelo y la credencial de Configuración → IA.
 *
 * 🔴 Fail-closed y por defecto APAGADA: sólo el token exacto `true` la enciende.
 */
export function isAgent1ClaudeClassifierEnabled(): boolean {
  return isEnvFlagEnabled(process.env[AGENT1_CLAUDE_CLASSIFIER_FLAG]);
}

// ════════════════════════════════════════════════════════════════════════════
// Agente 1 · rescate automático con Claude (AGENT1-CLAUDE-RESCUE-1)
// ════════════════════════════════════════════════════════════════════════════

export const AGENT1_CLAUDE_RESCUE_FLAG = 'ENABLE_AGENT1_CLAUDE_RESCUE';

/**
 * Al terminar cada búsqueda del asistente, ¿manda SellUp a Claude —en segundo
 * plano— las empresas a las que les faltan datos (sector/tamaño), y las
 * descartadas por falta de datos?
 *
 * Si Claude completa y la empresa pasa los filtros, queda en «Candidatos por
 * revisar»; si no pasa, en «Descartadas» con el motivo y la fuente. NUNCA
 * aprueba nada. Usa el modelo y la credencial de Configuración → IA.
 *
 * 🔴 Fail-closed y por defecto APAGADA: sólo el token exacto `true` la enciende.
 */
export function isAgent1ClaudeRescueEnabled(): boolean {
  return isEnvFlagEnabled(process.env[AGENT1_CLAUDE_RESCUE_FLAG]);
}

// ════════════════════════════════════════════════════════════════════════════
// Agente 1 · Claude busca el sitio oficial (AGENT1-CLAUDE-FIND-DOMAIN-1)
// ════════════════════════════════════════════════════════════════════════════

export const AGENT1_CLAUDE_DOMAIN_FINDER_FLAG = 'ENABLE_AGENT1_CLAUDE_DOMAIN_FINDER';

/**
 * Dentro del rescate con Claude, ¿se buscan también las empresas descartadas por
 * NO TENER DOMINIO (Apollo `missing_domain_final`)? Claude busca el sitio oficial;
 * SellUp lo comprueba (enlaza al mismo LinkedIn o el nombre coincide), revisa
 * duplicados en SellUp y HubSpot (sólo lectura) y la pasa por los mismos filtros.
 * NUNCA aprueba nada. Requiere además `ENABLE_AGENT1_CLAUDE_RESCUE`.
 *
 * 🔴 Fail-closed y por defecto APAGADA: sólo el token exacto `true` la enciende.
 */
export function isAgent1ClaudeDomainFinderEnabled(): boolean {
  return isEnvFlagEnabled(process.env[AGENT1_CLAUDE_DOMAIN_FINDER_FLAG]);
}

// ════════════════════════════════════════════════════════════════════════════
// Agente 1 · piloto «Claude busca empresas» (AGENT1-CLAUDE-COMPANY-SEARCH-1)
// ════════════════════════════════════════════════════════════════════════════

export const AGENT1_CLAUDE_COMPANY_SEARCH_FLAG = 'ENABLE_AGENT1_CLAUDE_COMPANY_SEARCH';

/**
 * ¿Puede un admin pedir, desde un lote, que Claude busque MÁS empresas del mismo
 * país e industria? Claude busca en la web; SellUp filtra lo que no salió de la
 * búsqueda y pasa el resto por la cadena de siempre (sitio, duplicados SellUp y
 * HubSpot en sólo lectura, país, sector, tamaño, «una empresa, un vendedor»). Escribe
 * en un lote NUEVO para medirlo aparte. NUNCA aprueba nada. Usa el modelo y la
 * credencial de Configuración → IA.
 *
 * 🔴 Fail-closed y por defecto APAGADA: sólo el token exacto `true` la enciende.
 */
export function isAgent1ClaudeCompanySearchEnabled(): boolean {
  return isEnvFlagEnabled(process.env[AGENT1_CLAUDE_COMPANY_SEARCH_FLAG]);
}

// ════════════════════════════════════════════════════════════════════════════
// Agente 1 · Claude busca empresas como ÚLTIMO paso de la corrida (AGENT1-CLAUDE-COMPANY-SEARCH-AUTO-1)
// ════════════════════════════════════════════════════════════════════════════

export const AGENT1_CLAUDE_COMPANY_SEARCH_AUTO_FLAG = 'ENABLE_AGENT1_CLAUDE_COMPANY_SEARCH_AUTO';

/**
 * Al final de cada búsqueda del asistente, si después del banco, la capa gratuita,
 * Tavily, Apollo y Lusha todavía falta para la meta y queda tiempo, ¿busca Claude más
 * empresas en el MISMO lote? Tope: 2 llamadas por corrida (≈ US$0,25). Mismas
 * compuertas de siempre; nunca aprueba nada. Decisión de la dueña 02-10: automático.
 *
 * 🔴 Fail-closed y por defecto APAGADA: sólo el token exacto `true` la enciende.
 */
export function isAgent1ClaudeCompanySearchAutoEnabled(): boolean {
  return isEnvFlagEnabled(process.env[AGENT1_CLAUDE_COMPANY_SEARCH_AUTO_FLAG]);
}

// ════════════════════════════════════════════════════════════════════════════
// Agente 1 · Búsqueda en árbol de una empresa (AGENT1-CORPORATE-TREE-1)
// ════════════════════════════════════════════════════════════════════════════

export const AGENT1_CORPORATE_TREE_SEARCH_FLAG = 'ENABLE_AGENT1_CORPORATE_TREE_SEARCH';

/**
 * Desde una empresa, Claude busca su grupo y matriz, sus filiales y la misma
 * empresa en otros países; lo encontrado entra por la importación (mismas
 * compuertas) y queda en «Por revisar». Gasta Claude (≈ una llamada por rama; nada si
 * se reutiliza el árbol guardado del grupo, 30 días) y, con su propia bandera, una ficha
 * de Apollo. Nunca Lusha. Apagada, la opción del chat dice «Próximamente».
 *
 * 🔴 Fail-closed y por defecto APAGADA: sólo el token exacto `true` la enciende.
 */
export function isAgent1CorporateTreeSearchEnabled(): boolean {
  return isEnvFlagEnabled(process.env[AGENT1_CORPORATE_TREE_SEARCH_FLAG]);
}

export const AGENT1_CORPORATE_TREE_APOLLO_FLAG = 'ENABLE_AGENT1_CORPORATE_TREE_APOLLO';

/**
 * AGENT1-CORPORATE-TREE-4 — ¿El árbol pide a Apollo la ficha de la empresa de partida (por
 * su web) para sumar sus filiales (`suborganizations`)? UNA llamada por corrida: 1 crédito
 * si Apollo la conoce (0 si no, y ninguno si se reutiliza el árbol guardado). Pasa por la
 * cuota de Apollo. La búsqueda por nombre se quitó el 15-10 (Apollo Support).
 *
 * 🔴 Fail-closed y por defecto APAGADA: sólo el token exacto `true` la enciende.
 */
export function isAgent1CorporateTreeApolloEnabled(): boolean {
  return isEnvFlagEnabled(process.env[AGENT1_CORPORATE_TREE_APOLLO_FLAG]);
}

// ════════════════════════════════════════════════════════════════════════════
// Agente 1 · «Proveedores de una empresa» — Fase 1 (AGENT1-SUPPLIER-SEARCH-1)
// ════════════════════════════════════════════════════════════════════════════

export const AGENT1_SUPPLIER_SEARCH_FLAG = 'ENABLE_AGENT1_SUPPLIER_SEARCH';

/**
 * ¿Ofrece el asistente la forma de búsqueda «Proveedores de una empresa»? La persona
 * escribe una empresa de referencia (p. ej. «Ecopetrol»), país e industria, y Claude
 * busca en la web empresas de esa industria con evidencia pública de que le venden
 * (casos de éxito, «nuestros clientes»). Pasan por la cadena de siempre (sitio,
 * duplicados SellUp y HubSpot en sólo lectura, número fiscal, país, sector, tamaño,
 * «una empresa, un vendedor»). Tope: 2 llamadas a Claude por corrida (≈ US$0,25),
 * regido por la cuota de Proveedores. NUNCA aprueba nada; 0 Apollo, 0 Lusha.
 *
 * 🔴 Fail-closed y por defecto APAGADA: sólo el token exacto `true` la enciende.
 * Apagada, la opción sigue como «Próximamente» y el servidor rechaza el modo.
 */
export function isAgent1SupplierSearchEnabled(): boolean {
  return isEnvFlagEnabled(process.env[AGENT1_SUPPLIER_SEARCH_FLAG]);
}

// ════════════════════════════════════════════════════════════════════════════
// Agentes 1 y 2 · empresas libres de HubSpot como fuente (HUBSPOT-FREE-POOL-SOURCE-1)
// ════════════════════════════════════════════════════════════════════════════

export const HUBSPOT_FREE_POOL_FLAG = 'ENABLE_HUBSPOT_FREE_POOL';

/**
 * ¿Usa SellUp las empresas LIBRES de HubSpot (Recycled, en bolsa «Sales país», sin
 * dueño o con dueño desactivado; nunca clientes ni con negocio abierto)?
 *
 * Encendida:
 *   · el Agente 1 las busca PRIMERO en cada búsqueda por criterios (US$0);
 *   · en todos los modos (Tavily, Apollo, Claude, banco, árbol, competidores,
 *     proveedores) una coincidencia con una empresa libre de HubSpot deja de
 *     descartarse como «ya existe en HubSpot» y entra marcada «Libre en HubSpot».
 *
 * Apagada, todo exactamente como antes: cualquier coincidencia con HubSpot se descarta.
 * Sólo lectura de HubSpot; el cambio de dueño al aprobar va por su propia bandera.
 *
 * 🔴 Fail-closed y por defecto APAGADA: sólo el token exacto `true` la enciende.
 */
export function isHubSpotFreePoolEnabled(): boolean {
  return isEnvFlagEnabled(process.env[HUBSPOT_FREE_POOL_FLAG]);
}

export const HUBSPOT_FREE_POOL_OWNER_WRITEBACK_FLAG = 'ENABLE_HUBSPOT_FREE_POOL_OWNER_WRITEBACK';

/**
 * Al APROBAR una empresa que estaba libre en HubSpot, ¿la toma el vendedor de SellUp
 * en HubSpot? Decisión de la dueña (15-10): dueño = vendedor, estado de lead «New»
 * (deja de verse libre y el ciclo de 120 días vuelve a empezar) y los contactos de
 * la empresa pasan al vendedor (salvo los de otro vendedor activo). HubSpot pone solo
 * la Fecha Asignación al cambiar el dueño. Antes de escribir se vuelve a comprobar que siga libre; si alguien la tomó
 * por HubSpot, no se toca.
 *
 * Es ESCRITURA en HubSpot de Producción: requiere autorización explícita de la dueña
 * para encenderla.
 *
 * 🔴 Fail-closed y por defecto APAGADA: sólo el token exacto `true` la enciende.
 */
export function isHubSpotFreePoolOwnerWritebackEnabled(): boolean {
  return isEnvFlagEnabled(process.env[HUBSPOT_FREE_POOL_OWNER_WRITEBACK_FLAG]);
}

// ════════════════════════════════════════════════════════════════════════════
// Agente 3 · Primera llamada (AGENT3-FIRST-CALL-1)
// ════════════════════════════════════════════════════════════════════════════

export const AGENT3_FIRST_CALL_FLAG = 'ENABLE_AGENT3_FIRST_CALL';

/**
 * ¿Está el botón «Preparar primera llamada»? El agente investiga la empresa (sitio
 * oficial, noticias de Tavily, búsqueda web de Claude con tope) y redacta el guion.
 * Gasta Claude y créditos de Tavily, siempre detrás del tope de «Presupuesto y
 * créditos», y sólo cuando alguien pulsa el botón. No escribe en HubSpot.
 *
 * Necesita la migración 153 aplicada.
 *
 * 🔴 Fail-closed y por defecto APAGADA: sólo el token exacto `true` la enciende.
 */
export function isAgent3FirstCallEnabled(): boolean {
  return isEnvFlagEnabled(process.env[AGENT3_FIRST_CALL_FLAG]);
}

// ════════════════════════════════════════════════════════════════════════════
// AGENT1-COMPETITOR-WATCH-1 — «Seguir esta referencia» (Competidores, migración 156)
// ════════════════════════════════════════════════════════════════════════════

export const AGENT1_COMPETITOR_WATCH_FLAG = 'ENABLE_AGENT1_COMPETITOR_WATCH';

/**
 * El resumen semanal (lunes, dentro del cron diario de Agente 1) que avisa en la
 * campana cuántas competidoras nuevas trajo el equipo para cada referencia seguida.
 * Nunca busca ni gasta: «Buscar de nuevo» es un clic del vendedor. Necesita la
 * migración 156 aplicada.
 *
 * 🔴 Fail-closed y por defecto APAGADA: sólo el token exacto `true` la enciende.
 */
export function isAgent1CompetitorWatchEnabled(): boolean {
  return isEnvFlagEnabled(process.env[AGENT1_COMPETITOR_WATCH_FLAG]);
}

/**
 * Búsqueda extendida (waterfall de Apollo como último recurso, propuesta de Bryan
 * 03-12). Apagada por defecto: con ella apagada no aparece la opción en el menú,
 * ni el modal, ni los botones, y el servidor rechaza cualquier búsqueda. Encendida,
 * cada persona decide si la activa y cada búsqueda la lanza ella con un botón.
 */
export const APOLLO_EXTENDED_SEARCH_FLAG = 'ENABLE_APOLLO_EXTENDED_SEARCH';

export function isApolloExtendedSearchEnabled(): boolean {
  return isEnvFlagEnabled(process.env[APOLLO_EXTENDED_SEARCH_FLAG]);
}

/**
 * Regla comercial (feedback 04-12): el responsable de una empresa es quien la TRABAJÓ en
 * HubSpot en los últimos 3 meses (llamadas, reuniones, correos, notas), no sólo el dueño
 * que figura allí. Encendida, al consultar o vincular una empresa SellUp cambia su
 * responsable a esa persona si es usuario activo de SellUp. Nunca escribe en HubSpot.
 *
 * 🔴 Fail-closed y por defecto APAGADA. Apagada, igual se guarda quién trabajó la empresa
 * y la ficha lo avisa (sin cambiar a nadie), para revisar antes de encenderla.
 */
export const ACCOUNT_OWNER_FROM_ACTIVITY_FLAG = 'ENABLE_ACCOUNT_OWNER_FROM_ACTIVITY';

export function isAccountOwnerFromActivityEnabled(): boolean {
  return isEnvFlagEnabled(process.env[ACCOUNT_OWNER_FROM_ACTIVITY_FLAG]);
}

/**
 * ACCOUNT-WEB-PRESENCE-1 (10-12) — el motor de completar empresas llena siempre en SellUp el
 * sitio web y el LinkedIn; esta bandera decide si además los escribe en HubSpot (sólo si allá
 * están vacíos). País e industria siguen como siempre.
 *
 * 🔴 Fail-closed y por defecto APAGADA: subir datos nuevos a HubSpot lo enciende la dueña.
 */
export const HUBSPOT_WEB_PRESENCE_WRITEBACK_FLAG = 'ENABLE_HUBSPOT_WEB_PRESENCE_WRITEBACK';

export function isHubSpotWebPresenceWritebackEnabled(): boolean {
  return isEnvFlagEnabled(process.env[HUBSPOT_WEB_PRESENCE_WRITEBACK_FLAG]);
}
