// LLAMATON-1 — La propiedad de HubSpot que marca las empresas del llamatón (puro).
//
// El workflow de Nantel pone «Enrichment status = Envío SellUp». En HubSpot la propiedad
// tiene un nombre interno y cada opción un valor interno que pueden no coincidir con lo
// que se ve; por eso se busca por la etiqueta. El nombre y la etiqueta se pueden cambiar
// sin código (variables de entorno), por si Growth renombra algo.

export const LLAMATON_STATUS_PROPERTY_ENV = 'LLAMATON_HUBSPOT_STATUS_PROPERTY';
export const LLAMATON_STATUS_VALUE_LABEL_ENV = 'LLAMATON_HUBSPOT_STATUS_VALUE_LABEL';

export const LLAMATON_DEFAULT_STATUS_PROPERTY = 'enrichment_status';
export const LLAMATON_DEFAULT_STATUS_PROPERTY_LABEL = 'Enrichment status';
export const LLAMATON_DEFAULT_STATUS_VALUE_LABEL = 'Envío SellUp';

/** Sin tildes, sin mayúsculas y sin espacios repetidos: «Envío  SellUp» = «envio sellup». */
export function normalizeHubSpotLabel(value: string | null | undefined): string {
  return (value ?? '')
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

export type HubSpotPropertyDefinition = {
  name: string;
  label?: string | null;
  type?: string | null;
  options?: Array<{ label?: string | null; value?: string | null; hidden?: boolean | null }> | null;
};

export type LlamatonStatusFilter = { propertyName: string; propertyLabel: string; value: string; valueLabel: string };

/** Entre todas las propiedades de empresa, la del llamatón: por nombre interno o por etiqueta. */
export function pickLlamatonStatusProperty(
  properties: readonly HubSpotPropertyDefinition[],
  wantedName: string = LLAMATON_DEFAULT_STATUS_PROPERTY,
): HubSpotPropertyDefinition | null {
  const byName = properties.find((p) => p.name === wantedName);
  if (byName) return byName;
  const wantedLabel = normalizeHubSpotLabel(LLAMATON_DEFAULT_STATUS_PROPERTY_LABEL);
  return properties.find((p) => normalizeHubSpotLabel(p.label) === wantedLabel) ?? null;
}

/**
 * El valor a filtrar. En una lista de opciones, el valor interno de la opción cuya etiqueta
 * (o valor) es «Envío SellUp»; en un texto libre, la etiqueta misma. `null` = la opción no
 * existe (Growth aún no la creó o la renombró).
 */
export function resolveLlamatonStatusFilter(
  property: HubSpotPropertyDefinition,
  wantedValueLabel: string = LLAMATON_DEFAULT_STATUS_VALUE_LABEL,
): LlamatonStatusFilter | null {
  const wanted = normalizeHubSpotLabel(wantedValueLabel);
  const base = { propertyName: property.name, propertyLabel: property.label?.trim() || property.name };
  const options = property.options ?? [];
  if (options.length === 0) {
    return property.type === 'string' ? { ...base, value: wantedValueLabel, valueLabel: wantedValueLabel } : null;
  }
  const option = options.find(
    (o) => normalizeHubSpotLabel(o.label) === wanted || normalizeHubSpotLabel(o.value) === wanted,
  );
  if (!option?.value) return null;
  return { ...base, value: option.value, valueLabel: option.label?.trim() || option.value };
}
