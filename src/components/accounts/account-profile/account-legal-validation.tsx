'use client';

/** Validación legal Perú (SUNAT y, si existe, Migo), en la ficha y en la página (propuesta 03-12). */

import { PeruSunatLegalValidationBlock } from '@/components/prospect-batches/peru-sunat-legal-validation-block';
import { PeruMigoLegalValidationBlock } from '@/components/prospect-batches/peru-migo-legal-validation-block';
import type { PeruSunatEnrichmentBlock } from '@/server/prospect-batches/peru-sunat-post-approval-enrichment';
import type { PeMigoApiEnrichmentBlock } from '@/server/prospect-batches/peru-migo-legal-enrichment';

export interface AccountLegalValidationProps {
  countryCode: string | null | undefined;
  metadata: Record<string, unknown> | null | undefined;
}

export function AccountLegalValidation({ countryCode, metadata }: AccountLegalValidationProps) {
  if (countryCode?.toUpperCase() !== 'PE') return null;
  const sourceEnrichment = metadata?.source_enrichment as Record<string, unknown> | undefined;
  const peSunatBlock = (sourceEnrichment?.pe_sunat_bulk as PeruSunatEnrichmentBlock | null | undefined) ?? null;
  // Validación complementaria Migo — solo si existe pe_migo_api.
  const peMigoBlock = (sourceEnrichment?.pe_migo_api as PeMigoApiEnrichmentBlock | null | undefined) ?? null;
  return (
    <>
      <PeruSunatLegalValidationBlock block={peSunatBlock} />
      {peMigoBlock ? <PeruMigoLegalValidationBlock block={peMigoBlock} /> : null}
    </>
  );
}
