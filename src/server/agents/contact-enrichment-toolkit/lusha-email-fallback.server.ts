// Dependencias reales del correo en cascada Apollo → Lusha (AGENT2A-LUSHA-EMAIL-FALLBACK-1).
// Separadas del núcleo para que las pruebas lo ejerciten sin red ni Supabase.

import {
  isAgent2aLushaEmailFallbackEnabled,
  resolveLushaSearchTimeoutMs,
} from '@/lib/feature-flags.server';
import { getLushaApiKey } from '@/server/services/lusha-connection';
import {
  enrichLushaContactsV3,
  searchLushaContactsV3,
} from '@/server/integrations/lusha-client';
import { logProviderUsage } from '@/modules/usage-tracking/logging';
import {
  computeLushaCreditCostComponent,
  lushaSearchUnknownCostComponent,
} from './lusha-enrichment-runner';
import {
  fillMissingEmailsWithLusha,
  type LushaEmailFallbackContext,
  type LushaEmailFallbackDeps,
  type LushaEmailFallbackResult,
} from './lusha-email-fallback';
import type { NormalizedApolloContact } from './contact-normalizer';

export function buildLushaEmailFallbackDeps(): LushaEmailFallbackDeps {
  return {
    isEnabled: isAgent2aLushaEmailFallbackEnabled,
    getApiKey: getLushaApiKey,
    timeoutMs: resolveLushaSearchTimeoutMs(),
    searchContacts: searchLushaContactsV3,
    enrichContact: enrichLushaContactsV3,
    logUsage: logProviderUsage,
    priceEnrich: (credits) => computeLushaCreditCostComponent('lusha_contact_enrich', credits),
    searchCostComponent: lushaSearchUnknownCostComponent,
  };
}

export function fillMissingEmailsWithLushaDefault(
  contacts: readonly NormalizedApolloContact[],
  ctx: LushaEmailFallbackContext,
): Promise<LushaEmailFallbackResult> {
  return fillMissingEmailsWithLusha(contacts, ctx, buildLushaEmailFallbackDeps());
}
