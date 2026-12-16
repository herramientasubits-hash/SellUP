'use server';

// Propuesta 15-12 (sección 9) — los apartados «Competidores» y «Proveedores» de la ficha y
// de la página de una empresa. Regla final de Bryan: cualquier persona activa los ve, sea
// o no dueña de la empresa; actuar sobre cada empresa encontrada sigue la sección 6.

import { requireActiveUser } from '@/modules/prospect-batches/actions';
import { loadCompanyRelatedSearches } from './company-related-searches.server';
import { isCompanySearchMode, type CompanyRelatedSearchesResult } from './company-related-searches';

export async function getCompanyRelatedSearches(input: {
  accountId?: string | null;
  candidateId?: string | null;
  mode: string;
}): Promise<CompanyRelatedSearchesResult> {
  await requireActiveUser();
  if (!input || !isCompanySearchMode(input.mode)) return { ok: false, message: 'Búsqueda no válida.' };
  try {
    return await loadCompanyRelatedSearches({ accountId: input.accountId, candidateId: input.candidateId, mode: input.mode });
  } catch (error) {
    console.error('[company-related-searches] lectura fallida', error instanceof Error ? error.message : error);
    return { ok: false, message: 'No pude leer las búsquedas de esta empresa. Intenta de nuevo.' };
  }
}
