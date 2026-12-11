/**
 * LinkedIn Website Social Extractor — Hito v1.16K-R-G
 *
 * Extrae la URL de LinkedIn Company desde el sitio web oficial de un candidato.
 * Costo monetario: $0 — no usa ningún proveedor de búsqueda externo.
 * Corre para todos los candidatos con website antes de Tavily.
 *
 * Funciones puras:
 *   - extractLinkedInCompanyUrlsFromHtml: parser determinístico
 *
 * Función con I/O controlado:
 *   - extractLinkedInFromOfficialWebsite: fetch del home con timeout/size limit
 *
 * Sin scraping de páginas internas. Sin login. Sin cookies. Sin Tavily.
 * No crea provider_usage_logs. No suma costos.
 */

import { normalizeLinkedInCompanyUrl, evaluateLinkedInCompanyMatch } from './linkedin-company-enrichment';
import { buildLinkedInEnrichmentMetadata } from './linkedin-company-enrichment';
import type { LinkedInEnrichmentMetadata } from './types';

// ─── Regex extendido para subdominios regionales ───────────────────────────

// Captura linkedin.com/company/<slug> con cualquier subdominio regional (co., es., etc.)
const LINKEDIN_COMPANY_HTML_REGEX =
  /https?:\/\/(?:[a-z]{2,6}\.)?linkedin\.com\/company\/[A-Za-z0-9_%-]+(?:\/[A-Za-z0-9_%-]*)?/gi;

// Límites de fetch
const FETCH_TIMEOUT_MS = 5_000;
const MAX_HTML_BYTES = 512_000; // 512 KB — suficiente para footer/head sin cargar la página entera

// ─── Tipos públicos ────────────────────────────────────────────────────────

export type WebsiteLinkedInExtractionStatus = 'found' | 'not_found' | 'skipped' | 'error';

export type WebsiteLinkedInExtractionResult = {
  status: WebsiteLinkedInExtractionStatus;
  /** URL normalizada de linkedin.com/company/<slug>, o null si no found. */
  linkedInUrl: string | null;
  /** Slug extraído, o null si no found. */
  slug: string | null;
  /** Razón del skip o error, si aplica. */
  reason: string | null;
};

export type WebsiteLinkedInExtractorInput = {
  website: string;
  candidateName: string;
  candidateDomain: string | null;
  countryCode: string | null;
};

export type WebsiteExtractionBatchSummary = {
  enabled: true;
  attempted_count: number;
  found_count: number;
  not_found_count: number;
  skipped_count: number;
  error_count: number;
  // v1.16K-R-H: ambiguous URLs preserved as reviewable suggestions
  suggested_count: number;
  pages_attempted_count: number;
};

// ─── Pure helper: HTML parser ─────────────────────────────────────────────

/**
 * Extrae y deduplica URLs de LinkedIn Company desde HTML crudo.
 *
 * - Acepta linkedin.com/company/<slug> con cualquier subdominio regional.
 * - Normaliza a https://www.linkedin.com/company/<slug>.
 * - Rechaza /in/, /posts/, /jobs/, /school/, /showcase/, /search, /feed/, etc.
 *   (delegado a normalizeLinkedInCompanyUrl).
 * - Deduplica por URL normalizada.
 */
/**
 * ENRICH-ACCURACY-1 — usuarios de Facebook, Instagram y X que enlaza el sitio
 * oficial («facebook.com/OasisHotels» → «oasishotels»). Sirven de prueba de marca
 * para un LinkedIn con el mismo usuario. Sin repetir, en minúsculas.
 */
const SOCIAL_HANDLE_RE =
  /(?:facebook\.com|instagram\.com|twitter\.com|x\.com)\/(?:#!\/)?(?:pg\/)?@?([A-Za-z0-9_.-]{3,60})/gi;
const NON_HANDLE_PATHS = new Set([
  'share', 'sharer', 'sharer.php', 'intent', 'home', 'pages', 'profile.php', 'groups', 'watch', 'login',
  'explore', 'p', 'reel', 'reels', 'stories', 'hashtag', 'tr', 'plugins', 'dialog', 'events', 'i', 'search',
]);

export function extractSocialHandlesFromHtml(html: string): string[] {
  const handles = new Set<string>();
  for (const match of html.matchAll(SOCIAL_HANDLE_RE)) {
    const handle = match[1].toLowerCase().replace(/[.]+$/, '');
    if (!NON_HANDLE_PATHS.has(handle)) handles.add(handle);
  }
  return [...handles];
}

export function extractLinkedInCompanyUrlsFromHtml(html: string): string[] {
  if (!html || typeof html !== 'string') return [];

  const raw = html.match(LINKEDIN_COMPANY_HTML_REGEX) ?? [];
  const seen = new Set<string>();
  const results: string[] = [];

  for (const candidate of raw) {
    // Strip trailing slash and query params before normalizing
    const clean = candidate.replace(/[/?#].*$/, (m) => {
      // Keep /company/<slug> but drop query params and trailing slashes
      const parts = candidate.split('/');
      // Reconstruct just the company path
      const companyIdx = parts.findIndex((p) => p === 'company');
      if (companyIdx === -1) return m;
      const slug = parts[companyIdx + 1];
      if (!slug) return m;
      return '';
    });

    const result = normalizeLinkedInCompanyUrl(candidate);
    if (!result.rejected && result.normalized && !seen.has(result.normalized)) {
      seen.add(result.normalized);
      results.push(result.normalized);
    }
  }

  return results;
}

// ─── Controlled fetcher ───────────────────────────────────────────────────

/**
 * Normaliza un website input a una URL con protocolo.
 * Retorna null si no se puede normalizar.
 */
function normalizeWebsiteUrl(website: string): string | null {
  const trimmed = website.trim();
  if (!trimmed) return null;
  try {
    const withProto = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
    const parsed = new URL(withProto);
    // Solo aceptar hostname válido (descarta localhost, IPs internas, etc.)
    if (!parsed.hostname.includes('.')) return null;
    return parsed.href;
  } catch {
    return null;
  }
}

/**
 * Selecciona la mejor URL de LinkedIn entre múltiples candidatas para el
 * candidato dado. Reutiliza evaluateLinkedInCompanyMatch para la validación.
 *
 * Retorna la URL con mayor confidence si supera umbral mínimo (40).
 */
function selectBestLinkedInFromCandidates(
  urls: string[],
  input: WebsiteLinkedInExtractorInput,
): { url: string; confidence: number } | null {
  let best: { url: string; confidence: number } | null = null;

  for (const url of urls) {
    const normalized = normalizeLinkedInCompanyUrl(url);
    if (normalized.rejected || !normalized.normalized || !normalized.slug) continue;

    const matchResult = evaluateLinkedInCompanyMatch(
      {
        candidateName: input.candidateName,
        candidateDomain: input.candidateDomain,
        countryCode: input.countryCode,
      },
      {
        url,
        normalized: normalized.normalized,
        slug: normalized.slug,
        foundIn: 'website',
      },
    );

    if (matchResult.status === 'found' && matchResult.confidence >= 40) {
      if (!best || matchResult.confidence > best.confidence) {
        best = { url: normalized.normalized, confidence: matchResult.confidence };
      }
    }
  }

  return best;
}

// ─── Internal page fetcher ─────────────────────────────────────────────────

/** Fetches one URL and returns extracted LinkedIn company URLs, or null on error/skip. */
async function fetchPageLinkedInUrls(pageUrl: string): Promise<string[] | null> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);

  try {
    const response = await fetch(pageUrl, {
      method: 'GET',
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; SellUpBot/1.0)',
        Accept: 'text/html,application/xhtml+xml',
      },
      signal: controller.signal,
      redirect: 'follow',
    });

    clearTimeout(timeoutId);

    if (!response.ok) return null;

    const contentType = response.headers.get('content-type') ?? '';
    if (
      !contentType.includes('text/html') &&
      !contentType.includes('text/plain') &&
      !contentType.includes('application/xhtml')
    ) {
      return null;
    }

    const reader = response.body?.getReader();
    if (!reader) return null;

    const chunks: Uint8Array[] = [];
    let totalBytes = 0;

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        chunks.push(value);
        totalBytes += value.byteLength;
        if (totalBytes >= MAX_HTML_BYTES) break;
      }
    }

    reader.cancel().catch(() => {});

    const decoder = new TextDecoder('utf-8', { fatal: false });
    const html = decoder.decode(
      chunks.reduce((acc, chunk) => {
        const merged = new Uint8Array(acc.length + chunk.length);
        merged.set(acc);
        merged.set(chunk, acc.length);
        return merged;
      }, new Uint8Array(0)),
    );

    return extractLinkedInCompanyUrlsFromHtml(html);
  } catch {
    clearTimeout(timeoutId);
    return null;
  }
}

/**
 * Intenta extraer una URL de LinkedIn Company desde el sitio oficial.
 * v1.16K-R-H: multi-page extraction — intenta en orden:
 *   A. origin/root del website
 *   B. URL exacta original (si es diferente al root)
 *   C. origin/contacto
 *   D. origin/contact
 *
 * Para en cuanto encuentra una URL válida.
 * Máximo 4 páginas por candidato. Timeout por página: FETCH_TIMEOUT_MS.
 * No llama Tavily. No crea logs de uso. No falla el pipeline.
 */
export async function extractLinkedInFromOfficialWebsite(
  input: WebsiteLinkedInExtractorInput,
): Promise<WebsiteLinkedInExtractionResult & { pages_attempted: number }> {
  const normalizedUrl = normalizeWebsiteUrl(input.website);

  if (!normalizedUrl) {
    return { status: 'skipped', linkedInUrl: null, slug: null, reason: 'invalid_website_url', pages_attempted: 0 };
  }

  if (!normalizedUrl.startsWith('http')) {
    return { status: 'skipped', linkedInUrl: null, slug: null, reason: 'non_http_url', pages_attempted: 0 };
  }

  // Build ordered page list (deduplicated)
  let origin: string;
  try {
    origin = new URL(normalizedUrl).origin;
  } catch {
    return { status: 'skipped', linkedInUrl: null, slug: null, reason: 'invalid_website_url', pages_attempted: 0 };
  }

  const rootUrl = `${origin}/`;
  const pageCandidates: string[] = [rootUrl];

  // Add original URL only if it differs from root
  const originalNormalized = normalizedUrl.endsWith('/') ? normalizedUrl : `${normalizedUrl}/`;
  if (originalNormalized !== rootUrl && normalizedUrl !== rootUrl) {
    pageCandidates.push(normalizedUrl);
  }

  pageCandidates.push(`${origin}/contacto`);
  pageCandidates.push(`${origin}/contact`);

  let pagesAttempted = 0;

  for (const pageUrl of pageCandidates) {
    pagesAttempted++;

    const foundUrls = await fetchPageLinkedInUrls(pageUrl);

    if (!foundUrls || foundUrls.length === 0) continue;

    const best = selectBestLinkedInFromCandidates(foundUrls, input);
    if (!best) continue;

    const normalized = normalizeLinkedInCompanyUrl(best.url);
    return {
      status: 'found',
      linkedInUrl: normalized.normalized ?? best.url,
      slug: normalized.slug,
      reason: null,
      pages_attempted: pagesAttempted,
    };
  }

  return {
    status: 'not_found',
    linkedInUrl: null,
    slug: null,
    reason: pagesAttempted > 0 ? 'not_found_in_pages' : null,
    pages_attempted: pagesAttempted,
  };
}

// ─── Batch runner ─────────────────────────────────────────────────────────

export type WebsiteLinkedInBatchCandidate = {
  name: string;
  website: string | null;
  domain: string | null;
  countryCode: string | null;
  currentEnrichment: LinkedInEnrichmentMetadata;
};

export type WebsiteLinkedInBatchResult = {
  /** Updated enrichment (may be same as input if not found/skipped/error). */
  enrichment: LinkedInEnrichmentMetadata;
  extractionStatus: WebsiteLinkedInExtractionStatus;
};

/**
 * AGENT1-APOLLO-CONTINUATION-PERSIST-COMPLETED-RUN-1 — cuántos sitios se visitan
 * a la vez y cuánto puede durar esta pasada en total.
 *
 * Antes era secuencial y sin tope: hasta 4 páginas × 5 s por candidata, una tras
 * otra. Medido en Producción el 2026-09-30 (México × Tecnología, lote
 * `6d39ed4b`, ~210 candidatas a escribir): el writer no terminó dentro de los
 * 300 s de la función y la corrida pagada quedó sin una sola candidata escrita.
 *
 * Es una pasada GRATUITA y opcional (sólo busca el LinkedIn en el sitio): lo
 * que no quepa en el presupuesto se marca `skipped` y sigue su camino normal.
 */
export const WEBSITE_EXTRACTION_CONCURRENCY = 8;
export const WEBSITE_EXTRACTION_TIME_BUDGET_MS = 60_000;

export type WebsiteLinkedInBatchOptions = {
  concurrency?: number;
  timeBudgetMs?: number;
  /** Reloj inyectable (pruebas). */
  now?: () => number;
  /** Extractor inyectable (pruebas). */
  extract?: typeof extractLinkedInFromOfficialWebsite;
};

/**
 * Corre extracción de LinkedIn desde website para todos los candidatos elegibles.
 *
 * Candidato elegible: tiene website y su enrichment actual es not_found.
 * Corre para los candidatos elegibles EN PARALELO y con presupuesto de tiempo
 * (ver `WEBSITE_EXTRACTION_TIME_BUDGET_MS`): lo que no quepa queda `skipped`.
 * No crea provider_usage_logs. No suma costo monetario.
 */
export async function runWebsiteLinkedInExtraction(
  candidates: WebsiteLinkedInBatchCandidate[],
  checkedAt: string,
  options: WebsiteLinkedInBatchOptions = {},
): Promise<{
  results: WebsiteLinkedInBatchResult[];
  batchSummary: WebsiteExtractionBatchSummary;
}> {
  const concurrency = Math.max(1, Math.trunc(options.concurrency ?? WEBSITE_EXTRACTION_CONCURRENCY));
  const timeBudgetMs = Math.max(0, options.timeBudgetMs ?? WEBSITE_EXTRACTION_TIME_BUDGET_MS);
  const now = options.now ?? (() => Date.now());
  const extract = options.extract ?? extractLinkedInFromOfficialWebsite;
  const deadline = now() + timeBudgetMs;

  const summary: WebsiteExtractionBatchSummary = {
    enabled: true,
    attempted_count: 0,
    found_count: 0,
    not_found_count: 0,
    skipped_count: 0,
    error_count: 0,
    suggested_count: 0,
    pages_attempted_count: 0,
  };

  // Resultados por POSICIÓN: el llamador los empareja por índice.
  const results: WebsiteLinkedInBatchResult[] = new Array(candidates.length);
  const skip = (i: number) => {
    results[i] = { enrichment: candidates[i]!.currentEnrichment, extractionStatus: 'skipped' };
    summary.skipped_count++;
  };

  const eligible: number[] = [];
  candidates.forEach((candidate, i) => {
    // Only run for candidates without LinkedIn yet and with a website
    if (candidate.currentEnrichment.status !== 'not_found' || !candidate.website) skip(i);
    else eligible.push(i);
  });

  const runOne = async (i: number): Promise<void> => {
    const candidate = candidates[i]!;
    summary.attempted_count++;

    const extraction = await extract({
      website: candidate.website!,
      candidateName: candidate.name,
      candidateDomain: candidate.domain,
      countryCode: candidate.countryCode,
    });

    summary.pages_attempted_count += extraction.pages_attempted;

    if (extraction.status === 'found' && extraction.linkedInUrl) {
      const enrichment = buildLinkedInEnrichmentMetadata({
        candidateName: candidate.name,
        candidateDomain: candidate.domain,
        countryCode: candidate.countryCode,
        sourceUrl: extraction.linkedInUrl,
        source: 'website_social_link',
        checkedAt,
      });

      if (enrichment.status === 'found') {
        summary.found_count++;
        results[i] = { enrichment, extractionStatus: 'found' };
      } else {
        summary.not_found_count++;
        results[i] = { enrichment: candidate.currentEnrichment, extractionStatus: 'not_found' };
      }
    } else if (extraction.status === 'not_found') {
      summary.not_found_count++;
      results[i] = { enrichment: candidate.currentEnrichment, extractionStatus: 'not_found' };
    } else if (extraction.status === 'skipped') {
      summary.skipped_count++;
      results[i] = { enrichment: candidate.currentEnrichment, extractionStatus: 'skipped' };
    } else {
      summary.error_count++;
      results[i] = { enrichment: candidate.currentEnrichment, extractionStatus: 'error' };
    }
  };

  // Cola compartida: cada trabajador toma la siguiente candidata. Pasado el
  // presupuesto no se EMPIEZA ninguna más; las que ya corren terminan.
  let cursor = 0;
  const worker = async (): Promise<void> => {
    while (cursor < eligible.length) {
      const i = eligible[cursor++]!;
      if (now() >= deadline) {
        skip(i);
        continue;
      }
      try {
        await runOne(i);
      } catch {
        summary.error_count++;
        results[i] = { enrichment: candidates[i]!.currentEnrichment, extractionStatus: 'error' };
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, eligible.length) }, () => worker()));

  return { results, batchSummary: summary };
}
