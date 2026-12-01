/**
 * HubSpot Company Create — Hito 16AP.2 / 16AK.5B / 16AK.5C
 *
 * Crea una nueva Company en HubSpot via POST /crm/v3/objects/companies.
 * Solo escritura; nunca actualiza ni hace merge de companies existentes.
 *
 * Guardrails:
 * - Token resuelto desde Vault; nunca expuesto ni logueado.
 * - Solo propiedades seguras para V1 (no deals, contactos, tasks, notas).
 * - NIT Colombia: se limpia dígito de verificación antes de enviar.
 * - Si falla, retorna ok:false con error sanitizado.
 * - sentPropertyKeys y sentPropertiesAudit permiten auditoría sin exponer token.
 */

import { resolveMacroIndustryByDisplayName } from '@/modules/macro-industry-catalog/macro-industries';
import { createClient as createAdminClient } from '@supabase/supabase-js';
import { ensureHubSpotSellUpCreatedPropertyCached } from './hubspot-property-ensure-cache';
import { fetchHubSpotWithRetry } from './hubspot-rate-limit';
import { normalizeCompanyName } from '@/server/agents/prospecting-toolkit/normalization';
import {
  buildHubSpotDomainFilterGroups,
  HUBSPOT_DOMAIN_PROPERTIES,
  HUBSPOT_DOMAIN_SEARCH_LIMIT,
  matchHubSpotDomain,
  normalizeHubSpotSearchDomain,
} from './hubspot-company-domains';
import {
  buildHubSpotLinkedinFilterGroup,
  HUBSPOT_LINKEDIN_PROPERTY,
  linkedinCompanySlug,
  matchHubSpotLinkedin,
} from './hubspot-company-linkedin';

const HUBSPOT_API = 'https://api.hubapi.com';
// AGENT1-AUDIT-WS4 — topes de espera por intento. Antes: `fetch` sin tope ni
// reintento ante 429, y la metadata de propiedades se leía en CADA aprobación.
const READ_TIMEOUT_MS = 10_000;
/**
 * La creación espera más, y SÓLO se reintenta ante 429 (HubSpot rechazó la
 * petición sin procesarla). Un tope vencido NO se reintenta: la empresa pudo
 * haberse creado y reintentar la duplicaría.
 */
const CREATE_TIMEOUT_MS = 20_000;
/** La metadata de propiedades del portal casi nunca cambia: se guarda 10 min. */
export const HUBSPOT_PROPERTIES_METADATA_TTL_MS = 10 * 60 * 1000;

/** Dependencias inyectables (pruebas sin red). En Producción, todo por defecto. */
export type HubSpotCreateOptions = {
  fetchFn?: typeof fetch;
  resolveToken?: () => Promise<string | null>;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
};

const VAULT_SECRET_NAME = 'sellup_integration_hubspot';

function getAdminClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error('Supabase service credentials not configured');
  return createAdminClient(url, key);
}

export async function getHubSpotToken(): Promise<string | null> {
  try {
    const admin = getAdminClient();
    const { data, error } = await admin.rpc('get_vault_secret_decrypted', {
      p_name: VAULT_SECRET_NAME,
    });
    if (error) return null;
    return (data as string | null) ?? null;
  } catch {
    return null;
  }
}

/** Dónde guarda el portal la identificación fiscal (mismo criterio al crear y al buscar). */
const HUBSPOT_TAX_ID_PROPERTY_CANDIDATES = {
  names: ['identificaci_n_fiscal', 'identificacion_fiscal', 'nit', 'rfc', 'ruc', 'tax_id'],
  labels: ['Identificación Fiscal (NIT - RFC - RUC)', 'Identificación Fiscal', 'nit', 'rfc', 'ruc', 'tax id', 'tax_id'],
};

// NIT Colombia: "900123456-7" → "900123456", "800236140" → "800236140"
function cleanNitForHubSpot(taxIdentifier: string): string {
  return taxIdentifier.replace(/-\d+$/, '').replace(/\s/g, '').trim();
}

export interface CreateHubSpotCompanyInput {
  name: string;
  country?: string | null;
  countryCode?: string | null;
  taxIdentifier?: string | null;
  website?: string | null;
  domain?: string | null;
  city?: string | null;
  region?: string | null;
  /** Legal/official name — pending custom field confirmation in HubSpot portal */
  legalName?: string | null;
  /** Number of employees — sent only if parseable as positive integer */
  numberOfEmployees?: string | null;
  hubspotOwnerId?: string | null;
  linkedinUrl?: string | null;
  industry?: string | null;
  description?: string | null;
  // Source info
  sourcePrimary?: string | null;
  batchName?: string | null;
  // Actor info
  approvedByEmail?: string | null;
  approvedByName?: string | null;
}

export interface CreateHubSpotCompanySentAudit {
  name: string;
  country: string | null;
  nit: string | null;
  domain: string | null;
  city: string | null;
  state: string | null;
  lifecyclestage: string;
  numberofemployees: string | null;
  hubspot_owner_id: string | null;
  description?: string | null;
  linkedin_company_page?: string | null;
  [key: string]: string | null | undefined;
}

export interface CreateHubSpotCompanyResult {
  ok: boolean;
  success: boolean;
  hubspotCompanyId?: string;
  company_id?: string;
  company_name?: string;
  error?: string;
  statusCode?: number;
  sentPropertyKeys?: string[];
  properties_sent?: Record<string, string>;
  sentPropertiesAudit?: CreateHubSpotCompanySentAudit;
  skippedProperties?: string[];
  properties_skipped?: string[];
  ownerMappingStatus?: 'mapped' | 'skipped_missing_mapping' | 'skipped';
  owner_assigned?: boolean;
  owner_id?: string;
  owner_email?: string;
  account_executive_assigned?: boolean;
  account_executive_property?: string;
  account_executive_value?: string;
  warnings?: string[];
}

export interface HubSpotOwner {
  id: string;
  email: string;
  firstName?: string;
  lastName?: string;
}

export interface HubSpotPropertyOption {
  value: string;
  label: string;
}

export interface HubSpotProperty {
  name: string;
  label: string;
  fieldType: string;
  type: string;
  options?: HubSpotPropertyOption[];
  referencedObjectType?: string;
  externalOptions?: boolean;
}

// ── Helpers ─────────────────────────────────────────────────────────────────

export function parseEmployeeEstimateToHubSpotNumber(value: string | null | undefined): number | undefined {
  if (!value) return undefined;
  
  let cleanValue = value.toLowerCase().trim();
  cleanValue = cleanValue.replace(/(empleados|empleado|employees|employee)/gi, '').trim();
  cleanValue = cleanValue.replace(/(mas de|more than|de|over|under)/gi, '').trim();

  if (cleanValue.includes('-')) {
    const parts = cleanValue.split('-');
    const minPart = parts[0].trim();
    const parsedMin = parseNumberString(minPart);
    if (parsedMin !== undefined) return parsedMin;
  }
  
  const parsed = parseNumberString(cleanValue);
  if (parsed !== undefined) return parsed;

  return undefined;
}

function parseNumberString(str: string): number | undefined {
  const cleanStr = str.replace(/[^\d]/g, '');
  if (!cleanStr) return undefined;
  const num = parseInt(cleanStr, 10);
  return isNaN(num) ? undefined : num;
}

export function getCountryNameFromCode(code: string | null | undefined): string | null {
  if (!code) return null;
  const countryMap: Record<string, string> = {
    CO: 'Colombia',
    GT: 'Guatemala',
    CL: 'Chile',
    MX: 'México',
    PE: 'Perú',
    AR: 'Argentina',
    EC: 'Ecuador',
    BR: 'Brasil',
    UY: 'Uruguay',
    PA: 'Panamá',
    CR: 'Costa Rica',
    SV: 'El Salvador',
    HN: 'Honduras',
    NI: 'Nicaragua',
    DO: 'República Dominicana',
    BO: 'Bolivia',
    PY: 'Paraguay',
    VE: 'Venezuela',
  };
  return countryMap[code.toUpperCase()] ?? null;
}

export async function findHubSpotOwnerByEmail(
  email: string,
  token: string,
  options: HubSpotCreateOptions = {},
): Promise<HubSpotOwner | null> {
  const url = `${HUBSPOT_API}/crm/v3/owners?email=${encodeURIComponent(email)}&archived=false`;
  try {
    const res = await fetchHubSpotWithRetry(
      url,
      {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
      },
      READ_TIMEOUT_MS,
      { fetchFn: options.fetchFn ?? fetch, sleep: options.sleep },
    );
    if (!res.ok) return null;
    const data = (await res.json()) as { results?: HubSpotOwner[] };
    if (data.results && data.results.length > 0) {
      return data.results[0];
    }
    return null;
  } catch {
    return null;
  }
}

let propertiesMetadataCache: { properties: HubSpotProperty[]; loadedAt: number } | null = null;

/** Sólo para pruebas: vacía la caché de metadata de propiedades. */
export function resetHubSpotCompanyPropertiesMetadataCache(): void {
  propertiesMetadataCache = null;
}

/**
 * Metadata de las propiedades de empresa del portal. Se guarda en memoria
 * `HUBSPOT_PROPERTIES_METADATA_TTL_MS`; una lectura fallida o vacía NUNCA se
 * guarda (podría ser pasajera). `[]` si HubSpot no responde.
 */
export async function getHubSpotCompanyPropertiesMetadata(
  token: string,
  options: HubSpotCreateOptions = {},
): Promise<HubSpotProperty[]> {
  const now = options.now?.() ?? Date.now();
  if (propertiesMetadataCache && now - propertiesMetadataCache.loadedAt < HUBSPOT_PROPERTIES_METADATA_TTL_MS) {
    return propertiesMetadataCache.properties;
  }
  try {
    const response = await fetchHubSpotWithRetry(
      `${HUBSPOT_API}/crm/v3/properties/companies`,
      {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
      },
      READ_TIMEOUT_MS,
      { fetchFn: options.fetchFn ?? fetch, sleep: options.sleep },
    );
    if (!response.ok) return [];
    const data = (await response.json()) as { results?: HubSpotProperty[] };
    const properties = data.results ?? [];
    if (properties.length > 0) propertiesMetadataCache = { properties, loadedAt: now };
    return properties;
  } catch {
    return [];
  }
}

export function findPropertyInternalName(
  properties: HubSpotProperty[],
  candidates: { names: string[]; labels: string[] }
): string | null {
  for (const nameCandidate of candidates.names) {
    const match = properties.find(
      (p) => p.name.toLowerCase() === nameCandidate.toLowerCase()
    );
    if (match) return match.name;
  }
  
  const normalizeText = (text: string) =>
    text
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9]/g, '');
  
  const normalizedLabels = candidates.labels.map(normalizeText);
  for (const prop of properties) {
    const normalizedPropLabel = normalizeText(prop.label);
    const normalizedPropName = normalizeText(prop.name);
    if (normalizedLabels.includes(normalizedPropLabel) || normalizedLabels.includes(normalizedPropName)) {
      return prop.name;
    }
  }
  return null;
}

const SAFE_STANDARD_PROPERTIES = [
  'name',
  'domain',
  'website',
  'country',
  'city',
  'state',
  'industry',
  'numberofemployees',
  'description',
  'linkedin_company_page',
  'linkedinbio',
  'account_executive',
  'lifecyclestage',
  'hubspot_owner_id'
];

export async function createHubSpotCompany(
  input: CreateHubSpotCompanyInput,
  options: HubSpotCreateOptions = {},
): Promise<CreateHubSpotCompanyResult> {
  const fetchFn = options.fetchFn ?? fetch;
  const token = await (options.resolveToken ?? getHubSpotToken)();
  if (!token) {
    return { ok: false, success: false, error: 'TOKEN_UNAVAILABLE', owner_assigned: false, account_executive_assigned: false, warnings: [] };
  }

  const propertyEnsure = await ensureHubSpotSellUpCreatedPropertyCached('companies', {
    token,
    fetchImpl: fetchFn,
  });

  const warnings: string[] = [];
  const skippedProperties: string[] = [];

  // 1. Fetch HubSpot Properties metadata to resolve custom property names dynamically
  const hubspotProps = await getHubSpotCompanyPropertiesMetadata(token, options);

  // 2. Resolve owner dynamically
  let finalOwnerId: string | null = null;
  let owner_assigned = false;
  let owner_id: string | undefined;
  let owner_email: string | undefined;
  let ownerMappingStatus: 'mapped' | 'skipped_missing_mapping' | 'skipped' = 'skipped';

  if (input.approvedByEmail) {
    const owner = await findHubSpotOwnerByEmail(input.approvedByEmail, token, options);
    if (owner) {
      finalOwnerId = owner.id;
      owner_assigned = true;
      owner_id = owner.id;
      owner_email = owner.email;
      ownerMappingStatus = 'mapped';
    } else {
      owner_assigned = false;
      ownerMappingStatus = 'skipped_missing_mapping';
      warnings.push('hubspot_owner_not_found');
    }
  } else if (input.hubspotOwnerId) {
    if (input.hubspotOwnerId === 'skipped_missing_mapping') {
      ownerMappingStatus = 'skipped_missing_mapping';
      warnings.push('hubspot_owner_not_found');
    } else {
      finalOwnerId = input.hubspotOwnerId;
      owner_assigned = true;
      owner_id = input.hubspotOwnerId;
      ownerMappingStatus = 'mapped';
    }
  }

  // 3. Setup properties dictionary
  const properties: Record<string, string> = { name: input.name };

  // Sólo se manda el campo si la verificación/creación tuvo éxito: sin permiso de esquema, la
  // empresa se crea igual, simplemente sin esta marca.
  if (propertyEnsure.ok) properties.sellup_created = 'true';

  // 4. Lifecyclestage MQL
  properties.lifecyclestage = 'marketingqualifiedlead';

  // 5. Standard fields
  if (input.website) properties.website = input.website;
  if (input.domain) properties.domain = input.domain;
  if (input.city) properties.city = input.city;
  if (input.region) properties.state = input.region;
  if (input.description) properties.description = input.description;
  if (finalOwnerId) properties.hubspot_owner_id = finalOwnerId;

  // TAREA 2: Mapear LinkedIn corporativo dinámicamente
  let linkedinPropName: string | null = null;
  const hasLinkedinCompanyPage = hubspotProps.some(p => p.name === 'linkedin_company_page');
  if (hasLinkedinCompanyPage) {
    linkedinPropName = 'linkedin_company_page';
  } else {
    const customLinkedinProp = findPropertyInternalName(hubspotProps, {
      names: ['linkedin_url', 'linkedin_company_url', 'linkedin_page', 'linkedin'],
      labels: ['LinkedIn URL', 'LinkedIn Company URL', 'LinkedIn Page', 'LinkedIn']
    });
    if (customLinkedinProp) {
      linkedinPropName = customLinkedinProp;
    }
  }

  if (input.linkedinUrl) {
    if (linkedinPropName) {
      properties[linkedinPropName] = input.linkedinUrl;
    } else {
      skippedProperties.push('linkedin_company_page (property not found)');
      warnings.push('hubspot_linkedin_property_not_found');
    }
  }

  // Si existe linkedinbio y tenemos bio/descripción real, enviarla (no URL)
  const hasLinkedinBio = hubspotProps.some(p => p.name === 'linkedinbio');
  if (hasLinkedinBio && input.description) {
    properties.linkedinbio = input.description;
  }

  // TAREA 3 & 4: Mapear Account Executive dinámicamente
  let aePropName: string | null = null;
  let account_executive_assigned = false;
  let account_executive_property: string | undefined;
  let account_executive_value: string | undefined;

  aePropName = findPropertyInternalName(hubspotProps, {
    names: ['account_executive', 'account_executive_id', 'account_executive_owner', 'ejecutivo_de_cuenta', 'ae_owner', 'hs_account_executive'],
    labels: ['Account Executive', 'Account executive', 'Ejecutivo de cuenta', 'AE', 'Owner comercial']
  });

  if (aePropName) {
    account_executive_property = aePropName;
    const aeProp = hubspotProps.find(p => p.name === aePropName);
    if (aeProp) {
      const ownerName = owner_id ? (input.approvedByName || '') : '';
      
      if (aeProp.referencedObjectType === 'OWNER' || aeProp.name === 'hubspot_owner_id') {
        // Type A: HubSpot Owner
        if (finalOwnerId) {
          properties[aePropName] = finalOwnerId;
          account_executive_assigned = true;
          account_executive_value = finalOwnerId;
        } else {
          skippedProperties.push(`${aePropName}: no owner resolved to assign`);
          warnings.push('hubspot_account_executive_value_not_supported');
        }
      } else if (aeProp.type === 'enumeration') {
        // Type B: Enumeration
        if (aeProp.options && aeProp.options.length > 0 && finalOwnerId) {
          const ownerIdLower = finalOwnerId.toLowerCase();
          const emailLower = owner_email?.toLowerCase();
          const nameLower = ownerName?.toLowerCase();

          const matchOption = aeProp.options.find(opt => {
            const val = opt.value.toLowerCase();
            const label = opt.label.toLowerCase();

            return (
              (ownerIdLower && (val === ownerIdLower || label === ownerIdLower)) ||
              (emailLower && (val === emailLower || label === emailLower)) ||
              (nameLower && (val === nameLower || label === nameLower || label.includes(nameLower) || nameLower.includes(label)))
            );
          });

          if (matchOption) {
            properties[aePropName] = matchOption.value;
            account_executive_assigned = true;
            account_executive_value = matchOption.value;
          } else {
            skippedProperties.push(`${aePropName}: no matching option in enumeration for owner`);
            warnings.push('hubspot_account_executive_value_not_supported');
          }
        } else {
          skippedProperties.push(`${aePropName}: enumeration options are empty or no owner resolved`);
          warnings.push('hubspot_account_executive_value_not_supported');
        }
      } else if (aeProp.type === 'string') {
        // Type C: String
        const isTechnical = aeProp.name.toLowerCase().includes('email') || aeProp.name.toLowerCase().includes('id') || aeProp.name.toLowerCase().includes('user') ||
                            aeProp.label.toLowerCase().includes('email') || aeProp.label.toLowerCase().includes('id') || aeProp.label.toLowerCase().includes('usuario');

        if (isTechnical) {
          if (owner_email) {
            properties[aePropName] = owner_email;
            account_executive_assigned = true;
            account_executive_value = owner_email;
          } else {
            skippedProperties.push(`${aePropName}: owner email not found for technical string field`);
            warnings.push('hubspot_account_executive_value_not_supported');
          }
        } else {
          const valToSend = ownerName || owner_email || finalOwnerId;
          if (valToSend) {
            properties[aePropName] = valToSend;
            account_executive_assigned = true;
            account_executive_value = valToSend;
          } else {
            skippedProperties.push(`${aePropName}: no owner info available to assign`);
            warnings.push('hubspot_account_executive_value_not_supported');
          }
        }
      } else {
        // Type D: Other
        skippedProperties.push(`${aePropName}: field type "${aeProp.type}" not supported`);
        warnings.push('hubspot_account_executive_value_not_supported');
      }
    }
  } else {
    skippedProperties.push('account_executive (property not found)');
    warnings.push('hubspot_account_executive_property_not_found');
  }

  // Country normalisation
  const normalizedCountryName = getCountryNameFromCode(input.countryCode) ?? input.country;
  if (normalizedCountryName) {
    properties.country = normalizedCountryName;
  }

  // Employee count parsing
  const parsedEmployees = parseEmployeeEstimateToHubSpotNumber(input.numberOfEmployees);
  if (parsedEmployees !== undefined) {
    properties.numberofemployees = String(parsedEmployees);
  } else if (input.numberOfEmployees) {
    skippedProperties.push(`numberOfEmployees: could not parse "${input.numberOfEmployees}"`);
  }

  // Industry: la taxonomía de SellUp ES la «Macro industria» de HubSpot
  // (`industriaespecifica`, las mismas 12 opciones). HUBSPOT-ACCOUNT-SYNC-1: una macro va
  // SIEMPRE a esa propiedad — antes se probaba primero la `industry` estándar y «Retail»
  // caía allí, dejando la Macro industria vacía. Sólo un valor que no es macro se intenta
  // contra la lista estándar en inglés.
  if (input.industry) {
    const macro = resolveMacroIndustryByDisplayName(input.industry);
    const macroIndustriaPropName = findPropertyInternalName(hubspotProps, {
      names: ['industriaespecifica', 'macro_industria'],
      labels: ['Macro industria', 'Macro-industria'],
    });
    const standardIndustryProp = hubspotProps.find(p => p.name === 'industry');
    const matchedOption = standardIndustryProp?.options?.find(
      opt => opt.value.toLowerCase() === input.industry!.toLowerCase() ||
             opt.label.toLowerCase() === input.industry!.toLowerCase()
    );
    if (macro && macroIndustriaPropName) {
      properties[macroIndustriaPropName] = macro.displayName;
    } else if (matchedOption) {
      properties.industry = matchedOption.value;
    } else if (macroIndustriaPropName) {
      properties[macroIndustriaPropName] = input.industry;
    } else {
      skippedProperties.push(`industry: UBITS taxonomy "${input.industry}" doesn't match standard HubSpot options and macro_industria was not found`);
    }
  }

  // Custom properties resolution
  // 1) Pais
  const customPaisName = findPropertyInternalName(hubspotProps, {
    names: ['pais'],
    labels: ['País', 'Pais']
  });
  if (customPaisName && normalizedCountryName) {
    properties[customPaisName] = normalizedCountryName;
  }

  // 2) Identificación Fiscal (NIT - RFC - RUC)
  let cleanNit: string | null = null;
  if (input.taxIdentifier) {
    const isCO = input.countryCode === 'CO';
    const taxIdVal = isCO ? cleanNitForHubSpot(input.taxIdentifier) : input.taxIdentifier;
    
    if (!isCO || taxIdVal.length >= 5) {
      const customTaxIdName = findPropertyInternalName(hubspotProps, HUBSPOT_TAX_ID_PROPERTY_CANDIDATES);
      if (customTaxIdName) {
        properties[customTaxIdName] = taxIdVal;
        cleanNit = taxIdVal;
      } else {
        skippedProperties.push('taxIdentifier (tax_id custom field not found)');
      }
    }
  }

  // 3) Razón Social
  if (input.legalName) {
    const customRazonSocialName = findPropertyInternalName(hubspotProps, {
      names: ['razon_social_de_la_empresa', 'razon_social', 'company_legal_name'],
      labels: ['Razón Social de la Empresa', 'Razón Social', 'Razón social de la empresa', 'Company Legal Name']
    });
    if (customRazonSocialName) {
      properties[customRazonSocialName] = input.legalName;
    } else {
      skippedProperties.push('legalName (razon_social custom field not found)');
    }
  }

  // 4) Source/Origen
  const customSourceName = findPropertyInternalName(hubspotProps, {
    names: ['sellup_source', 'origen', 'source'],
    labels: ['SellUp Source', 'Origen', 'Source']
  });
  if (customSourceName) {
    let sourceVal = 'SellUp';
    if (input.sourcePrimary === 'external_import') {
      sourceVal = 'Importación externa';
    }
    if (input.batchName) {
      sourceVal = input.batchName;
    }
    properties[customSourceName] = sourceVal;
  }

  // AGENT1-AUDIT-WS4 — con tope de espera y reintento SÓLO ante 429 (ver
  // CREATE_TIMEOUT_MS): un tope vencido lanza y cae en el `catch` de abajo.
  const sendRequest = async (propsToSend: Record<string, string>) => {
    return await fetchHubSpotWithRetry(
      `${HUBSPOT_API}/crm/v3/objects/companies`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ properties: propsToSend }),
      },
      CREATE_TIMEOUT_MS,
      { fetchFn, sleep: options.sleep },
    );
  };

  try {
    let response = await sendRequest(properties);
    
    // Fallback retry if validation error (HTTP 400)
    if (!response.ok && response.status === 400) {
      const errBody = await response.json().catch(() => ({}));
      const errMsg = errBody.message || '';
      warnings.push(`validation_error: ${errMsg}`);
      
      const match = /Property\s+['"]?([a-zA-Z0-9_-]+)['"]?\s+does\s+not\s+exist/i.exec(errMsg) ||
                    /Property\s+['"]?([a-zA-Z0-9_-]+)['"]?\s+is\s+read-only/i.exec(errMsg);
      
      let retryProps = { ...properties };
      if (match) {
        const invalidProp = match[1];
        delete retryProps[invalidProp];
        skippedProperties.push(`${invalidProp} (removed on validation retry)`);
      } else {
        // Fallback retry using ONLY standard safe properties
        const filteredProps: Record<string, string> = {};
        for (const k of Object.keys(properties)) {
          if (SAFE_STANDARD_PROPERTIES.includes(k)) {
            filteredProps[k] = properties[k];
          } else {
            skippedProperties.push(k);
          }
        }
        retryProps = filteredProps;
      }
      
      response = await sendRequest(retryProps);
      if (!response.ok) {
        const finalErrBody = await response.json().catch(() => ({}));
        const finalMsg = finalErrBody.message || `HTTP_${response.status}`;
        return {
          ok: false,
          success: false,
          error: finalMsg,
          statusCode: response.status,
          sentPropertyKeys: Object.keys(properties),
          properties_sent: properties,
          skippedProperties,
          properties_skipped: skippedProperties,
          ownerMappingStatus,
          owner_assigned,
          owner_id,
          owner_email,
          account_executive_assigned,
          account_executive_property,
          account_executive_value,
          warnings,
        };
      }
    } else if (!response.ok) {
      const errBody = await response.json().catch(() => ({}));
      return {
        ok: false,
        success: false,
        error: errBody.message || `HTTP_${response.status}`,
        statusCode: response.status,
        sentPropertyKeys: Object.keys(properties),
        properties_sent: properties,
        skippedProperties,
        properties_skipped: skippedProperties,
        ownerMappingStatus,
        owner_assigned,
        owner_id,
        owner_email,
        account_executive_assigned,
        account_executive_property,
        account_executive_value,
        warnings,
      };
    }

    const data = (await response.json()) as { id?: string };
    if (!data.id) {
      return {
        ok: false,
        success: false,
        error: 'NO_ID_IN_RESPONSE',
        sentPropertyKeys: Object.keys(properties),
        properties_sent: properties,
        skippedProperties,
        properties_skipped: skippedProperties,
        ownerMappingStatus,
        owner_assigned,
        owner_id,
        owner_email,
        account_executive_assigned,
        account_executive_property,
        account_executive_value,
        warnings,
      };
    }

    const sentPropertiesAudit: CreateHubSpotCompanySentAudit = {
      name: input.name,
      country: properties.country ?? null,
      nit: cleanNit,
      domain: properties.domain ?? null,
      city: properties.city ?? null,
      state: properties.state ?? null,
      lifecyclestage: 'marketingqualifiedlead',
      numberofemployees: properties.numberofemployees ?? null,
      hubspot_owner_id: properties.hubspot_owner_id ?? null,
      description: properties.description ?? null,
      linkedin_company_page: linkedinPropName ? (properties[linkedinPropName] ?? null) : null,
    };

    if (linkedinPropName && properties[linkedinPropName]) {
      sentPropertiesAudit[linkedinPropName] = properties[linkedinPropName];
    }
    if (aePropName && properties[aePropName]) {
      sentPropertiesAudit[aePropName] = properties[aePropName];
    }

    return {
      ok: true,
      success: true,
      hubspotCompanyId: data.id,
      company_id: data.id,
      company_name: input.name,
      sentPropertyKeys: Object.keys(properties),
      properties_sent: properties,
      sentPropertiesAudit,
      skippedProperties,
      properties_skipped: skippedProperties,
      ownerMappingStatus,
      owner_assigned,
      owner_id,
      owner_email,
      account_executive_assigned,
      account_executive_property,
      account_executive_value,
      warnings,
    };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message.slice(0, 200) : 'Network error';
    return {
      ok: false,
      success: false,
      error: msg,
      sentPropertyKeys: Object.keys(properties),
      properties_sent: properties,
      skippedProperties,
      properties_skipped: skippedProperties,
      ownerMappingStatus,
      owner_assigned,
      owner_id,
      owner_email,
      account_executive_assigned,
      account_executive_property,
      account_executive_value,
      warnings,
    };
  }
}

// ── Read-only diagnostic helper ─────────────────────────────────────────────
// Confirma qué propiedades guardó HubSpot para una company existente.
// No escribe ni modifica nada.

export interface HubSpotCompanyPropertiesResult {
  ok: boolean;
  companyId?: string;
  properties?: Record<string, string | null>;
  error?: string;
  statusCode?: number;
}

export async function readHubSpotCompanyProperties(
  hubspotCompanyId: string,
  propertyNames: string[]
): Promise<HubSpotCompanyPropertiesResult> {
  const token = await getHubSpotToken();
  if (!token) {
    return { ok: false, error: 'TOKEN_UNAVAILABLE' };
  }

  const propsParam = propertyNames.map(encodeURIComponent).join(',');
  const url = `https://api.hubapi.com/crm/v3/objects/companies/${encodeURIComponent(hubspotCompanyId)}?properties=${propsParam}`;

  try {
    const response = await fetch(url, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
    });

    if (!response.ok) {
      return { ok: false, error: `HTTP_${response.status}`, statusCode: response.status };
    }

    const data = (await response.json()) as {
      id?: string;
      properties?: Record<string, string | null>;
    };
    return { ok: true, companyId: data.id, properties: data.properties ?? {} };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message.slice(0, 200) : 'Network error';
    return { ok: false, error: msg };
  }
}

// ── AGENT1-AUDIT-WS4 — Búsqueda EN VIVO justo antes de crear ────────────────
//
// La aprobación creaba la empresa en HubSpot fiándose del chequeo guardado al
// validar (minutos u horas antes). Esta búsqueda se hace justo antes del POST y
// es estricta en lo que cuenta como «la misma empresa»: dominio exacto,
// identificación fiscal exacta en la propiedad fiscal del portal, o nombre igual
// tras normalizar (sin sufijos legales). Cualquier respuesta no-OK, tope vencido
// o error ⇒ `lookup_failed`: quien llama NO crea (nunca se lee un fallo como
// «no existe»).

/**
 * `additional_domain`: el dominio coincide con un SECUNDARIO de la ficha (fusiones).
 * `linkedin`: misma página de LinkedIn de empresa (posible duplicado: la ficha puede ser
 * de todo un grupo); como cualquier coincidencia, frena la creación y pasa a revisión.
 */
export type HubSpotPreCreateMatchMethod = 'domain' | 'additional_domain' | 'linkedin' | 'tax_identifier' | 'name';

export type HubSpotPreCreateLiveCheck =
  | { status: 'no_match' }
  | { status: 'match'; companyIds: string[]; matchedBy: HubSpotPreCreateMatchMethod[] }
  | { status: 'lookup_failed'; error: string };

type PreCreateSearchHit = {
  id: string;
  properties?: {
    name?: string | null;
    domain?: string | null;
    hs_additional_domains?: string | null;
    linkedin_company_page?: string | null;
  };
};

export async function searchHubSpotCompaniesBeforeCreate(
  input: {
    name: string;
    domain: string | null;
    taxIdentifier: string | null;
    countryCode: string | null;
    linkedinUrl?: string | null;
  },
  options: HubSpotCreateOptions = {},
): Promise<HubSpotPreCreateLiveCheck> {
  const fetchFn = options.fetchFn ?? fetch;
  try {
    const token = await (options.resolveToken ?? getHubSpotToken)();
    if (!token) return { status: 'lookup_failed', error: 'token_unavailable' };

    const search = async (body: Record<string, unknown>): Promise<PreCreateSearchHit[] | { error: string }> => {
      const res = await fetchHubSpotWithRetry(
        `${HUBSPOT_API}/crm/v3/objects/companies/search`,
        {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        },
        READ_TIMEOUT_MS,
        { fetchFn, sleep: options.sleep },
      );
      if (!res.ok) return { error: `search_http_${res.status}` };
      const data = (await res.json()) as { results?: PreCreateSearchHit[] };
      return data.results ?? [];
    };

    const ids = new Set<string>();
    const matchedBy = new Set<HubSpotPreCreateMatchMethod>();

    // 1. Dominio (principal O secundario, fichas fusionadas) y página de LinkedIn, en la
    //    misma llamada. `domain EQ` y `CONTAINS_TOKEN` traen parecidos (`otec.cl` →
    //    `otec-lista.cl`, `santa-elena` → `pasteleria-santa-elena`): sólo cuenta el resultado
    //    cuyo dominio o página coincide de verdad. Si la respuesta no trae los secundarios
    //    («unknown») y tampoco es la misma página, cuenta como dominio: ante la duda, no se crea.
    const domain = normalizeHubSpotSearchDomain(input.domain);
    const linkedinSlug = linkedinCompanySlug(input.linkedinUrl);
    if (domain || linkedinSlug) {
      const hits = await search({
        filterGroups: [
          ...(domain ? buildHubSpotDomainFilterGroups(domain) : []),
          ...(linkedinSlug ? [buildHubSpotLinkedinFilterGroup(linkedinSlug)] : []),
        ],
        properties: ['name', ...HUBSPOT_DOMAIN_PROPERTIES, HUBSPOT_LINKEDIN_PROPERTY],
        limit: HUBSPOT_DOMAIN_SEARCH_LIMIT,
      });
      if (!Array.isArray(hits)) return { status: 'lookup_failed', error: hits.error };
      for (const hit of hits) {
        const domainMatch = domain ? matchHubSpotDomain(hit.properties, domain) : null;
        const method: HubSpotPreCreateMatchMethod | null =
          domainMatch === 'primary'
            ? 'domain'
            : domainMatch === 'additional'
              ? 'additional_domain'
              : matchHubSpotLinkedin(hit.properties, linkedinSlug)
                ? 'linkedin'
                : domainMatch === 'unknown'
                  ? 'domain'
                  : null;
        if (!method) continue;
        ids.add(String(hit.id));
        matchedBy.add(method);
      }
    }

    // 2. Identificación fiscal exacta, en la propiedad fiscal del portal.
    const rawTaxId = input.taxIdentifier?.replace(/\s/g, '').trim() ?? '';
    if (rawTaxId.length >= 5) {
      const props = await getHubSpotCompanyPropertiesMetadata(token, options);
      if (props.length === 0) return { status: 'lookup_failed', error: 'property_metadata_unavailable' };
      const taxProp = findPropertyInternalName(props, HUBSPOT_TAX_ID_PROPERTY_CANDIDATES);
      if (taxProp) {
        const needles = [...new Set([rawTaxId, input.countryCode === 'CO' ? cleanNitForHubSpot(rawTaxId) : rawTaxId])];
        const hits = await search({
          filterGroups: needles.map((value) => ({ filters: [{ propertyName: taxProp, operator: 'EQ', value }] })),
          properties: ['name', 'domain'],
          limit: 5,
        });
        if (!Array.isArray(hits)) return { status: 'lookup_failed', error: hits.error };
        for (const hit of hits) {
          ids.add(String(hit.id));
          matchedBy.add('tax_identifier');
        }
      }
    }

    // 3. Nombre igual tras normalizar (la búsqueda de texto de HubSpot es difusa:
    //    sólo cuenta la igualdad, no cualquier palabra en común).
    const normalizedName = normalizeCompanyName(input.name ?? '');
    if (normalizedName.length >= 3) {
      const hits = await search({ query: input.name.trim(), properties: ['name', 'domain'], limit: 20 });
      if (!Array.isArray(hits)) return { status: 'lookup_failed', error: hits.error };
      for (const hit of hits) {
        if (normalizeCompanyName(hit.properties?.name ?? '') === normalizedName) {
          ids.add(String(hit.id));
          matchedBy.add('name');
        }
      }
    }

    if (ids.size === 0) return { status: 'no_match' };
    return { status: 'match', companyIds: [...ids], matchedBy: [...matchedBy] };
  } catch (err: unknown) {
    return { status: 'lookup_failed', error: err instanceof Error ? err.message.slice(0, 200) : 'network_error' };
  }
}
