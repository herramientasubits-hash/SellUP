// LLAMATON-1 — Interruptores del modo real (decisión 2 de la dueña, 10-12). Todos APAGADOS
// por defecto: sin ellos el llamatón sólo existe como ensayo («Ensayar ahora»).
//
//   ENABLE_LLAMATON                      corrida real a las 8:00 (crea/asigna/enriquece/avisa en SellUp)
//   ENABLE_LLAMATON_CONTACT_SEARCH       busca ≤1 contacto (Apollo People Search, sin revelar, sin Lusha)
//   ENABLE_LLAMATON_HUBSPOT_STATUS       escribe en HubSpot el estado final de cada empresa
//   ENABLE_LLAMATON_HUBSPOT_DATA         escribe en HubSpot los datos que estaban vacíos
//
// Los valores del estado final («Enriquecido parcial» / «Completa») esperan la respuesta de
// Nantel: mientras `LLAMATON_HUBSPOT_PARTIAL_VALUE_LABEL` o `LLAMATON_HUBSPOT_COMPLETE_VALUE_LABEL`
// no estén puestos, el estado no se escribe aunque su bandera esté encendida.

import { isEnvFlagEnabled } from '@/lib/env-flag-parser';

export const LLAMATON_FLAG = 'ENABLE_LLAMATON';
export const LLAMATON_CONTACT_SEARCH_FLAG = 'ENABLE_LLAMATON_CONTACT_SEARCH';
export const LLAMATON_HUBSPOT_STATUS_FLAG = 'ENABLE_LLAMATON_HUBSPOT_STATUS';
export const LLAMATON_HUBSPOT_DATA_FLAG = 'ENABLE_LLAMATON_HUBSPOT_DATA';

export type LlamatonSwitches = {
  enabled: boolean;
  contactSearch: boolean;
  hubspotStatus: boolean;
  hubspotData: boolean;
  /** Etiquetas de las opciones finales en HubSpot; `null` = todavía no definidas. */
  partialValueLabel: string | null;
  completeValueLabel: string | null;
};

function label(raw: string | undefined): string | null {
  const value = raw?.trim();
  return value ? value : null;
}

export function readLlamatonSwitches(env: Record<string, string | undefined> = process.env): LlamatonSwitches {
  return {
    enabled: isEnvFlagEnabled(env[LLAMATON_FLAG]),
    contactSearch: isEnvFlagEnabled(env[LLAMATON_CONTACT_SEARCH_FLAG]),
    hubspotStatus: isEnvFlagEnabled(env[LLAMATON_HUBSPOT_STATUS_FLAG]),
    hubspotData: isEnvFlagEnabled(env[LLAMATON_HUBSPOT_DATA_FLAG]),
    partialValueLabel: label(env.LLAMATON_HUBSPOT_PARTIAL_VALUE_LABEL),
    completeValueLabel: label(env.LLAMATON_HUBSPOT_COMPLETE_VALUE_LABEL),
  };
}

/** El estado final sólo se escribe con su bandera Y con las dos etiquetas definidas. */
export function canWriteLlamatonStatus(switches: LlamatonSwitches): boolean {
  return switches.hubspotStatus && switches.partialValueLabel !== null && switches.completeValueLabel !== null;
}
