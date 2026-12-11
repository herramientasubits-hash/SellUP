// ENRICH-ACCURACY-1 — El número fiscal que publica el propio sitio, confirmado contra el
// registro oficial. Gratis: descarga la portada y hasta 3 páginas legales (términos,
// privacidad, aviso legal) con la misma descarga segura que el resto de SellUp, y lee
// `source_company_snapshots` por número exacto. Ningún proveedor pagado.

import type { SupabaseClient } from '@supabase/supabase-js';
import { fetchSafePageHtml } from '@/server/agents/prospecting-toolkit/website-verifier';
import { isSameSite } from './account-web-presence';
import {
  extractTaxIdCandidates,
  legalNameConfirmsBrand,
  legalPageUrlsFromHtml,
  registrySourceKeysFor,
} from './account-registry-lookup';

const PAGE_TIMEOUT_MS = 8_000;
const PAGE_MAX_HTML_BYTES = 512_000;

export interface RegistryMatch {
  sourceKey: string;
  taxId: string;
  legalName: string;
}

export interface WebsiteTaxIdDeps {
  fetchPage: (url: string) => Promise<{ html: string | null; finalUrl: string | null }>;
  lookupRegistry: (countryCode: string, taxId: string) => Promise<RegistryMatch | null>;
}

export type WebsiteTaxIdResult =
  | { status: 'confirmed'; match: RegistryMatch; foundAt: string }
  | { status: 'site_unavailable' | 'none_on_site' | 'not_in_registry' | 'not_this_company'; rejected: string[] };

function pageText(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    // Entidades numéricas (espacio duro, guion): el RUT puede venir escrito así.
    .replace(/&#(\d{1,5});/g, (_, code: string) => String.fromCharCode(Number(code)))
    .replace(/\s+/g, ' ');
}

/** Tipo del número por país, como lo guarda `accounts.tax_identifier_type`. */
export const TAX_ID_TYPE_BY_COUNTRY: Readonly<Record<string, string>> = {
  CL: 'RUT', MX: 'RFC', PE: 'RUC', EC: 'RUC', CO: 'NIT', DO: 'RNC', GT: 'NIT', AR: 'CUIT', CR: 'cedula_juridica',
};

export async function findTaxIdOnOfficialSite(
  company: { name: string; domain: string | null; website: string | null; countryCode: string },
  deps: WebsiteTaxIdDeps,
): Promise<WebsiteTaxIdResult> {
  const site = company.website ?? company.domain;
  if (!site || registrySourceKeysFor(company.countryCode).length === 0) {
    return { status: 'site_unavailable', rejected: [] };
  }
  const home = await deps.fetchPage(site);
  if (!home.html || !isSameSite(site, home.finalUrl)) return { status: 'site_unavailable', rejected: [] };

  const pages: { url: string; html: string }[] = [{ url: home.finalUrl ?? site, html: home.html }];
  for (const url of legalPageUrlsFromHtml(home.html, home.finalUrl ?? site)) {
    const page = await deps.fetchPage(url);
    if (page.html && isSameSite(site, page.finalUrl)) pages.push({ url, html: page.html });
  }

  const rejected: string[] = [];
  let sawCandidate = false;
  let sawRegistryHit = false;
  for (const page of pages) {
    for (const taxId of extractTaxIdCandidates(pageText(page.html), company.countryCode)) {
      if (rejected.includes(taxId)) continue;
      sawCandidate = true;
      const match = await deps.lookupRegistry(company.countryCode, taxId);
      if (match) sawRegistryHit = true;
      if (match && legalNameConfirmsBrand(match.legalName, company)) {
        return { status: 'confirmed', match, foundAt: page.url };
      }
      rejected.push(taxId);
    }
  }
  if (!sawCandidate) return { status: 'none_on_site', rejected };
  return { status: sawRegistryHit ? 'not_this_company' : 'not_in_registry', rejected };
}

export function defaultWebsiteTaxIdDeps(admin: SupabaseClient): WebsiteTaxIdDeps {
  return {
    fetchPage: async (url) => {
      try {
        const page = await fetchSafePageHtml(url, PAGE_TIMEOUT_MS, PAGE_MAX_HTML_BYTES);
        return { html: page.html, finalUrl: page.finalUrl };
      } catch {
        return { html: null, finalUrl: null };
      }
    },
    lookupRegistry: async (countryCode, taxId) => {
      const keys = registrySourceKeysFor(countryCode);
      if (keys.length === 0) return null;
      const { data, error } = await admin
        .from('source_company_snapshots')
        .select('source_key, normalized_tax_id, legal_name')
        .in('source_key', keys as string[])
        .eq('normalized_tax_id', taxId)
        .limit(1)
        .maybeSingle();
      if (error) {
        console.error('[account-website-tax-id] registry lookup failed', { countryCode, error: error.message });
        return null;
      }
      if (!data?.legal_name) return null;
      return { sourceKey: data.source_key as string, taxId: data.normalized_tax_id as string, legalName: data.legal_name as string };
    },
  };
}
