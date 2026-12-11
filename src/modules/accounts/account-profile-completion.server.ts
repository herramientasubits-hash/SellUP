// ACCOUNT-PROFILE-COMPLETION-1 — Completar país e industria de una empresa y sincronizar con HubSpot
// ACCOUNT-WEB-PRESENCE-1 (10-12) — también el sitio web (del dominio, gratis) y el LinkedIn
// (HubSpot → enlace del sitio oficial → la misma consulta a Claude que deduce la industria).
//
// Cada vez que una empresa nace de HubSpot (o se vincula a una), se intenta completar lo que
// le falta: el país (gratis, de lo que ya tiene o del dominio) y la industria (Claude lee el
// sitio oficial; tiene costo y respeta el tope de «Presupuesto y créditos»). Lo completado se
// escribe también en HubSpot, sólo en los campos que allá estén vacíos, para que ambos lados
// queden iguales. Nunca lanza: la aprobación o la búsqueda de contactos ya terminó.

import { after } from 'next/server';
import type { SupabaseClient } from '@supabase/supabase-js';
import { isHubSpotWebPresenceWritebackEnabled } from '@/lib/feature-flags.server';
import { createSupabaseAdminClient } from '@/lib/supabase/admin';
import { checkProviderQuotaAvailable } from '@/modules/budgets/budget-resolution';
import { resolveMacroIndustryByDisplayName } from '@/modules/macro-industry-catalog/macro-industries';
import { logProviderUsage } from '@/modules/usage-tracking/logging';
import { mapCountryToCode } from '@/server/agents/contact-enrichment-toolkit/company-resolver-core';
import {
  classifyCompanyLive,
  loadClassifierCatalog,
  resolveActiveAnthropicModel,
} from '@/server/agents/prospecting-toolkit/claude-classifier/classify-batch-candidates.server';
import {
  CLAUDE_CLASSIFIER_OPERATION_KEY,
  CLAUDE_CLASSIFIER_PROVIDER_KEY,
  type CompanyClassificationResult,
  type VerifiedLinkedInCompany,
} from '@/server/agents/prospecting-toolkit/claude-classifier/types';
import { extractLinkedInCompanyUrlsFromHtml } from '@/server/agents/prospecting-toolkit/linkedin-website-social-extractor';
import { fetchSafePageHtml } from '@/server/agents/prospecting-toolkit/website-verifier';
import { getCountryNameFromCode, readHubSpotCompanyProperties } from '@/server/integrations/hubspot-company-create';
import { updateHubSpotCompanyProperties } from '@/server/integrations/hubspot-company-update';
import { hubSpotPaisForCountryCode } from '@/server/integrations/hubspot-free-company-policy';
import { readHubSpotCompanyContactLocations } from '@/server/integrations/hubspot-company-contact-locations';
import {
  buildHubSpotFillProperties,
  cleanCountryLabel,
  consensusCountryFromContacts,
  countryCodeFromDescription,
  countryCodeFromPhone,
  macroIndustryFromHubSpotIndustry,
  missingProfileFields,
  planCountryCompletion,
  type CountryHints,
} from './account-profile-completion';
import {
  buildHubSpotWebPresenceFill,
  isSameSite,
  missingWebPresenceFields,
  pickVerifiedLinkedIn,
  websiteFromDomain,
  type LinkedInSource,
  type MissingWebPresenceField,
  type PickedLinkedIn,
} from './account-web-presence';

/** Una consulta a Claude por empresa cada 30 días: si no encontró nada, no se repite a diario. */
const CLAUDE_RETRY_AFTER_MS = 30 * 24 * 60 * 60 * 1000;

const EXTRA_COUNTRY_NAMES: Record<string, string> = { US: 'Estados Unidos', ES: 'España' };

function countryNameFromCode(code: string | null): string | null {
  if (!code) return null;
  return getCountryNameFromCode(code) ?? EXTRA_COUNTRY_NAMES[code.toUpperCase()] ?? null;
}

type AccountRow = {
  id: string;
  name: string;
  domain: string | null;
  website: string | null;
  country: string | null;
  country_code: string | null;
  industry: string | null;
  linkedin_url: string | null;
  hubspot_company_id: string | null;
  metadata: Record<string, unknown> | null;
};

export type CompletedProfileField = 'country' | 'industry' | MissingWebPresenceField;

export interface CompleteAccountProfileResult {
  status: 'complete' | 'updated' | 'nothing_found' | 'account_unavailable';
  filled: CompletedProfileField[];
  /** `skipped`: quien llamó pidió no escribir en HubSpot (`writeHubSpot: false`). */
  hubspot: { status: 'not_linked' | 'nothing_to_write' | 'written' | 'failed' | 'skipped'; written: string[] };
  /** Lo que sigue vacío después del intento. */
  stillMissing: CompletedProfileField[];
}

/**
 * ¿Ya se le preguntó a Claude hace menos de 30 días? `industry_attempted_at` es el nombre
 * anterior a ACCOUNT-WEB-PRESENCE-1 (cuando Claude sólo buscaba la industria): se sigue leyendo.
 */
function recentClaudeAttempt(metadata: Record<string, unknown> | null, nowMs: number): boolean {
  const completion = metadata?.profile_completion as
    | { claude_attempted_at?: unknown; industry_attempted_at?: unknown }
    | undefined;
  return withinRetryWindow(completion?.claude_attempted_at ?? completion?.industry_attempted_at, nowMs);
}

/** ¿Ya se buscó el LinkedIn en el sitio oficial hace menos de 30 días? Evita descargarlo en cada pasada. */
function recentSiteLinksCheck(metadata: Record<string, unknown> | null, nowMs: number): boolean {
  const completion = metadata?.profile_completion as { site_links_checked_at?: unknown } | undefined;
  return withinRetryWindow(completion?.site_links_checked_at, nowMs);
}

function withinRetryWindow(raw: unknown, nowMs: number): boolean {
  const at = typeof raw === 'string' ? Date.parse(raw) : NaN;
  return Number.isFinite(at) && nowMs - at < CLAUDE_RETRY_AFTER_MS;
}

/** ENRICH-ACCURACY-1 — el LinkedIn que se propuso y no pasó las reglas, para revisarlo. */
export interface RejectedLinkedIn {
  url: string;
  reason: string;
}

export interface ClaudeProfileOutcome {
  industry: string | null;
  linkedin: VerifiedLinkedInCompany | null;
  attempted: boolean;
  linkedinRejected?: RejectedLinkedIn | null;
}

const NO_CLAUDE: ClaudeProfileOutcome = { industry: null, linkedin: null, attempted: false, linkedinRejected: null };

/** Una sola consulta a Claude (lee el sitio oficial): industria y LinkedIn verificado. */
async function classifyWithClaude(
  admin: SupabaseClient,
  account: AccountRow,
  websiteOrDomain: string | null,
  countryCode: string | null,
  countryName: string | null,
  actorUserId: string | null,
  nowIso: string,
): Promise<ClaudeProfileOutcome> {
  if (!websiteOrDomain) return NO_CLAUDE;

  const active = await resolveActiveAnthropicModel();
  if ('error' in active) return NO_CLAUDE;
  const quota = await checkProviderQuotaAvailable(CLAUDE_CLASSIFIER_PROVIDER_KEY);
  if (!quota.allowed) return NO_CLAUDE;
  const catalog = await loadClassifierCatalog(admin);
  if (catalog.length === 0) return NO_CLAUDE;

  const result: CompanyClassificationResult = await classifyCompanyLive(
    {
      candidateId: account.id,
      name: account.name,
      websiteOrDomain,
      countryCode,
      countryName,
      currentIndustryId: null,
      currentIndustryName: null,
    },
    catalog,
    active,
  );

  if (result.usage) {
    await logProviderUsage({
      usage_key: `account_profile_completion:${account.id}:${nowIso}`,
      provider_key: CLAUDE_CLASSIFIER_PROVIDER_KEY,
      operation_key: CLAUDE_CLASSIFIER_OPERATION_KEY,
      // Mismo clasificador, pero es el módulo de empresas de HubSpot, no el Agente 1.
      agent_key: 'accounts',
      agent_step: 'completar_cuenta',
      model: result.usage.model,
      input_tokens: result.usage.inputTokens,
      output_tokens: result.usage.outputTokens,
      results_returned: result.sector || result.linkedin ? 1 : 0,
      estimated_cost_usd: result.usage.estimatedCostUsd,
      status: result.outcome === 'model_error' ? 'error' : 'success',
      error_code: result.errorCode ?? undefined,
      duration_ms: result.durationMs,
      triggered_by: actorUserId ?? undefined,
      metadata: { purpose: 'account_profile_completion', account_id: account.id, outcome: result.outcome },
    });
  }

  // Sólo una macro del catálogo vigente: lo demás no se escribe en ningún lado.
  const macro = result.sector ? resolveMacroIndustryByDisplayName(result.sector.industryName) : null;
  const rejected = result.rejected.find((entry) => entry.field === 'linkedin' && entry.url);
  return {
    industry: macro?.displayName ?? null,
    linkedin: result.linkedin ?? null,
    attempted: true,
    linkedinRejected: rejected?.url ? { url: rejected.url, reason: rejected.reason } : null,
  };
}

interface HubSpotClues {
  countryHints: CountryHints;
  industry: string | null;
  website: string | null;
  linkedin: string | null;
}

/** Lo que la ficha de HubSpot (y sus contactos) insinúa sobre país, industria, web y LinkedIn. Sólo lectura. */
async function loadHubSpotClues(
  account: AccountRow,
  missing: Array<'country' | 'industry'>,
  webMissing: MissingWebPresenceField[],
  deps: ProfileCompletionDeps,
): Promise<HubSpotClues> {
  const none: HubSpotClues = { countryHints: {}, industry: null, website: null, linkedin: null };
  if (!account.hubspot_company_id) return none;
  const result = await deps.readHubSpotProperties(account.hubspot_company_id, [
    'phone',
    'description',
    'industry',
    'website',
    'linkedin_company_page',
  ]);
  const props = result.ok ? (result.properties ?? {}) : {};
  const countryHints: CountryHints = {};
  if (missing.includes('country')) {
    countryHints.phone = countryCodeFromPhone(props.phone);
    countryHints.description = countryCodeFromDescription(props.description);
    const contacts = await deps.readHubSpotContactLocations(account.hubspot_company_id);
    countryHints.contacts = consensusCountryFromContacts(contacts, (name) => mapCountryToCode(name));
  }
  return {
    countryHints,
    industry: missing.includes('industry') ? macroIndustryFromHubSpotIndustry(props.industry) : null,
    website: webMissing.includes('website') ? (props.website ?? null) : null,
    linkedin: webMissing.includes('linkedin') ? (props.linkedin_company_page ?? null) : null,
  };
}

/**
 * El enlace a LinkedIn suele estar en el PIE de la portada: con el tope por defecto de la
 * descarga segura (50 KB) no aparece (probado 10-12 con alpina.com: 470 KB). Mismo tope que el
 * extractor de LinkedIn del Agente 1.
 */
const SITE_LINKS_MAX_HTML_BYTES = 512_000;
const SITE_LINKS_TIMEOUT_MS = 8_000;

/** Enlaces a linkedin.com/company en la portada del sitio oficial (descarga segura, gratis). */
async function loadOfficialSiteLinkedInLinks(websiteOrDomain: string | null): Promise<string[]> {
  if (!websiteOrDomain) return [];
  try {
    const page = await fetchSafePageHtml(websiteOrDomain, SITE_LINKS_TIMEOUT_MS, SITE_LINKS_MAX_HTML_BYTES);
    if (!page.html || !isSameSite(websiteOrDomain, page.finalUrl)) return [];
    return extractLinkedInCompanyUrlsFromHtml(page.html);
  } catch (err) {
    console.error('[account-profile-completion] official site fetch failed', {
      websiteOrDomain,
      error: err instanceof Error ? err.message : err,
    });
    return [];
  }
}

/** Lo que sale de SellUp (HubSpot, el sitio oficial, Claude): inyectable para probar sin red. */
export interface ProfileCompletionDeps {
  readHubSpotProperties: typeof readHubSpotCompanyProperties;
  readHubSpotContactLocations: typeof readHubSpotCompanyContactLocations;
  updateHubSpotProperties: typeof updateHubSpotCompanyProperties;
  loadOfficialSiteLinkedInLinks: (websiteOrDomain: string | null) => Promise<string[]>;
  classifyWithClaude: typeof classifyWithClaude;
  /** `ENABLE_HUBSPOT_WEB_PRESENCE_WRITEBACK`: sitio web y LinkedIn también a HubSpot. */
  webPresenceWritebackEnabled: () => boolean;
}

export const defaultProfileCompletionDeps: ProfileCompletionDeps = {
  readHubSpotProperties: readHubSpotCompanyProperties,
  readHubSpotContactLocations: readHubSpotCompanyContactLocations,
  updateHubSpotProperties: updateHubSpotCompanyProperties,
  loadOfficialSiteLinkedInLinks,
  classifyWithClaude,
  webPresenceWritebackEnabled: isHubSpotWebPresenceWritebackEnabled,
};

export async function completeAccountProfile(
  admin: SupabaseClient,
  input: {
    accountId: string;
    actorUserId: string | null;
    nowIso: string;
    useClaude?: boolean;
    /**
     * HUBSPOT-ENRICHMENT-REQUEST-1 — `false` completa sólo en SellUp: el Agente 1 no escribe
     * en HubSpot. Por defecto se mantiene el comportamiento de siempre (escribe lo vacío).
     */
    writeHubSpot?: boolean;
  },
  deps: ProfileCompletionDeps = defaultProfileCompletionDeps,
): Promise<CompleteAccountProfileResult> {
  const unavailable: CompleteAccountProfileResult = {
    status: 'account_unavailable',
    filled: [],
    hubspot: { status: 'not_linked', written: [] },
    stillMissing: [],
  };
  const { data, error } = await admin
    .from('accounts')
    .select('id, name, domain, website, country, country_code, industry, linkedin_url, hubspot_company_id, metadata')
    .eq('id', input.accountId)
    .is('archived_at', null)
    .maybeSingle();
  if (error || !data) return unavailable;
  const account = data as unknown as AccountRow;

  const missing = missingProfileFields(account);
  const webMissing = missingWebPresenceFields(account);
  const allMissing: CompletedProfileField[] = [...missing, ...webMissing];
  if (allMissing.length === 0) {
    return { status: 'complete', filled: [], hubspot: { status: 'nothing_to_write', written: [] }, stillMissing: [] };
  }

  const patch: Record<string, string> = {};
  const filled: CompletedProfileField[] = [];
  let countryCompletion: ReturnType<typeof planCountryCompletion> = null;

  const clues = await loadHubSpotClues(account, missing, webMissing, deps);
  if (missing.includes('country')) {
    countryCompletion = planCountryCompletion(
      account,
      { nameToCode: (name) => mapCountryToCode(name), codeToName: countryNameFromCode },
      clues.countryHints,
    );
    if (countryCompletion) {
      patch.country = countryCompletion.country;
      patch.country_code = countryCompletion.country_code;
      filled.push('country');
    }
  }

  // Primero la industria estándar de HubSpot (gratis); Claude sólo si eso no alcanza.
  if (missing.includes('industry') && clues.industry) {
    patch.industry = clues.industry;
    filled.push('industry');
  }

  // Sitio web: el de HubSpot o, si no, el del dominio de la empresa. Gratis.
  let websiteSource: 'hubspot' | 'domain' | null = null;
  if (webMissing.includes('website')) {
    const fromHubSpot = websiteFromDomain(clues.website);
    const website = fromHubSpot ?? websiteFromDomain(account.domain);
    if (website) {
      patch.website = website;
      websiteSource = fromHubSpot ? 'hubspot' : 'domain';
      filled.push('website');
    }
  }
  const siteForReading = patch.website ?? account.website ?? account.domain;

  // LinkedIn gratis: HubSpot y, si no, el enlace del propio sitio oficial.
  const linkedinBase = { name: account.name, domain: account.domain, countryCode: patch.country_code ?? account.country_code };
  let linkedin: PickedLinkedIn | null = null;
  let siteLinksChecked = false;
  if (webMissing.includes('linkedin')) {
    linkedin = pickVerifiedLinkedIn({ ...linkedinBase, hubspotValue: clues.linkedin, siteLinks: [], claude: null });
    if (!linkedin && siteForReading && !recentSiteLinksCheck(account.metadata, Date.now())) {
      siteLinksChecked = true;
      const siteLinks = await deps.loadOfficialSiteLinkedInLinks(siteForReading);
      linkedin = pickVerifiedLinkedIn({ ...linkedinBase, hubspotValue: null, siteLinks, claude: null });
    }
  }

  // Claude (con costo y tope de presupuesto): una sola consulta sirve para la industria y el LinkedIn.
  const needsIndustry = missing.includes('industry') && !patch.industry;
  const needsLinkedIn = webMissing.includes('linkedin') && !linkedin;
  let claudeAttempted = false;
  let linkedinRejected: RejectedLinkedIn | null = null;
  if ((needsIndustry || needsLinkedIn) && input.useClaude !== false && !recentClaudeAttempt(account.metadata, Date.now())) {
    const code = patch.country_code ?? account.country_code;
    const name = patch.country ?? cleanCountryLabel(account.country);
    const outcome = await deps.classifyWithClaude(admin, account, siteForReading, code, name, input.actorUserId, input.nowIso);
    claudeAttempted = outcome.attempted;
    if (needsIndustry && outcome.industry) {
      patch.industry = outcome.industry;
      filled.push('industry');
    }
    if (needsLinkedIn && outcome.linkedin) {
      linkedin = pickVerifiedLinkedIn({ ...linkedinBase, hubspotValue: null, siteLinks: [], claude: outcome.linkedin });
      if (!linkedin) linkedinRejected = { url: outcome.linkedin.url, reason: 'linkedin_auto_generated_page' };
    } else if (needsLinkedIn) {
      linkedinRejected = outcome.linkedinRejected ?? null;
    }
  }
  const linkedinSource: LinkedInSource | null = linkedin?.source ?? null;
  if (linkedin) {
    patch.linkedin_url = linkedin.url;
    filled.push('linkedin');
  }

  if (filled.length === 0 && !claudeAttempted && !siteLinksChecked) {
    return { status: 'nothing_found', filled, hubspot: { status: 'nothing_to_write', written: [] }, stillMissing: allMissing };
  }

  const stillMissing = allMissing.filter((field) => !filled.includes(field));
  // Claude tarda: se relee `metadata` justo antes de escribir para no pisar lo que otro
  // proceso (p. ej. el completado con fuentes oficiales) haya guardado mientras tanto.
  const fresh = await admin.from('accounts').select('metadata').eq('id', input.accountId).maybeSingle();
  const currentMetadata = ((fresh.data?.metadata as Record<string, unknown> | null | undefined) ?? account.metadata ?? {});
  const previous = (currentMetadata.profile_completion ?? {}) as Record<string, unknown>;
  const { error: updateError } = await admin
    .from('accounts')
    .update({
      ...patch,
      ...(input.actorUserId ? { updated_by: input.actorUserId } : {}),
      metadata: {
        ...currentMetadata,
        profile_completion: {
          ...previous,
          completed_at: input.nowIso,
          // Nombres de columna, como los demás completados (`linkedin` → `linkedin_url`).
          filled_columns: filled.map((field) => (field === 'linkedin' ? 'linkedin_url' : field)),
          country_source: countryCompletion?.source ?? previous.country_source ?? null,
          website_source: websiteSource ?? previous.website_source ?? null,
          linkedin_source: linkedinSource ?? previous.linkedin_source ?? null,
          ...(claudeAttempted ? { claude_attempted_at: input.nowIso } : {}),
          ...(siteLinksChecked ? { site_links_checked_at: input.nowIso } : {}),
          // Lo que se propuso y no pasó: sirve para revisar el caso y, más adelante, confirmarlo a mano.
          ...(linkedinRejected && !linkedin ? { linkedin_rejected: { ...linkedinRejected, at: input.nowIso } } : {}),
        },
      },
    })
    .eq('id', input.accountId);
  if (updateError) {
    console.error('[account-profile-completion] update failed', { accountId: input.accountId, error: updateError.message });
    return unavailable;
  }

  const hubspot: CompleteAccountProfileResult['hubspot'] =
    input.writeHubSpot === false
      ? { status: 'skipped', written: [] }
      : await writeBackToHubSpot(deps, account, {
          country: patch.country ?? null,
          pais: hubSpotPaisForCountryCode(patch.country_code),
          industry: patch.industry ?? null,
          // Bandera apagada ⇒ el sitio web y el LinkedIn se quedan sólo en SellUp.
          website: deps.webPresenceWritebackEnabled() ? (patch.website ?? null) : null,
          linkedin: deps.webPresenceWritebackEnabled() ? (patch.linkedin_url ?? null) : null,
        });
  return {
    status: filled.length > 0 ? 'updated' : 'nothing_found',
    filled,
    hubspot,
    stillMissing,
  };
}

interface HubSpotWriteBack {
  country: string | null;
  pais: string | null;
  industry: string | null;
  website: string | null;
  linkedin: string | null;
}

async function writeBackToHubSpot(
  deps: ProfileCompletionDeps,
  account: AccountRow,
  values: HubSpotWriteBack,
): Promise<CompleteAccountProfileResult['hubspot']> {
  if (!account.hubspot_company_id) return { status: 'not_linked', written: [] };
  if (!values.country && !values.industry && !values.website && !values.linkedin) {
    return { status: 'nothing_to_write', written: [] };
  }

  // Se relee justo antes de escribir: sólo se llena lo que allá sigue vacío.
  const current = await deps.readHubSpotProperties(account.hubspot_company_id, [
    'pais',
    'country',
    'industriaespecifica',
    'website',
    'linkedin_company_page',
  ]);
  if (!current.ok || !current.properties) return { status: 'failed', written: [] };
  const properties = {
    ...buildHubSpotFillProperties({
      current: {
        pais: current.properties.pais ?? null,
        country: current.properties.country ?? null,
        industriaespecifica: current.properties.industriaespecifica ?? null,
      },
      country: values.country,
      pais: values.pais,
      industry: values.industry,
    }),
    ...buildHubSpotWebPresenceFill({
      current: {
        website: current.properties.website ?? null,
        linkedin_company_page: current.properties.linkedin_company_page ?? null,
      },
      website: values.website,
      linkedin: values.linkedin,
    }),
  };
  if (Object.keys(properties).length === 0) return { status: 'nothing_to_write', written: [] };

  const result = await deps.updateHubSpotProperties(account.hubspot_company_id, properties);
  if (!result.ok) {
    console.error('[account-profile-completion] HubSpot write-back failed', {
      accountId: account.id,
      error: result.error ?? null,
      rejected: result.rejected,
    });
  }
  return { status: result.written.length > 0 ? 'written' : 'failed', written: result.written };
}

/**
 * Programa el completado para cuando la respuesta ya salió (`after()` de Next). Nunca lanza.
 */
export function scheduleAccountProfileCompletion(accountId: string, actorUserId: string | null): void {
  try {
    after(async () => {
      try {
        await completeAccountProfile(createSupabaseAdminClient(), {
          accountId,
          actorUserId,
          nowIso: new Date().toISOString(),
        });
      } catch (err) {
        console.error('[account-profile-completion] background run failed:', err instanceof Error ? err.message : err);
      }
    });
  } catch (err) {
    console.error('[account-profile-completion] could not schedule:', err instanceof Error ? err.message : err);
  }
}
