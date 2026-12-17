// LLAMATON-1 — Interruptores del modo real (decisión 2 de la dueña, 10-12). Todos APAGADOS
// por defecto: sin ellos el llamatón no corre.
//
//   ENABLE_LLAMATON                      corrida real a las 8:00 (crea/asigna/enriquece/avisa en SellUp)
//   ENABLE_LLAMATON_CONTACT_SEARCH       busca ≤1 contacto (Apollo People Search, sin revelar, sin Lusha)
//   ENABLE_LLAMATON_HUBSPOT_STATUS       escribe en HubSpot el estado final de cada empresa
//   ENABLE_LLAMATON_HUBSPOT_DATA         escribe en HubSpot los datos que estaban vacíos
//
// Estado final (17-12, ST-1): «Asignado» si llegó a un vendedor de SellUp, «Fallido» si no se
// pudo asignar. Basta con la bandera: las etiquetas tienen valor por defecto y sólo se ponen
// las variables `LLAMATON_HUBSPOT_ASSIGNED_VALUE_LABEL` / `LLAMATON_HUBSPOT_FAILED_VALUE_LABEL`
// si Growth renombra las opciones en HubSpot.

import { isEnvFlagEnabled } from '@/lib/env-flag-parser';

export const LLAMATON_FLAG = 'ENABLE_LLAMATON';
export const LLAMATON_CONTACT_SEARCH_FLAG = 'ENABLE_LLAMATON_CONTACT_SEARCH';
export const LLAMATON_HUBSPOT_STATUS_FLAG = 'ENABLE_LLAMATON_HUBSPOT_STATUS';
export const LLAMATON_HUBSPOT_DATA_FLAG = 'ENABLE_LLAMATON_HUBSPOT_DATA';

export const LLAMATON_DEFAULT_ASSIGNED_VALUE_LABEL = 'Asignado';
export const LLAMATON_DEFAULT_FAILED_VALUE_LABEL = 'Fallido';

export type LlamatonSwitches = {
  enabled: boolean;
  contactSearch: boolean;
  hubspotStatus: boolean;
  hubspotData: boolean;
  /** Etiquetas de las opciones finales en HubSpot («Asignado» / «Fallido» por defecto). */
  assignedValueLabel: string;
  failedValueLabel: string;
};

function label(raw: string | undefined, fallback: string): string {
  const value = raw?.trim();
  return value ? value : fallback;
}

export function readLlamatonSwitches(env: Record<string, string | undefined> = process.env): LlamatonSwitches {
  return {
    enabled: isEnvFlagEnabled(env[LLAMATON_FLAG]),
    contactSearch: isEnvFlagEnabled(env[LLAMATON_CONTACT_SEARCH_FLAG]),
    hubspotStatus: isEnvFlagEnabled(env[LLAMATON_HUBSPOT_STATUS_FLAG]),
    hubspotData: isEnvFlagEnabled(env[LLAMATON_HUBSPOT_DATA_FLAG]),
    assignedValueLabel: label(env.LLAMATON_HUBSPOT_ASSIGNED_VALUE_LABEL, LLAMATON_DEFAULT_ASSIGNED_VALUE_LABEL),
    failedValueLabel: label(env.LLAMATON_HUBSPOT_FAILED_VALUE_LABEL, LLAMATON_DEFAULT_FAILED_VALUE_LABEL),
  };
}

/** El estado final se escribe sólo con su bandera (que las opciones existan se valida al correr). */
export function canWriteLlamatonStatus(switches: LlamatonSwitches): boolean {
  return switches.hubspotStatus;
}
