// HUBSPOT-ACCOUNT-SYNC-1 — Cableado del completado con fuentes oficiales (ver núcleo
// `account-official-enrichment.ts`). Lee catálogos oficiales gratuitos; ningún proveedor
// pagado (Apollo, Lusha, Tavily, Claude) y ninguna escritura en HubSpot.

import { after } from 'next/server';
import type { SupabaseClient } from '@supabase/supabase-js';
import { createSupabaseAdminClient } from '@/lib/supabase/admin';
import { enrichImportRowsWithOfficialSources } from '@/server/prospect-batches/import-official-source-enrichment';
import { buildColombiaOfficialSourceResolvers } from '@/server/prospect-batches/official-source-resolvers';
import {
  buildOfficialEnrichmentPatch,
  needsOfficialEnrichment,
  type AccountForOfficialEnrichment,
  type OfficialEnrichmentPatch,
} from './account-official-enrichment';
import { cleanCompanyNameForRegistry, registrySourceKeysFor } from './account-registry-lookup';
import {
  defaultWebsiteTaxIdDeps,
  findTaxIdOnOfficialSite,
  TAX_ID_TYPE_BY_COUNTRY,
  type WebsiteTaxIdDeps,
  type WebsiteTaxIdResult,
} from './account-website-tax-id.server';
import type { ImportOfficialSourceOutcome } from '@/server/prospect-batches/import-official-source-enrichment';

/** Volver a leer el sitio buscando el número fiscal sólo una vez cada 30 días. */
const WEBSITE_TAX_ID_RETRY_AFTER_MS = 30 * 24 * 60 * 60 * 1000;

export interface OfficialEnrichmentDeps {
  searchRegistryByName: (account: {
    name: string;
    website: string | null;
    domain: string | null;
    countryCode: string | null;
  }) => Promise<ImportOfficialSourceOutcome | null>;
  /** `null` = no se lee el sitio (pruebas, o sin cliente). */
  websiteTaxId: WebsiteTaxIdDeps | null;
}

export function defaultOfficialEnrichmentDeps(admin: SupabaseClient): OfficialEnrichmentDeps {
  return {
    searchRegistryByName: async (account) => {
      const outcomes = await enrichImportRowsWithOfficialSources(
        [{ rowNumber: 1, ...account, taxIdentifier: null }],
        buildColombiaOfficialSourceResolvers(),
      );
      return outcomes.get(1) ?? null;
    },
    websiteTaxId: defaultWebsiteTaxIdDeps(admin),
  };
}

function recentWebsiteTaxIdCheck(metadata: Record<string, unknown> | null, nowMs: number): boolean {
  const previous = (metadata?.official_source_enrichment as { website_tax_id?: { checked_at?: unknown } } | undefined)
    ?.website_tax_id;
  const at = typeof previous?.checked_at === 'string' ? Date.parse(previous.checked_at) : NaN;
  return Number.isFinite(at) && nowMs - at < WEBSITE_TAX_ID_RETRY_AFTER_MS;
}

type AccountRow = AccountForOfficialEnrichment & {
  id: string;
  name: string;
  domain: string | null;
  website: string | null;
  country_code: string | null;
  metadata: Record<string, unknown> | null;
};

export async function enrichAccountWithOfficialSources(
  admin: SupabaseClient,
  input: { accountId: string; actorUserId: string | null; nowIso: string },
  deps: OfficialEnrichmentDeps = defaultOfficialEnrichmentDeps(admin),
): Promise<{ status: 'updated' | 'unchanged' | 'skipped' | 'account_unavailable'; columns: string[] }> {
  const { data, error } = await admin
    .from('accounts')
    .select('id, name, domain, website, country_code, tax_identifier, tax_identifier_type, legal_name, company_size, metadata')
    .eq('id', input.accountId)
    .maybeSingle();
  if (error || !data) return { status: 'account_unavailable', columns: [] };
  const account = data as unknown as AccountRow;
  if (!needsOfficialEnrichment(account)) return { status: 'skipped', columns: [] };

  const searchInput = { website: account.website, domain: account.domain, countryCode: account.country_code };
  let outcome = await deps.searchRegistryByName({ name: account.name, ...searchInput });
  // ENRICH-ACCURACY-1 — sin identidad fuerte, otra vuelta con el nombre limpio
  // («ARCOR Chile» → «ARCOR», «produmar.com» → «produmar»).
  let nameVariant: 'original' | 'cleaned' = 'original';
  const cleanedName = cleanCompanyNameForRegistry(account.name);
  if (!outcome?.strongIdentityAvailable && cleanedName) {
    const retry = await deps.searchRegistryByName({ name: cleanedName, ...searchInput });
    if (retry?.strongIdentityAvailable) {
      outcome = retry;
      nameVariant = 'cleaned';
    }
  }
  const patch: OfficialEnrichmentPatch = buildOfficialEnrichmentPatch(account, outcome);

  // ENRICH-ACCURACY-1 — el número fiscal que publica el propio sitio, confirmado en el registro.
  let websiteTaxId: WebsiteTaxIdResult | null = null;
  const country = account.country_code?.toUpperCase() ?? null;
  if (
    deps.websiteTaxId &&
    country &&
    !account.tax_identifier &&
    !patch.tax_identifier &&
    registrySourceKeysFor(country).length > 0 &&
    !recentWebsiteTaxIdCheck(account.metadata, Date.parse(input.nowIso))
  ) {
    websiteTaxId = await findTaxIdOnOfficialSite(
      { name: account.name, domain: account.domain, website: account.website, countryCode: country },
      deps.websiteTaxId,
    );
    if (websiteTaxId.status === 'confirmed') {
      patch.tax_identifier = websiteTaxId.match.taxId;
      const type = TAX_ID_TYPE_BY_COUNTRY[country];
      if (type && !account.tax_identifier_type) patch.tax_identifier_type = type;
      if (!account.legal_name) patch.legal_name = websiteTaxId.match.legalName;
    }
  }
  const columns = Object.keys(patch);

  const { error: updateError } = await admin
    .from('accounts')
    .update({
      ...patch,
      ...(input.actorUserId ? { updated_by: input.actorUserId } : {}),
      metadata: {
        ...(account.metadata ?? {}),
        official_source_enrichment: {
          enriched_at: input.nowIso,
          status: websiteTaxId?.status === 'confirmed' ? 'website_tax_id_confirmed' : outcome?.metadata.status ?? 'not_searched',
          source_key: outcome?.metadata.sourceKey ?? null,
          strong_identity: outcome?.strongIdentityAvailable ?? false,
          filled_columns: columns,
          name_variant: nameVariant,
          ...(websiteTaxId
            ? {
                website_tax_id: {
                  checked_at: input.nowIso,
                  status: websiteTaxId.status,
                  ...(websiteTaxId.status === 'confirmed'
                    ? { source_key: websiteTaxId.match.sourceKey, found_at: websiteTaxId.foundAt }
                    : { rejected: websiteTaxId.rejected }),
                },
              }
            : {}),
        },
      },
    })
    .eq('id', input.accountId);
  if (updateError) {
    console.error('[account-official-enrichment] update failed', {
      accountId: input.accountId,
      error: updateError.message,
    });
    return { status: 'account_unavailable', columns: [] };
  }
  return { status: columns.length > 0 ? 'updated' : 'unchanged', columns };
}

/**
 * Programa el completado para cuando la respuesta ya salió (`after()` de Next): la
 * pantalla no espera a los catálogos. Nunca lanza.
 */
export function scheduleAccountOfficialEnrichment(accountId: string, actorUserId: string | null): void {
  try {
    after(async () => {
      try {
        await enrichAccountWithOfficialSources(createSupabaseAdminClient(), {
          accountId,
          actorUserId,
          nowIso: new Date().toISOString(),
        });
      } catch (err) {
        console.error('[account-official-enrichment] background run failed:', err instanceof Error ? err.message : err);
      }
    });
  } catch (err) {
    console.error('[account-official-enrichment] could not schedule:', err instanceof Error ? err.message : err);
  }
}
