// Agente 2A — Dólares de la búsqueda por LinkedIn o correo (LINKEDIN-SEARCH-USD-1)
//
// El logger de la búsqueda escribía `estimated_cost_usd: null` en toda fila, así que
// «Consumo de IA» la mostraba como «costo desconocido» aunque supiera los créditos.
// Aquí se aplica la regla única de provider-credit-cost.ts (créditos × tarifa activa,
// null si algo no se sabe) con UNA excepción: la búsqueda de contactos de Lusha no
// tiene precio autorizado (contrato 17B.4X.4A) y sigue siendo desconocida.
//
// También la usa «Revelar correo / LinkedIn» (candidate-identity-completion-runner), que
// llama a los mismos proveedores y operaciones y también escribía siempre `null`.

import { estimateProviderCreditCostUsd, loadProviderCreditUnitCost } from '@/modules/usage-tracking/provider-credit-cost';

/** Operaciones sin precio autorizado: su costo es siempre desconocido. */
const UNPRICED_OPERATIONS: ReadonlySet<string> = new Set(['lusha_contact_search']);

type LoadUnitCost = (provider: string, operation: string) => Promise<number | null>;

/** Lo único que hace falta de una llamada para ponerle precio. */
export interface PricedProviderUsage {
  provider_key: string;
  operation_key: string;
  /** null = desconocido: el costo también queda desconocido. */
  credits_used: number | null;
}

export async function estimateLinkedinSearchUsageCostUsd(
  entry: PricedProviderUsage,
  loadUnitCost: LoadUnitCost = loadProviderCreditUnitCost,
): Promise<number | null> {
  if (UNPRICED_OPERATIONS.has(entry.operation_key)) return null;
  return estimateProviderCreditCostUsd(entry.provider_key, entry.credits_used, 'credit', loadUnitCost);
}
