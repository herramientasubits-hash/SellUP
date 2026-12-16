import type { ReferenceCompanyInput } from './reference-company';

/**
 * La empresa de referencia de una corrida del asistente (Competidores o Proveedores),
 * leída del cuerpo que ya validó la corrida. `null` en las demás formas y en
 * «Proveedores frecuentes del Estado» (sin empresa). Puro.
 */
export function referenceCompanyFromWizardBody(body: unknown): ReferenceCompanyInput | null {
  if (!body || typeof body !== 'object') return null;
  const value = body as Record<string, unknown>;
  if (value.searchMode === 'competitors' && value.referenceCompany && typeof value.referenceCompany === 'object') {
    const ref = value.referenceCompany as Record<string, unknown>;
    const name = typeof ref.name === 'string' ? ref.name.trim() : '';
    if (!name) return null;
    return {
      name,
      domain: typeof ref.domain === 'string' ? ref.domain : null,
      accountId: typeof ref.accountId === 'string' ? ref.accountId : null,
    };
  }
  if (value.searchMode === 'suppliers' && typeof value.referenceCompanyName === 'string' && value.referenceCompanyName.trim()) {
    return { name: value.referenceCompanyName.trim() };
  }
  return null;
}
