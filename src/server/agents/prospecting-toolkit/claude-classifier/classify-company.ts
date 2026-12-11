/**
 * Agente 1 · Clasificador Claude — clasificar UNA empresa.
 *
 * 1. Descargamos NOSOTROS la página oficial (anti-SSRF, 50 KB). Si no responde → no se gasta.
 * 2. Claude lee el texto y, si falta el tamaño, busca en la web (≤2 búsquedas).
 * 3. Verificamos cada dato contra la página o contra las URLs de su búsqueda.
 *
 * Todas las dependencias con efectos (red, reloj) son inyectables.
 */

import type { SafePageFetchResult } from '../website-verifier';
import {
  AnthropicApiError,
  EMPTY_USAGE,
  runAnthropicConversation,
  type AnthropicConversationResult,
  type AnthropicRequestBody,
  type AnthropicUsageTotals,
} from './anthropic-messages-client';
import { estimateClassifierCost } from './cost';
import {
  canonicalUrl,
  extractCitedTextsByUrl,
  extractWebFetchTexts,
  extractSearchResultUrls,
  extractSubmission,
  verifySubmission,
} from './evidence-verifier';
import { normalizeDomain } from '../normalization';
import { extractLinkedInCompanyUrlsFromHtml, extractSocialHandlesFromHtml } from '../linkedin-website-social-extractor';
import { linkedInCompanyUrlsFromEvidence, verifyLinkedInCompany } from './linkedin-verifier';
import { extractVisibleText } from './page-text';
import {
  buildSubmitToolDefinition,
  buildWebFetchTool,
  SUBMIT_TOOL_NAME,
  buildClassifierSystemPrompt,
  buildClassifierUserMessage,
  buildWebSearchTool,
} from './prompt';
import type {
  ClassificationOutcome,
  ClassifierPageSource,
  ClassifierCatalogIndustry,
  ClassifierCompanyInput,
  ClassifierUsage,
  CompanyClassificationResult,
} from './types';

/** Menos texto que esto = página vacía o bloqueada: no vale la pena gastar. */
export const MIN_PAGE_TEXT_CHARS = 200;
export const CLASSIFIER_MAX_OUTPUT_TOKENS = 1_500;
/** Por petición; con el tope de tiempo de la corrida, cabe en 300 s de Vercel. */
export const ANTHROPIC_REQUEST_TIMEOUT_MS = 60_000;

export type ClassifyCompanyDeps = {
  fetchPage: (websiteOrDomain: string) => Promise<SafePageFetchResult>;
  runConversation: (body: AnthropicRequestBody) => Promise<AnthropicConversationResult>;
  now: () => number;
  /**
   * AUDIT-A1-WS7 — instante (ms epoch) en que esta empresa tiene que haber
   * terminado: derivado del tope de la corrida. Pasado, no se empieza ningún paso
   * más (turno forzado, descargas de fuentes) y la conversación se corta.
   */
  deadlineAtMs?: number;
};

/** ¿Queda tiempo para empezar otro paso de esta empresa? */
function hasTimeLeft(deps: Pick<ClassifyCompanyDeps, 'now' | 'deadlineAtMs'>, reserveMs = 0): boolean {
  return deps.deadlineAtMs === undefined || deps.deadlineAtMs - deps.now() > reserveMs;
}

/** Margen mínimo para que valga la pena un paso extra (turno forzado o una descarga). */
const STEP_MIN_TIME_MS = 5_000;

export type ClassifyCompanyParams = {
  company: ClassifierCompanyInput;
  catalog: readonly ClassifierCatalogIndustry[];
  /** Modelo activo en Configuración → IA. */
  model: string;
};

/**
 * `pageText === null` = no pudimos descargar la página: se habilita la lectura
 * web de Anthropic (`web_fetch`) como respaldo, sobre la URL oficial del mensaje.
 */
export function buildClassifierRequestBody(
  params: ClassifyCompanyParams,
  pageUrl: string,
  pageText: string | null,
): AnthropicRequestBody {
  const tools =
    pageText === null
      ? [buildWebFetchTool(), buildWebSearchTool(), buildSubmitToolDefinition(params.catalog)]
      : [buildWebSearchTool(), buildSubmitToolDefinition(params.catalog)];
  return {
    model: params.model,
    max_tokens: CLASSIFIER_MAX_OUTPUT_TOKENS,
    system: [
      {
        type: 'text',
        text: buildClassifierSystemPrompt(params.catalog),
        cache_control: { type: 'ephemeral' },
      },
    ],
    tools,
    messages: [{ role: 'user', content: buildClassifierUserMessage(params.company, pageUrl, pageText) }],
  };
}

export function toUsage(totals: AnthropicUsageTotals, model: string): ClassifierUsage {
  const cost = estimateClassifierCost(totals, model);
  return {
    model,
    inputTokens: totals.inputTokens,
    outputTokens: totals.outputTokens,
    cacheReadInputTokens: totals.cacheReadInputTokens,
    cacheCreationInputTokens: totals.cacheCreationInputTokens,
    webSearchRequests: totals.webSearchRequests,
    webFetchRequests: totals.webFetchRequests,
    estimatedCostUsd: cost.usd,
    pricingSource: cost.pricingSource,
  };
}

export async function classifyCompany(
  params: ClassifyCompanyParams,
  deps: ClassifyCompanyDeps,
): Promise<CompanyClassificationResult> {
  const startedAt = deps.now();
  const base = {
    candidateId: params.company.candidateId,
    sector: null,
    employeeRange: null,
    rejected: [],
    isOperatingCompany: null,
    pageFinalUrl: null,
    usage: null,
    errorCode: null,
  } satisfies Omit<CompanyClassificationResult, 'outcome' | 'durationMs'>;
  const finish = (partial: Partial<CompanyClassificationResult> & { outcome: ClassificationOutcome }) => ({
    ...base,
    ...partial,
    durationMs: deps.now() - startedAt,
  });

  const website = params.company.websiteOrDomain?.trim();
  if (!website) return finish({ outcome: 'no_website' });

  const page = await deps.fetchPage(website);
  const ownText = page.html ? extractVisibleText(page.html) : '';
  const pageFinalUrl = page.finalUrl ?? page.requestedUrl;
  // Un sitio que redirige a OTRO dominio (directorio, red social, dominio vendido)
  // no es la página oficial: no se gasta en clasificarlo.
  if (page.html && isOffsiteRedirect(website, pageFinalUrl)) {
    return finish({ outcome: 'website_redirected_offsite', pageFinalUrl, errorCode: 'redirected_offsite' });
  }
  const ownPageUsable = !!page.html && ownText.length >= MIN_PAGE_TEXT_CHARS && (page.httpStatus ?? 0) < 400;
  const ownFetchError = ownPageUsable
    ? null
    : page.error ?? (page.httpStatus ? `http_${page.httpStatus}` : 'empty_page');
  // Sin página propia, Claude la lee con web_fetch: la URL tiene que ir en el mensaje.
  const officialUrl = ownPageUsable ? pageFinalUrl : toFetchableUrl(pageFinalUrl ?? website);

  const body = buildClassifierRequestBody(params, officialUrl, ownPageUsable ? ownText : null);
  let conversation: AnthropicConversationResult;
  try {
    if (!hasTimeLeft(deps, STEP_MIN_TIME_MS)) {
      throw new AnthropicApiError(null, 'deadline_exceeded', 'company deadline reached before the model call', EMPTY_USAGE);
    }
    conversation = await deps.runConversation(body);
    if (
      !extractSubmission(conversation.content) &&
      conversation.stopReason === 'end_turn' &&
      hasTimeLeft(deps, STEP_MIN_TIME_MS)
    ) {
      conversation = await forceSubmission(body, conversation, deps);
    }
  } catch (err) {
    const apiError = err instanceof AnthropicApiError ? err : null;
    return finish({
      outcome: 'model_error',
      pageFinalUrl,
      errorCode: apiError?.code ?? 'unexpected_error',
      errorMessage: (apiError?.message ?? (err instanceof Error ? err.message : String(err))).slice(0, 300),
      usage: apiError ? toUsage(apiError.partialUsage, params.model) : null,
    });
  }

  const usage = toUsage(conversation.usage, params.model);
  const remoteTexts = extractWebFetchTexts(conversation.content);
  const remoteOfficialText = officialTextFrom(remoteTexts, officialUrl);
  const pageText = ownPageUsable ? ownText : remoteOfficialText;
  const pageSource: ClassifierPageSource = ownPageUsable ? 'own_fetch' : pageText ? 'anthropic_web_fetch' : 'none';

  const submission = extractSubmission(conversation.content);
  if (!submission) {
    return finish({ outcome: 'model_error', pageFinalUrl, usage, pageSource, errorCode: 'no_submission' });
  }

  const baseCtx = {
    pageUrls: [officialUrl, pageFinalUrl, page.requestedUrl].filter((u): u is string => !!u),
    pageText,
    // Lo leído con web_fetch cuenta como fuente listada y su texto permite comprobar la cita.
    searchResultUrls: [...extractSearchResultUrls(conversation.content), ...remoteTexts.keys()].map(toFetchableUrl),
    citedTextsByUrl: extractCitedTextsByUrl(conversation.content),
    fetchedSourceTexts: remoteTexts,
  };
  const currentIndustry = {
    id: params.company.currentIndustryId,
    name: params.company.currentIndustryName,
  };
  const firstPass = verifySubmission(submission, params.catalog, baseCtx, currentIndustry);
  // Una cita de búsqueda que no pudimos comprobar: intentamos leer NOSOTROS esa fuente.
  const ownSourceTexts = await fetchUnverifiedSources(firstPass, deps);
  const verified =
    ownSourceTexts.size > 0
      ? verifySubmission(
          submission,
          params.catalog,
          { ...baseCtx, fetchedSourceTexts: new Map([...remoteTexts, ...ownSourceTexts]) },
          currentIndustry,
        )
      : firstPass;

  // LinkedIn: sólo con fuente (enlace en el sitio oficial o resultado de búsqueda con slug coincidente).
  const linkedinInput = {
    officialSiteLinks: page.html ? extractLinkedInCompanyUrlsFromHtml(page.html) : [],
    officialSiteSocialHandles: page.html ? extractSocialHandlesFromHtml(page.html) : [],
    searchResultUrls: extractSearchResultUrls(conversation.content),
    companyName: params.company.name,
    companyDomain: normalizeDomain(website),
    countryCode: params.company.countryCode,
  };
  let linkedinCheck = verifyLinkedInCompany({ ...linkedinInput, claimedUrl: submission.linkedin_company_url });
  // AGENT1-CLAUDE-LINKEDIN-FROM-EVIDENCE-1 — sin propuesta de Claude, la página de
  // LinkedIn que usó como FUENTE del tamaño o del sector es candidata. Cada una pasa
  // por las mismas comprobaciones; gana la primera que coincide con la empresa (no
  // la primera de la lista). Prod 02-10: Volcan quedaba sin LinkedIn por esto.
  // AGENT1-TAVILY-FIRST-5 — también cuando Claude propuso una URL que no pasó
  // (Prod 02-10, Engie: la propuesta falló y la página de la evidencia no se miró).
  if (!linkedinCheck.linkedin) {
    for (const candidate of linkedInCompanyUrlsFromEvidence([
      verified.employeeRange?.sourceUrl,
      verified.sector?.sourceUrl,
    ])) {
      const check = verifyLinkedInCompany({ ...linkedinInput, claimedUrl: candidate });
      if (check.linkedin) {
        linkedinCheck = check;
        break;
      }
    }
  }
  const verifiedWithLinkedIn = {
    ...verified,
    linkedin: linkedinCheck.linkedin,
    rejected: linkedinCheck.rejected ? [...verified.rejected, linkedinCheck.rejected] : verified.rejected,
  };

  const found = Number(verified.sector !== null) + Number(verified.employeeRange !== null);
  // La respuesta directa «¿pertenece a la industria buscada?» verificada ES evidencia:
  // Prod 30-09, ATV y La República dijeron «no» con cita comprobada (confianza 1,0 y 0,99)
  // pero sin macro ni tamaño quedaban «nothing_verifiable» y el rescate no las miraba.
  const hasFit = verified.requestedIndustryFit !== null;
  // Sin página por ninguna vía y nada verificable: es el sitio, no la empresa → reintentable.
  if (found === 0 && !hasFit && pageSource === 'none') {
    return finish({ outcome: 'website_unreachable', pageFinalUrl, usage, pageSource, errorCode: ownFetchError, ...verifiedWithLinkedIn });
  }
  const outcome: ClassificationOutcome =
    found === 2 ? 'classified' : found === 1 || hasFit ? 'partially_classified' : 'nothing_verifiable';

  return finish({ outcome, pageFinalUrl, usage, pageSource, ...verifiedWithLinkedIn });
}

/** `http://x` → `https://x`: la lectura web y la comparación de URLs usan la forma canónica. */
function toFetchableUrl(urlOrDomain: string): string {
  const trimmed = urlOrDomain.trim();
  if (/^https:\/\//i.test(trimmed)) return trimmed;
  if (/^http:\/\//i.test(trimmed)) return `https://${trimmed.slice(7)}`;
  return `https://${trimmed}`;
}

function officialTextFrom(texts: ReadonlyMap<string, string>, officialUrl: string): string {
  const officialDomain = normalizeDomain(officialUrl);
  if (!officialDomain) return '';
  return [...texts.entries()]
    .filter(([url]) => normalizeDomain(`https://${url}`) === officialDomain)
    .map(([, text]) => text)
    .join('\n');
}

export function isOffsiteRedirect(requested: string, finalUrl: string | null): boolean {
  if (!finalUrl) return false;
  const from = normalizeDomain(requested);
  const to = normalizeDomain(finalUrl);
  return !!from && !!to && from !== to && !to.endsWith(`.${from}`) && !from.endsWith(`.${to}`);
}

/** Claude terminó sin entregar: un turno más, obligándolo a usar el tool (reusa la caché). */
export async function forceSubmission(
  body: AnthropicRequestBody,
  first: AnthropicConversationResult,
  deps: Pick<ClassifyCompanyDeps, 'runConversation'>,
  toolName: string = SUBMIT_TOOL_NAME,
  instruction: string = `Entrega ahora tu resultado con ${SUBMIT_TOOL_NAME}. Sin fuente, deja el dato en null.`,
): Promise<AnthropicConversationResult> {
  let second: AnthropicConversationResult;
  try {
    second = await deps.runConversation({
      ...body,
      tool_choice: { type: 'tool', name: toolName },
      messages: [
        ...body.messages,
        { role: 'assistant', content: first.content },
        { role: 'user', content: instruction },
      ],
    });
  } catch (err) {
    // El primer turno ya se cobró (tokens y búsquedas web): si el turno forzado
    // falla, el error lleva la suma para que la fila del gasto no quede en ~US$0.
    if (err instanceof AnthropicApiError) {
      throw new AnthropicApiError(err.status, err.code, err.message, sumUsage(first.usage, err.partialUsage));
    }
    throw new AnthropicApiError(
      null,
      'unexpected_error',
      err instanceof Error ? err.message : String(err),
      first.usage,
    );
  }
  return {
    content: [...first.content, ...second.content],
    stopReason: second.stopReason,
    usage: sumUsage(first.usage, second.usage),
    requests: first.requests + second.requests,
  };
}

export function sumUsage(a: AnthropicUsageTotals, b: AnthropicUsageTotals): AnthropicUsageTotals {
  return {
    inputTokens: a.inputTokens + b.inputTokens,
    outputTokens: a.outputTokens + b.outputTokens,
    cacheReadInputTokens: a.cacheReadInputTokens + b.cacheReadInputTokens,
    cacheCreationInputTokens: a.cacheCreationInputTokens + b.cacheCreationInputTokens,
    webSearchRequests: a.webSearchRequests + b.webSearchRequests,
    webFetchRequests: a.webFetchRequests + b.webFetchRequests,
  };
}

async function fetchUnverifiedSources(
  verified: ReturnType<typeof verifySubmission>,
  deps: ClassifyCompanyDeps,
): Promise<Map<string, string>> {
  const urls = [verified.sector, verified.employeeRange]
    .filter((f) => f?.verification === 'source_listed')
    .map((f) => f!.sourceUrl);
  const texts = new Map<string, string>();
  for (const url of [...new Set(urls)]) {
    // AUDIT-A1-WS7 — sin tiempo, la fuente queda como `source_listed`.
    if (!hasTimeLeft(deps, STEP_MIN_TIME_MS)) break;
    const key = canonicalUrl(url);
    if (!key) continue;
    try {
      const fetched = await deps.fetchPage(url);
      if (fetched.html && (fetched.httpStatus ?? 0) < 400) texts.set(key, extractVisibleText(fetched.html));
    } catch {
      // Fuente no descargable (p. ej. LinkedIn): queda como `source_listed`.
    }
  }
  return texts;
}

/** Dependencias reales (sólo servidor). */
export function buildLiveClassifyCompanyDeps(
  apiKey: string,
  fetchPage: ClassifyCompanyDeps['fetchPage'],
  options: { deadlineAtMs?: number } = {},
): ClassifyCompanyDeps {
  return {
    fetchPage,
    runConversation: (body) =>
      runAnthropicConversation({
        apiKey,
        body,
        timeoutMs: ANTHROPIC_REQUEST_TIMEOUT_MS,
        ...(options.deadlineAtMs !== undefined ? { deadlineAtMs: options.deadlineAtMs } : {}),
      }),
    now: () => Date.now(),
    ...(options.deadlineAtMs !== undefined ? { deadlineAtMs: options.deadlineAtMs } : {}),
  };
}
