// Agente 2A — Conversational wizard reducer (Hito 17A.2B)
// Pure state machine. No React, no network. The async server actions are called
// by the wizard component, which then dispatches the resulting action here.

import type { AgentChatMessage, AgentChatRole, AgentChatTone } from '@/components/agent-chat';
import type { CompanyCandidate, CompanyResolutionResult } from '@/modules/contact-enrichment/types';
import { formatInAppZone } from '@/lib/format-date';
import type {
  AutomaticRoutingUiDiagnosis,
  AutomaticRoutingUiResult,
  ContactEnrichmentChatAction,
  ContactEnrichmentChatState,
  ContactEnrichmentInitialCompany,
  ExtraCompanyData,
  ExtraDataPrefill,
  PersonLinkSource,
} from './contact-enrichment-chat-types';
import { parseCompanyPageUrl } from '@/modules/contact-enrichment/company-page-url';
import { normalizeLinkedinProfileUrl } from '@/modules/contact-enrichment/linkedin-profile-url';
import { isHubSpotContactUrl } from '@/modules/contact-enrichment/contact-search-input';
import { HUBSPOT_ID_BATCH_MAX_IDS, parseHubSpotIdBatchInput } from '@/modules/contact-enrichment/hubspot-id-batch-core';
import {
  contactCountLines,
  contactCountsFromSummary,
  contactsCountLabel,
  summarizeContactSearch,
  type ContactSearchSummary,
} from '@/modules/contact-enrichment/contact-search-summary';
import { companySearchCountryCodes, searchCountryNames } from '@/modules/contact-enrichment/search-country-core';

// ── Copy ──────────────────────────────────────────────────────────────────────

const GREETING =
  'Hola. Puedo ayudarte a preparar una búsqueda de contactos para una empresa.\n\nPara empezar, dime el nombre, dominio o HubSpot ID de la empresa. También sirve el correo de alguien que trabaje allí.';

/**
 * Bryan 01-12 — abierto desde una empresa ya se sabe cuál es: no pide «Confirmar empresa» ni
 * «Buscar contactos con IA». Dueña 28-12: sí pregunta en qué países, y con eso busca. Sin tarjeta de créditos: buscar
 * perfiles en Apollo no cuesta y completar correo o teléfono tiene tope por corrida y presupuesto
 * por usuario.
 */
export function preloadedSearchIntro(companyName: string): string {
  const name = companyName.trim();
  return name ? `Busco contactos de ${name}.` : 'Busco contactos de esta empresa.';
}

/** Ya había una búsqueda de esta empresa en curso: se muestra esa, no se lanza otra. */
export const SEARCH_ALREADY_RUNNING =
  'Ya hay una búsqueda de contactos en curso para esta empresa: te muestro su avance.';

/** La búsqueda en curso empezó antes de recargar la página: su respuesta ya no llega aquí. */
export const SEARCH_RUNNING_ELSEWHERE =
  'Ya hay una búsqueda de contactos en curso para esta empresa (empezó antes de recargar la página). No lancé otra: lo que encuentre quedará en «Por revisar».';

const NEEDS_DATA =
  'No encontré esta empresa en SellUp ni en HubSpot.\n\nCompleta abajo su nombre, país y dominio: la vuelvo a buscar con esos datos y, si no aparece, la preparo como empresa nueva.';

const NEEDS_DATA_PERSONAL_EMAIL =
  'Ese correo es de un servicio personal, así que no me dice de qué empresa es.\n\nCompleta abajo su nombre, país y dominio y la busco.';

const SKIPPED_HUBSPOT_NOTE = 'HubSpot no disponible — resultados solo desde SellUp.';

const SINGLE_MATCH =
  'Encontré esta empresa. ¿Confirmas que quieres preparar el enriquecimiento de contactos?';

const MULTIPLE_MATCHES = 'Encontré varias coincidencias posibles. Elige cuál quieres usar:';

const MANUAL_PREPARED =
  'Perfecto. Prepararé el enriquecimiento como empresa manual. ¿Confirmas que quieres continuar?';

const SELECTED_CONFIRM =
  'Perfecto. ¿Confirmas que quieres preparar el enriquecimiento para esta empresa?';

const RUN_DONE = 'Listo. Creé el run y revisé los contactos existentes antes de enriquecer.';

const REQUEST_DONE =
  'Listo. Preparé el contexto de esta empresa. Cuando quieras, busco contactos automáticamente.';

// ── Automatic routing copy (AGENT2-ROUTING-WIRE-1) ────────────────────────────

const AUTOMATIC_SEARCHING = 'Voy a buscar contactos automáticamente…';

/** Bryan 04-11: al terminar la conversación sigue; la caja queda lista para otra empresa. */
export const NEXT_COMPANY_HINT = 'Escribe otra empresa abajo y la busco.';

const AUTOMATIC_ROUTING_DISABLED =
  'La búsqueda automática de contactos no está activada en este entorno. No se ejecutó ninguna búsqueda ni se crearon candidatos.';

const AUTOMATIC_BLOCKED =
  'No fue posible completar la búsqueda automática de contactos en este momento. No se crearon contactos finales.';

const APOLLO_SEARCHING = 'Voy a buscar perfiles relevantes en Apollo…';

const APOLLO_DONE_WITH_CANDIDATES =
  'Encontré candidatos relevantes y con datos de contacto suficientes. Los dejé listos para revisión. No creé contactos finales: requieren tu aprobación.';

const APOLLO_DONE_FILTERED =
  'Apollo encontró perfiles, pero ninguno tenía suficiente relevancia o datos completos para revisión. No se crearon contactos finales.';

const APOLLO_DONE_NO_ACTIONABLE =
  'Apollo encontró perfiles, pero ninguno tenía datos suficientes de contacto (email, LinkedIn o teléfono) para revisión. No se crearon contactos finales.';

const APOLLO_DONE_NO_CANDIDATES =
  'No encontré contactos con los criterios actuales. Puedes intentar con otra empresa o revisar la configuración de Apollo.';

const APOLLO_NOT_CONNECTED =
  'Apollo no está conectado o no tiene credenciales disponibles.\nNo se crearon candidatos.';

const APOLLO_SKIPPED =
  'No tengo datos suficientes (dominio o nombre) para buscar en Apollo de forma segura. No se crearon candidatos.';

const LUSHA_SEARCHING = 'Voy a buscar perfiles en Lusha…';

const LUSHA_DONE_WITH_CANDIDATES =
  'Encontré candidato(s) en Lusha con email corporativo. Quedaron listos para revisión. No creé contactos finales: requieren tu aprobación.';

const LUSHA_DONE_NO_CANDIDATES =
  'Lusha ejecutó la búsqueda correctamente, pero los perfiles encontrados no pasaron los filtros de relevancia o consistencia con la empresa. No se crearon candidatos, no se sincronizó nada a HubSpot y no se revelaron teléfonos.';

const LUSHA_NOT_CONNECTED =
  'Lusha no está disponible o no tiene credenciales configuradas.\nNo se crearon candidatos.';

const LUSHA_DISABLED =
  'Lusha no está habilitado en este entorno. Usa Apollo para continuar.';

const LUSHA_PROVIDER_ERROR =
  'No fue posible completar la búsqueda con Lusha. El proveedor devolvió un error durante la búsqueda. Intenta nuevamente más tarde o revisa el estado de la integración.';

// ── Message minting helper ─────────────────────────────────────────────────────

type DraftMessage = { role: AgentChatRole; content: string; tone?: AgentChatTone };

function appendMessages(
  state: ContactEnrichmentChatState,
  drafts: DraftMessage[],
): Pick<ContactEnrichmentChatState, 'messages' | 'seq'> {
  let seq = state.seq;
  const added: AgentChatMessage[] = drafts.map((draft) => ({
    id: `cew-${seq++}`,
    role: draft.role,
    content: draft.content,
    tone: draft.tone,
  }));
  return { messages: [...state.messages, ...added], seq };
}

// ── Pure query classification + resolution planning ────────────────────────────

export type CompanyQueryKind = 'name' | 'domain' | 'hubspot_id' | 'personal_email' | 'company_page';

/** Correos de servicios personales: su dominio no dice de qué empresa es la persona. */
export const PERSONAL_EMAIL_DOMAINS: ReadonlySet<string> = new Set([
  'gmail.com', 'googlemail.com', 'hotmail.com', 'hotmail.es', 'outlook.com', 'outlook.es', 'live.com',
  'msn.com', 'yahoo.com', 'yahoo.es', 'ymail.com', 'icloud.com', 'me.com', 'aol.com', 'proton.me',
  'protonmail.com', 'gmx.com', 'zoho.com',
]);

const DOMAIN_RE = /^[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}$/;
const EMAIL_RE = /^[^\s@]+@([^\s@]+)$/;
const URL_RE = /^(?:https?:\/\/)?(?:www\.)?([^\s/?#:]+)(?::\d+)?(?:[/?#].*)?$/i;

/**
 * Lo escrito, leído como dominio cuando se puede: un correo de empresa
 * (`ana.gomez@acmelatam.co`) o un enlace (`https://www.acmelatam.co/`)
 * se buscan por su dominio (`acmelatam.co`). Antes el correo se buscaba como
 * NOMBRE de empresa y nunca aparecía (feedback 29-10).
 */
export function companyQueryDomain(query: string): { domain: string; personal: boolean } | null {
  const q = query.trim().toLowerCase();
  const email = EMAIL_RE.exec(q);
  if (email) {
    const domain = email[1].replace(/^www\./, '');
    return DOMAIN_RE.test(domain) ? { domain, personal: PERSONAL_EMAIL_DOMAINS.has(domain) } : null;
  }
  if (q.includes(' ')) return null;
  // «linkedin.com/company/cemaco»: el host es de la red, no de la empresa (feedback 19-11).
  if (parseCompanyPageUrl(q)) return null;
  const url = URL_RE.exec(q);
  const host = url?.[1]?.replace(/^www\./, '') ?? null;
  return host && DOMAIN_RE.test(host) ? { domain: host, personal: false } : null;
}

const HUBSPOT_ID_ONLY_RE = /^\d{6,}$/;
/** Enlace de HubSpot: `.../company/22069687728` o `.../record/0-2/22069687728`. */
const HUBSPOT_URL_ID_RE = /hubspot\.com\/.*?\/(?:company|0-2)\/(\d{6,})/i;
/** «id hubspot: 22069687728», «hubspot id 22069687728», «ID: 22069687728», «#22069687728». */
const HUBSPOT_LABELED_ID_RE = /(?:hubspot|\bid\b|#)[^\d\n]{0,15}?(\d{6,})\b/i;

/**
 * El ID de HubSpot escrito junto al nombre. Antes sólo se reconocía si el texto era
 * SOLO el número; «citibank Republica Dominicana - id hubspot:22069687728» se buscaba
 * entero como NOMBRE, no aparecía y terminaba como empresa manual sin dominio
 * (feedback líder 11-11).
 */
export function extractHubSpotCompanyId(query: string): string | null {
  const q = query.trim();
  if (HUBSPOT_ID_ONLY_RE.test(q)) return q;
  return HUBSPOT_URL_ID_RE.exec(q)?.[1] ?? HUBSPOT_LABELED_ID_RE.exec(q)?.[1] ?? null;
}

/** Lo escrito sin la parte del ID de HubSpot: sirve como nombre si el ID no aparece. */
export function companyNameWithoutHubSpotId(query: string): string {
  const id = extractHubSpotCompanyId(query);
  if (!id) return query.trim();
  if (HUBSPOT_URL_ID_RE.test(query)) return '';
  const at = query.indexOf(id);
  const before = query.slice(0, at).replace(/(?:hubspot|\bid\b|#|[\s:·\-–—|,(])+$/gi, '');
  return before.replace(/\s*(?:hubspot|\bid\b)\s*$/i, '').trim();
}

/** Sólo dígitos y separadores (coma, punto y coma, espacios, saltos de línea). */
const HUBSPOT_ID_LIST_RE = /^[\d\s,;]+$/;

export type CompanyQueryBatch = { kind: 'batch'; ids: string[] } | { kind: 'too_many'; count: number };

/**
 * Bryan 17-11 — ¿lo escrito en «Por empresa» es una LISTA de HubSpot IDs (2 o más)? Entonces no
 * se busca como una empresa: se ofrece «Buscarlas como lote». Antes «65498491,65498497» se
 * buscaba entero como NOMBRE de empresa. Un solo ID (o un ID con nombre o enlace) sigue el flujo
 * de una empresa como siempre.
 */
export function companyQueryBatch(query: string): CompanyQueryBatch | null {
  const q = query.trim();
  if (!HUBSPOT_ID_LIST_RE.test(q)) return null;
  const parsed = parseHubSpotIdBatchInput(q);
  if (parsed.ok) return parsed.ids.length >= 2 ? { kind: 'batch', ids: parsed.ids } : null;
  if (parsed.reason === 'too_many') return { kind: 'too_many', count: parsed.count };
  return null;
}

export function batchOfferMessage(count: number): string {
  return `Eso parece una lista de ${count} HubSpot IDs de empresa. Aquí busco una empresa a la vez, pero puedo buscarlas todas como lote, una por una.\n\nSi preferías otra cosa, escribe la empresa abajo.`;
}

export function batchTooManyMessage(count: number): string {
  return `Pegaste ${count} HubSpot IDs distintos. Como lote puedo buscar hasta ${HUBSPOT_ID_BATCH_MAX_IDS} empresas a la vez: divide la lista y pega hasta ${HUBSPOT_ID_BATCH_MAX_IDS}.`;
}

/** Lo que se ve en el chat en vez del enlace pegado (dato personal: no se repite). */
export const PERSON_LINK_USER_MESSAGE: Record<PersonLinkSource, string> = {
  linkedin: 'Perfil de LinkedIn enviado.',
  hubspot: 'Enlace de contacto de HubSpot enviado.',
};

export const PERSON_OFFER_BUTTON_LABEL = 'Buscar a esta persona';

const PERSON_LINK_WHAT: Record<PersonLinkSource, string> = {
  linkedin: 'Ese enlace es el perfil de LinkedIn de una persona, no de una empresa.',
  hubspot: 'Ese enlace es de un contacto de HubSpot, no de una empresa.',
};

/** Dueña 24-11 — se pegó el enlace de una persona donde se espera una empresa. */
export function personOfferMessage(canSearch: boolean, source: PersonLinkSource = 'linkedin'): string {
  const what = PERSON_LINK_WHAT[source];
  return canSearch
    ? `${what} Aquí busco los contactos de una empresa, pero puedo buscar a esta persona con «Un contacto por LinkedIn, correo o ID de HubSpot».\n\nSi preferías otra cosa, escribe la empresa abajo.`
    : `${what} Aquí busco los contactos de una empresa: escribe abajo el nombre, el dominio o el HubSpot ID de su empresa.`;
}

/**
 * ¿Lo escrito es el perfil de LinkedIn de una PERSONA (`/in/…`, también los formatos viejos
 * `/pub/` y de Sales Navigator)? Las páginas de empresa (`/company/…`) siguen siendo empresas.
 */
export function isPersonLinkedinProfile(query: string): boolean {
  const result = normalizeLinkedinProfileUrl(query);
  return result.ok || result.reason === 'unsupported_profile_format';
}

/**
 * ¿Lo escrito es el enlace de una PERSONA (perfil de LinkedIn o contacto de HubSpot)? Antes se
 * buscaba como empresa: «Rosario Gómez Yáñez» o el dominio «app.hubspot.com».
 */
export function personLinkSource(query: string): PersonLinkSource | null {
  if (isPersonLinkedinProfile(query)) return 'linkedin';
  if (isHubSpotContactUrl(query)) return 'hubspot';
  return null;
}

export function batchOfferButtonLabel(count: number): string {
  return `Buscarlas como lote (${count})`;
}

export function classifyCompanyQuery(query: string): CompanyQueryKind {
  const q = query.trim();
  if (extractHubSpotCompanyId(q)) return 'hubspot_id';
  if (parseCompanyPageUrl(q)) return 'company_page';
  const domain = companyQueryDomain(q);
  if (domain?.personal) return 'personal_email';
  if (domain) return 'domain';
  return 'name';
}

/**
 * Builds the resolver input from a free-text company query. Un enlace a la página de la
 * empresa en LinkedIn (u otra red) se busca por el NOMBRE que dice su ruta; si la ruta no
 * dice el nombre (ID numérico), no hay nada que buscar: `{}` y se piden los datos.
 */
export function buildResolveInput(query: string): Record<string, string> {
  const q = query.trim();
  const kind = classifyCompanyQuery(q);
  if (kind === 'hubspot_id') return { hubspotCompanyId: extractHubSpotCompanyId(q) ?? q };
  if (kind === 'company_page') {
    const page = parseCompanyPageUrl(q);
    const input: Record<string, string> = {};
    if (page?.nameGuess) input.companyName = page.nameGuess;
    if (page?.linkedinCompanyUrl) input.linkedinCompanyUrl = page.linkedinCompanyUrl;
    return input;
  }
  if (kind === 'domain') return { companyDomain: companyQueryDomain(q)?.domain ?? q };
  return { companyName: q };
}

/** El nombre de la empresa que se puede leer en lo escrito (para nombrar una empresa manual). */
export function companyNameFromQuery(query: string): string {
  const q = query.trim();
  const kind = classifyCompanyQuery(q);
  if (kind === 'company_page') return parseCompanyPageUrl(q)?.nameGuess ?? '';
  if (kind === 'hubspot_id') return companyNameWithoutHubSpotId(q);
  return kind === 'name' ? q : '';
}

/** Lo que el formulario «nombre, país y dominio» trae ya escrito, según lo que se buscó. */
export function extraDataPrefill(query: string): ExtraDataPrefill {
  const q = query.trim();
  const found = companyQueryDomain(q);
  return {
    name: companyNameFromQuery(q),
    domain: found && !found.personal ? found.domain : '',
  };
}

/** Los datos del formulario, como entrada de la búsqueda de empresa. */
export function buildExtraDataResolveInput(data: ExtraCompanyData): Record<string, string> {
  const input: Record<string, string> = {};
  const name = data.name.trim();
  const domain = companyQueryDomain(data.domain)?.domain ?? data.domain.trim();
  if (name) input.companyName = name;
  if (domain) input.companyDomain = domain;
  if (data.countryCode) input.companyCountryCode = data.countryCode;
  return input;
}

/** La empresa nueva (manual) armada con el formulario, cuando tampoco aparece con esos datos. */
export function manualCandidateFromExtraData(data: ExtraCompanyData): CompanyCandidate {
  // Un enlace de LinkedIn en «dominio» no es el dominio: aporta el nombre y el enlace.
  const page = parseCompanyPageUrl(data.domain);
  const domain = page ? undefined : companyQueryDomain(data.domain)?.domain ?? (data.domain.trim() || undefined);
  return {
    source: 'manual',
    name: data.name.trim() || page?.nameGuess || domain || 'Empresa sin nombre',
    ...(page?.linkedinCompanyUrl ? { linkedinUrl: page.linkedinCompanyUrl } : {}),
    domain,
    country: data.countryName || undefined,
    countryCode: data.countryCode || undefined,
    matchConfidence: 0.5,
  };
}

/**
 * Decides which action the wizard should dispatch given the resolver result.
 * Pure — fully unit-testable without any network call.
 */
export function planResolution(
  query: string,
  result: CompanyResolutionResult,
): ContactEnrichmentChatAction {
  const { candidates, singleMatch, selected, skippedHubSpot } = result;

  // Sin coincidencias, se piden nombre, país y dominio (ya precargados con lo que se
  // sepa) y se vuelve a buscar con ellos: antes un dominio o un ID sin coincidencia
  // pasaba directo a «empresa manual» con el texto escrito como nombre.
  if (candidates.length === 0) {
    return { type: 'RESOLVED_NONE_NEEDS_DATA', prefill: extraDataPrefill(query) };
  }

  if (singleMatch && selected) {
    return { type: 'RESOLVED_SINGLE', candidate: selected, skippedHubSpot };
  }

  return { type: 'RESOLVED_MULTIPLE', candidates, skippedHubSpot };
}

/**
 * Tras completar nombre, país y dominio: si con esos datos aparece, se elige como
 * siempre; si no, se prepara como empresa nueva con SU nombre (no con lo escrito).
 */
export function planExtraDataResolution(
  data: ExtraCompanyData,
  result: CompanyResolutionResult,
): ContactEnrichmentChatAction {
  const { candidates, singleMatch, selected, skippedHubSpot } = result;
  if (candidates.length === 0) {
    return { type: 'RESOLVED_MANUAL', candidate: manualCandidateFromExtraData(data), skippedHubSpot };
  }
  if (singleMatch && selected) return { type: 'RESOLVED_SINGLE', candidate: selected, skippedHubSpot };
  return { type: 'RESOLVED_MULTIPLE', candidates, skippedHubSpot };
}

// ── Initial state ──────────────────────────────────────────────────────────────

/** Abierta desde una empresa, lo único que falta saber: en qué países se busca (28-12). */
export function searchCountryQuestion(companyCountryName: string | null): string {
  return companyCountryName
    ? `Elige en qué países busco. Ya marqué ${companyCountryName}, el país de la empresa.`
    : 'Esta empresa no tiene país. Elige en cuáles busco, o busca en cualquiera.';
}

/** Lo que la persona «dijo» al confirmar, con el país de la búsqueda cuando se sabe. */
function confirmMessage(state: ContactEnrichmentChatState, countryName: string | null | undefined): string {
  if (state.autoSearch) return countryName ? `Buscar contactos en ${countryName}` : 'Buscar contactos';
  return countryName ? `Confirmar empresa · Buscar en ${countryName}` : 'Confirmar empresa';
}

export function createInitialContactEnrichmentChatState(
  initialCompany?: ContactEnrichmentInitialCompany,
): ContactEnrichmentChatState {
  const base: ContactEnrichmentChatState = {
    step: 'await_company',
    seq: 0,
    messages: [],
    query: '',
    candidates: [],
    selectedCandidate: null,
    skippedHubSpot: false,
    runResult: null,
    requestId: null,
    selectedProvider: 'apollo',
    apolloResult: null,
    lushaResult: null,
    automaticResult: null,
    errorMessage: null,
  };

  if (initialCompany) {
    const preloaded: CompanyCandidate = {
      source: 'sellup',
      name: initialCompany.name,
      domain: initialCompany.domain ?? undefined,
      country: initialCompany.country ?? undefined,
      countryCode: initialCompany.countryCode ?? undefined,
      sellupAccountId: initialCompany.sellupAccountId,
      hubspotCompanyId: initialCompany.hubspotCompanyId ?? undefined,
      matchConfidence: 1,
    };
    // Al montar, el asistente mira si ya hay una búsqueda en curso; si no, pregunta los países.
    return {
      ...base,
      step: 'creating_run',
      autoSearch: true,
      selectedCandidate: preloaded,
      candidates: [preloaded],
      query: initialCompany.name,
      selectedProvider: 'apollo',
      lushaResult: null,
      ...appendMessages(base, [{ role: 'assistant', content: preloadedSearchIntro(initialCompany.name) }]),
    };
  }

  return {
    ...base,
    ...appendMessages(base, [{ role: 'assistant', content: GREETING }]),
  };
}

// ── Automatic routing result message (backlog A3/A6) ──────────────────────────

/** "Fuente Lusha falló." / "Fuentes Apollo y Lusha fallaron." — '' when none failed. */
function failedSourcesNote(failed: readonly string[] | undefined): string {
  if (!failed || failed.length === 0) return '';
  if (failed.length === 1) return ` Fuente ${failed[0]} falló.`;
  return ` Fuentes ${failed.slice(0, -1).join(', ')} y ${failed.at(-1)} fallaron.`;
}

/*
 * Mensaje final de la búsqueda automática (AGENT2A-COMPANY-SEARCH-COUNTS, Bryan 29-10):
 *
 *  • bandera apagada                 → aviso de búsqueda desactivada (warning)
 *  • bloqueada antes de buscar       → aviso de que no se pudo completar (warning)
 *  • hay algo (nuevo o de antes)     → tres líneas: HubSpot (tenía / traje / a dónde fueron),
 *                                      otras fuentes y «Por revisar» de búsquedas anteriores
 *  • nada de nada                    → «No se encontraron contactos.» con el porqué (warning)
 *
 * Una fuente sólo se nombra como fallida al final, cuando falló.
 */

/** «14 de octubre» — fecha corta para el chat. */
function shortDate(iso: string): string {
  return formatInAppZone(iso, { day: 'numeric', month: 'long' }, 'es-CO', iso.slice(0, 10));
}

const SITE_ZERO_COPY: Record<string, string> = {
  site_unreachable: 'El sitio web de la empresa no respondió.',
  site_no_text: 'El sitio web no tiene texto legible (está armado sólo con JavaScript).',
  no_domain: 'No hay dominio para leer el sitio web de la empresa.',
  budget_blocked: 'No leí el sitio web: no queda presupuesto de IA.',
};

/**
 * AGENT2-AUDIT-FIXES-1 — por qué una búsqueda quedó en cero y qué puede hacer el vendedor.
 * Antes el chat decía sólo «No se encontraron contactos.» y el vendedor repetía la búsqueda
 * (Tostadas Charras 14 veces, Papa Johns 10). Devuelve '' cuando no hay nada que explicar.
 */
export function explainZeroResult(d: AutomaticRoutingUiDiagnosis | undefined): string {
  if (!d) return '';
  const why: string[] = [];
  let next = '';

  if (d.apolloSkipped) {
    why.push('Faltan el dominio y el nombre de la empresa para buscar en Apollo.');
    next = 'Agrega el dominio de la empresa y vuelve a buscar.';
  } else if (d.apolloOrganization === 'not_found') {
    why.push('Apollo no reconoce esta empresa ni por su dominio ni por su nombre.');
    next = 'Revisa que el dominio de la ficha sea el sitio real de la empresa.';
  } else if (d.apolloPeopleFound === 0) {
    why.push(
      d.apolloOrganization === 'found_by_name'
        ? 'Apollo sólo encontró la empresa por el nombre y no tiene personas registradas en ella.'
        : 'Apollo no tiene personas registradas en esta empresa.',
    );
    if (d.apolloOrganization === 'found_by_name') next = 'Si el dominio de la ficha está mal, corrígelo y vuelve a buscar.';
  } else if (d.apolloPeopleFound !== null && d.apolloPeopleFound > 0) {
    const found = d.apolloPeopleFound === 1 ? '1 persona' : `${d.apolloPeopleFound} personas`;
    why.push(
      d.apolloAlreadyKnown > 0
        ? `Apollo trajo ${found}: ${d.apolloAlreadyKnown} ya ${d.apolloAlreadyKnown === 1 ? 'era contacto' : 'eran contactos'} y el resto no era de RR. HH., formación o dirección, o no tenía datos de contacto.`
        : `Apollo trajo ${found}, pero ninguna es de RR. HH., formación o dirección con datos de contacto.`,
    );
  }

  const site = SITE_ZERO_COPY[d.freeStages.companySite];
  if (site) why.push(site);

  if (d.lushaRecentZeroAt) {
    why.push(`No volví a gastar Lusha: el ${shortDate(d.lushaRecentZeroAt)} ya buscó en esta empresa sin resultados.`);
  } else if (d.lushaRan) {
    why.push('Lusha tampoco encontró a nadie nuevo.');
  }

  if (why.length === 0) return '';
  return `\n\n${why.join(' ')}${next ? `\n\n${next}` : ''}`;
}

/**
 * AGENT2-HUBSPOT-FIRST-WHY-ZERO-1 — por qué no se usó ningún contacto de HubSpot cuando la
 * empresa sí tiene contactos ahí (Grupo LALA 21-10: ~100 en HubSpot, 0 usados). '' si no aplica.
 */
export function explainHubSpotFirstZero(d: AutomaticRoutingUiDiagnosis | undefined): string {
  const hs = d?.hubspotFirst;
  if (!hs || hs.hubspotContacts === 0) return '';
  const parts: string[] = [];
  const plural = (n: number, one: string, many: string) => (n === 1 ? one : many);
  if (hs.otherSeller > 0) parts.push(`${hs.otherSeller} ${plural(hs.otherSeller, 'es', 'son')} de otro vendedor`);
  const unverified = hs.ownerUnverified ?? 0;
  if (unverified > 0)
    parts.push(`${unverified} ${plural(unverified, 'tiene', 'tienen')} un dueño que no pude verificar si sigue activo`);
  if (hs.notRelevant > 0)
    parts.push(`${hs.notRelevant} no ${plural(hs.notRelevant, 'es', 'son')} de RR. HH., formación o dirección`);
  if (hs.knownInSellUp > 0) parts.push(`${hs.knownInSellUp} ya ${plural(hs.knownInSellUp, 'está', 'están')} en SellUp`);
  if (hs.noName > 0) parts.push(`${hs.noName} no ${plural(hs.noName, 'tiene', 'tienen')} nombre`);
  const total = hs.hubspotContacts === 1 ? '1 contacto' : `${hs.hubspotContacts} contactos`;
  const detail = parts.length > 0 ? `: ${parts.slice(0, -1).join(', ')}${parts.length > 1 ? ' y ' : ''}${parts.at(-1)}` : '';
  return `\n\nHubSpot tiene ${total} de esta empresa y no usé ninguno${detail}.`;
}

/** «a, b y c». */
function joinParts(parts: readonly string[]): string {
  if (parts.length <= 1) return parts.join('');
  return `${parts.slice(0, -1).join(', ')} y ${parts.at(-1)}`;
}

/** Por qué no se trajeron los demás, corto: «3 de otro vendedor», «2 ya en SellUp»… */
function hubspotSkippedParts(hs: NonNullable<AutomaticRoutingUiDiagnosis['hubspotFirst']>): string[] {
  // Los que ya estaban en «Por revisar» no se nombran aquí: van en la línea de búsquedas anteriores.
  const parts: string[] = [];
  const unverified = hs.ownerUnverified ?? 0;
  if (hs.knownInSellUp > 0) parts.push(`${hs.knownInSellUp} ya en SellUp`);
  if (hs.otherSeller > 0) parts.push(`${hs.otherSeller} de otro vendedor`);
  if (unverified > 0) parts.push(`${unverified} con dueño sin verificar`);
  if (hs.notRelevant > 0) parts.push(`${hs.notRelevant} de otras áreas`);
  if (hs.noName > 0) parts.push(`${hs.noName} sin nombre`);
  return parts;
}

/**
 * AGENT2A-COMPANY-SEARCH-COUNTS — la línea de HubSpot, corta (Bryan 29-10, «aprobados» 04-11):
 * «De HubSpot: 2 aprobados (completos), 3 por aprobar y 3 de otro vendedor.»
 * null cuando no hay nada que decir de HubSpot.
 */
function hubspotSummaryLine(result: AutomaticRoutingUiResult, s: ContactSearchSummary): string | null {
  const stage = result.diagnosis?.freeStages?.hubspotFirst;
  const hs = result.diagnosis?.hubspotFirst ?? null;
  const parts: string[] = [];
  if (s.hubspotToContacts > 0)
    parts.push(`${s.hubspotToContacts} ${s.hubspotToContacts === 1 ? 'aprobado' : 'aprobados'} (${s.hubspotToContacts === 1 ? 'completo' : 'completos'})`);
  if (s.hubspotToReview > 0) parts.push(`${s.hubspotToReview} por aprobar`);
  if (!hs) {
    if (parts.length > 0) return `De HubSpot: ${joinParts(parts)}.`;
    if (stage === 'no_hubspot_company') return 'De HubSpot: la empresa no está vinculada a HubSpot.';
    if (stage === 'hubspot_unavailable' || stage === 'error') return 'De HubSpot: no pude leerlo esta vez.';
    return null;
  }
  if (hs.hubspotContacts === 0) return 'De HubSpot: no tiene contactos de esta empresa.';
  const skipped = hubspotSkippedParts(hs);
  if (parts.length === 0) {
    return `De HubSpot: ninguno nuevo${skipped.length > 0 ? ` (${joinParts(skipped)})` : ''}.`;
  }
  return `De HubSpot: ${joinParts([...parts, ...skipped])}.`;
}

/** La línea de las otras fuentes: Apollo, Lusha, lo que SellUp ya conocía y el sitio web. */
function otherSourcesLine(s: ContactSearchSummary): string {
  if (s.otherSources === 0) return 'De otras fuentes: no encontré contactos nuevos.';
  const parts: string[] = [];
  if (s.apollo > 0) parts.push(`${s.apollo} de Apollo`);
  if (s.lusha > 0) parts.push(`${s.lusha} de Lusha`);
  if (s.contactBank > 0) parts.push(`${s.contactBank} que SellUp ya conocía de otra ficha`);
  if (s.companySite > 0) parts.push(`${s.companySite} del sitio web, sin correo`);
  const detail = parts.length <= 1 ? parts.join('') : `${parts.slice(0, -1).join(', ')} y ${parts.at(-1)}`;
  return `De otras fuentes: ${contactsCountLabel(s.otherSources)} ${s.otherSources === 1 ? 'nuevo' : 'nuevos'} por aprobar (${detail}).`;
}

/** Lo de antes que esta búsqueda aprobó: candidatos de HubSpot que ya estaban completos. */
function earlierApprovedLine(s: ContactSearchSummary): string | null {
  if (s.earlierToContacts === 0) return null;
  return `De búsquedas anteriores: aprobé ${contactsCountLabel(s.earlierToContacts)} de HubSpot que ya ${s.earlierToContacts === 1 ? 'estaba completo' : 'estaban completos'}.`;
}

/**
 * CONTACT-CURRENT-EMPLOYMENT-SWEEP-1 (Colineal 25-11) — los que ya trabajan en otra empresa no se
 * mezclan con los demás en «Por revisar»: quedan en «Ya no están en la empresa».
 */
export function leftCompanyLine(result: Pick<AutomaticRoutingUiResult, 'contactsNoLongerAtCompany'>): string | null {
  const n = result.contactsNoLongerAtCompany ?? 0;
  if (!Number.isFinite(n) || n <= 0) return null;
  return `${n === 1 ? '1 ya no está' : `${n} ya no están`} en la empresa (lo comprobé con Apollo o la web): ${n === 1 ? 'queda' : 'quedan'} aparte, en «Ya no están en la empresa» de «Por revisar».`;
}

/** Título del cero: con pendientes de antes, dice primero que ya hay contactos por aprobar. */
function zeroResultHeadline(previousPending: number): string {
  if (previousPending <= 0) return 'No se encontraron contactos nuevos.';
  return `Ya tienes ${contactsCountLabel(previousPending)} de esta empresa por aprobar en «Por revisar», de búsquedas anteriores. Esta búsqueda no encontró otros nuevos.`;
}

export function buildAutomaticRoutingMessage(
  result: AutomaticRoutingUiResult,
): { content: string; tone?: AgentChatTone } {
  if (!result.automaticRoutingEnabled) {
    return { content: AUTOMATIC_ROUTING_DISABLED, tone: 'warning' };
  }

  const apollo = result.providerCandidatesCreated?.apollo ?? null;
  const lusha = result.providerCandidatesCreated?.lusha ?? null;
  const free =
    (result.hubspotFirstCandidates ?? 0) + (result.contactBankCandidates ?? 0) + (result.companySiteCandidates ?? 0);
  if (result.attempt1AttemptId == null || (apollo === null && lusha === null && free === 0)) {
    return { content: AUTOMATIC_BLOCKED, tone: 'warning' };
  }

  const failed = failedSourcesNote(result.failedProviders);
  const s = summarizeContactSearch(result);

  // Bryan 04-11: primero las dos líneas de siempre (aprobados | nuevos · por aprobar | …), aunque
  // sean cero, para que se vea lo que ya se hizo en la empresa; debajo, el detalle por fuente.
  const counts = contactCountLines(contactCountsFromSummary(s))
    .map((line) => `• ${line}`)
    .join('\n');
  const fresh = s.newForReview + s.hubspotToContacts;

  // Nada nuevo ni aprobado ahora: un cero explicado, como siempre. Si ya hay contactos esperando
  // de búsquedas anteriores, eso va primero (Citigroup 01-12: «No se encontraron contactos nuevos»
  // se leía como «no hay contactos» y los 20 por aprobar quedaban escondidos debajo).
  if (fresh === 0 && s.earlierToContacts === 0) {
    return {
      content: `${zeroResultHeadline(s.previousPending)}\n\n${counts}${failed ? `\n\n${failed.trim()}` : ''}${explainHubSpotFirstZero(result.diagnosis)}${explainZeroResult(result.diagnosis)}`,
      tone: s.approvedTotal + s.previousPending > 0 ? undefined : 'warning',
    };
  }

  // AGENT2A-COMPANY-SEARCH-COUNTS (Bryan 29-10): el detalle separa HubSpot y las otras fuentes.
  const detail = [hubspotSummaryLine(result, s), otherSourcesLine(s), earlierApprovedLine(s), leftCompanyLine(result)].filter(
    (line): line is string => !!line,
  );
  const header = fresh > 0 ? 'Terminé la búsqueda:' : 'Esta búsqueda no trajo contactos nuevos:';
  const why = fresh === 0 ? explainZeroResult(result.diagnosis) : '';
  return {
    content: `${header}\n\n${counts}\n\nDetalle de esta búsqueda:\n${detail.map((line) => `• ${line}`).join('\n')}${failed ? `\n\n${failed.trim()}` : ''}${why}`,
  };
}

/**
 * ¿Se puede escribir? Al empezar, y también cuando la búsqueda ya terminó (con o sin
 * contactos) o algo falló: antes la caja se apagaba y había que reiniciar (Bryan 04-11).
 * Antes de buscar sigue apagada: lo que toca es «Buscar contactos con IA».
 */
export function isComposerUnlocked(
  state: Pick<ContactEnrichmentChatState, 'step' | 'automaticResult' | 'searchElsewhere'>,
): boolean {
  if (state.step === 'await_company') return true;
  if (state.step === 'error') return true;
  // Bryan 17-11: con la oferta de lote a la vista se puede escribir otra empresa.
  if (state.step === 'offer_batch') return true;
  if (state.step === 'offer_person') return true;
  return state.step === 'done' && (state.automaticResult !== null || state.searchElsewhere === true);
}

/**
 * Bryan 01-12 — ¿qué ofrece el final de una búsqueda de UNA empresa? Sólo si quedó algo por
 * revisar (nuevo o de búsquedas anteriores): «Revisar en empresa» (con la empresa de SellUp) y
 * «Ver en Por revisar». `null` si no hay nada que revisar.
 */
export function contactSearchReviewTarget(
  result: AutomaticRoutingUiResult,
  sellupAccountId: string | null | undefined,
): { accountId: string | null } | null {
  if (!result.automaticRoutingEnabled) return null;
  if (summarizeContactSearch(result).totalForReview <= 0) return null;
  return { accountId: sellupAccountId ?? null };
}

// ── Reducer ─────────────────────────────────────────────────────────────────────

export function contactEnrichmentChatReducer(
  state: ContactEnrichmentChatState,
  action: ContactEnrichmentChatAction,
): ContactEnrichmentChatState {
  switch (action.type) {
    case 'SUBMIT_QUERY': {
      const query = action.query.trim();
      if (!query) return state;
      return {
        ...state,
        step: 'resolving',
        query,
        errorMessage: null,
        ...appendMessages(state, [{ role: 'user', content: query }]),
      };
    }

    case 'RESOLVED_NONE_NEEDS_DATA': {
      const personal = classifyCompanyQuery(state.query) === 'personal_email';
      return {
        ...state,
        step: 'needs_extra_data',
        candidates: [],
        selectedCandidate: null,
        extraDataPrefill: action.prefill,
        ...appendMessages(state, [{ role: 'assistant', content: personal ? NEEDS_DATA_PERSONAL_EMAIL : NEEDS_DATA }]),
      };
    }

    case 'RESOLVED_MANUAL': {
      const drafts: DraftMessage[] = [];
      if (action.skippedHubSpot) {
        drafts.push({ role: 'system', content: SKIPPED_HUBSPOT_NOTE, tone: 'warning' });
      }
      drafts.push({ role: 'assistant', content: MANUAL_PREPARED });
      return {
        ...state,
        step: 'confirming',
        candidates: [],
        selectedCandidate: action.candidate,
        skippedHubSpot: action.skippedHubSpot,
        ...appendMessages(state, drafts),
      };
    }

    case 'RESOLVED_SINGLE': {
      const drafts: DraftMessage[] = [];
      if (action.skippedHubSpot) {
        drafts.push({ role: 'system', content: SKIPPED_HUBSPOT_NOTE, tone: 'warning' });
      }
      drafts.push({ role: 'assistant', content: SINGLE_MATCH });
      return {
        ...state,
        step: 'confirming',
        candidates: [action.candidate],
        selectedCandidate: action.candidate,
        skippedHubSpot: action.skippedHubSpot,
        ...appendMessages(state, drafts),
      };
    }

    case 'RESOLVED_MULTIPLE': {
      const drafts: DraftMessage[] = [];
      if (action.skippedHubSpot) {
        drafts.push({ role: 'system', content: SKIPPED_HUBSPOT_NOTE, tone: 'warning' });
      }
      drafts.push({ role: 'assistant', content: MULTIPLE_MATCHES });
      return {
        ...state,
        step: 'selecting_company',
        candidates: action.candidates,
        selectedCandidate: null,
        skippedHubSpot: action.skippedHubSpot,
        ...appendMessages(state, drafts),
      };
    }

    case 'OFFER_BATCH': {
      const query = action.query.trim();
      return {
        ...state,
        step: 'offer_batch',
        query,
        errorMessage: null,
        batchOffer: { raw: action.query, ids: action.ids },
        ...appendMessages(state, [
          { role: 'user', content: query },
          { role: 'assistant', content: batchOfferMessage(action.ids.length) },
        ]),
      };
    }

    case 'BATCH_TOO_MANY': {
      const query = action.query.trim();
      return {
        ...state,
        step: 'offer_batch',
        query,
        errorMessage: null,
        batchOffer: null,
        ...appendMessages(state, [
          { role: 'user', content: query },
          { role: 'assistant', content: batchTooManyMessage(action.count), tone: 'warning' },
        ]),
      };
    }

    case 'OFFER_PERSON': {
      return {
        ...state,
        step: 'offer_person',
        query: '',
        errorMessage: null,
        personOffer: { raw: action.query, canSearch: action.canSearch, source: action.source },
        ...appendMessages(state, [
          { role: 'user', content: PERSON_LINK_USER_MESSAGE[action.source] },
          {
            role: 'assistant',
            content: personOfferMessage(action.canSearch, action.source),
            tone: action.canSearch ? undefined : 'warning',
          },
        ]),
      };
    }

    case 'RESOLVE_FAILED': {
      return {
        ...state,
        step: 'error',
        errorMessage: action.message,
        ...appendMessages(state, [{ role: 'system', content: action.message, tone: 'error' }]),
      };
    }

    case 'SELECT_CANDIDATE': {
      return {
        ...state,
        step: 'confirming',
        selectedCandidate: action.candidate,
        ...appendMessages(state, [
          { role: 'user', content: action.candidate.name },
          { role: 'assistant', content: SELECTED_CONFIRM },
        ]),
      };
    }

    case 'SUBMIT_EXTRA_DATA': {
      // Se vuelve a buscar con los datos completos; el resultado llega como RESOLVED_*.
      const { data } = action;
      const parts: string[] = [];
      if (data.name.trim()) parts.push(data.name.trim());
      if (data.countryName) parts.push(data.countryName);
      if (data.domain.trim()) parts.push(data.domain.trim());
      return {
        ...state,
        step: 'resolving',
        candidates: [],
        selectedCandidate: null,
        errorMessage: null,
        ...appendMessages(state, [{ role: 'user', content: parts.join(' · ') || 'Sin datos adicionales' }]),
      };
    }

    case 'CONFIRM': {
      if (!state.selectedCandidate) return state;
      return {
        ...state,
        step: 'creating_run',
        errorMessage: null,
        ...appendMessages(state, [{ role: 'user', content: confirmMessage(state, action.countryName) }]),
      };
    }

    case 'ASK_SEARCH_COUNTRY': {
      if (!state.selectedCandidate) return state;
      return {
        ...state,
        step: 'confirming',
        ...appendMessages(state, [
          { role: 'assistant', content: searchCountryQuestion(searchCountryNames(companySearchCountryCodes(state.selectedCandidate.countryCode))) },
        ]),
      };
    }

    case 'RUN_SUCCEEDED': {
      return {
        ...state,
        step: 'done',
        runResult: action.result,
        ...appendMessages(state, [{ role: 'assistant', content: RUN_DONE }]),
      };
    }

    case 'REQUEST_CREATED': {
      // Con búsqueda directa no hay «Cuando quieras, busco»: la búsqueda arranca enseguida.
      if (state.autoSearch) return { ...state, step: 'done', requestId: action.requestId };
      return {
        ...state,
        step: 'done',
        requestId: action.requestId,
        ...appendMessages(state, [{ role: 'assistant', content: REQUEST_DONE }]),
      };
    }

    case 'RUN_FAILED': {
      return {
        ...state,
        step: 'error',
        errorMessage: action.message,
        ...appendMessages(state, [{ role: 'system', content: action.message, tone: 'error' }]),
      };
    }

    case 'APOLLO_START': {
      if (state.step !== 'done') return state;
      return {
        ...state,
        step: 'searching_apollo',
        errorMessage: null,
        ...appendMessages(state, [
          { role: 'user', content: 'Buscar contactos ahora' },
          { role: 'assistant', content: APOLLO_SEARCHING },
        ]),
      };
    }

    case 'APOLLO_SUCCEEDED': {
      const created = action.result.candidatesCreated;
      const content =
        created > 0
          ? APOLLO_DONE_WITH_CANDIDATES
          : action.result.noActionableContactsFound
            ? APOLLO_DONE_NO_ACTIONABLE
            : action.result.noReviewableContactsFound
              ? APOLLO_DONE_FILTERED
              : APOLLO_DONE_NO_CANDIDATES;
      return {
        ...state,
        step: 'done',
        apolloResult: action.result,
        ...(action.runResult ? { runResult: action.runResult } : {}),
        ...appendMessages(state, [{ role: 'assistant', content }]),
      };
    }

    case 'APOLLO_FAILED': {
      const reason = action.result.providerStatus === 'skipped' ? APOLLO_SKIPPED : APOLLO_NOT_CONNECTED;
      return {
        ...state,
        step: 'done',
        apolloResult: action.result,
        ...(action.runResult ? { runResult: action.runResult } : {}),
        ...appendMessages(state, [{ role: 'system', content: reason, tone: 'warning' }]),
      };
    }

    case 'SELECT_PROVIDER': {
      if (state.step !== 'done') return state;
      return { ...state, selectedProvider: action.provider };
    }

    case 'LUSHA_START': {
      if (state.step !== 'done') return state;
      return {
        ...state,
        step: 'searching_lusha',
        errorMessage: null,
        ...appendMessages(state, [
          { role: 'user', content: 'Buscar contactos con Lusha' },
          { role: 'assistant', content: LUSHA_SEARCHING },
        ]),
      };
    }

    case 'LUSHA_SUCCEEDED': {
      const created = action.result.candidatesCreated;
      const content = created > 0 ? LUSHA_DONE_WITH_CANDIDATES : LUSHA_DONE_NO_CANDIDATES;
      return {
        ...state,
        step: 'done',
        lushaResult: action.result,
        ...(action.runResult ? { runResult: action.runResult } : {}),
        ...appendMessages(state, [{ role: 'assistant', content }]),
      };
    }

    case 'LUSHA_FAILED': {
      // Only 'disabled'/'missing_api_key' are genuine credentials/availability
      // failures. Every other real-failure status (provider_error, not_found,
      // invalid_account, invalid_run_status, not_implemented, generic error)
      // falls back to the provider-error copy — never to the "sin
      // credenciales" message, which would misreport an unrelated failure as
      // a credentials problem (Hito 17B.4X.7C.3D).
      const reason =
        action.result.status === 'disabled' ? LUSHA_DISABLED
          : action.result.status === 'missing_api_key' ? LUSHA_NOT_CONNECTED
            : LUSHA_PROVIDER_ERROR;
      return {
        ...state,
        step: 'done',
        lushaResult: action.result,
        ...(action.runResult ? { runResult: action.runResult } : {}),
        ...appendMessages(state, [{ role: 'system', content: reason, tone: 'warning' }]),
      };
    }

    case 'AUTOMATIC_ROUTING_START': {
      if (state.step !== 'done') return state;
      return {
        ...state,
        step: 'searching_contacts',
        errorMessage: null,
        // Bryan 01-12: con búsqueda directa nadie pulsó «Buscar contactos con IA».
        ...appendMessages(
          state,
          state.autoSearch
            ? [{ role: 'assistant', content: AUTOMATIC_SEARCHING }]
            : [
                { role: 'user', content: 'Buscar contactos con IA' },
                { role: 'assistant', content: AUTOMATIC_SEARCHING },
              ],
        ),
      };
    }

    case 'ATTACH_RUNNING_SEARCH': {
      return {
        ...state,
        step: 'searching_contacts',
        requestId: action.requestId,
        errorMessage: null,
        ...appendMessages(state, [{ role: 'assistant', content: SEARCH_ALREADY_RUNNING }]),
      };
    }

    case 'SEARCH_RUNNING_ELSEWHERE': {
      return {
        ...state,
        step: 'done',
        searchElsewhere: true,
        errorMessage: null,
        reviewTarget: { accountId: state.selectedCandidate?.sellupAccountId ?? null },
        ...appendMessages(state, [{ role: 'assistant', content: SEARCH_RUNNING_ELSEWHERE }]),
      };
    }

    case 'AUTOMATIC_ROUTING_SETTLED': {
      const { content, tone } = buildAutomaticRoutingMessage(action.result);
      const reviewTarget = contactSearchReviewTarget(action.result, state.selectedCandidate?.sellupAccountId);
      // Con botones de revisar, «Escribe otra empresa…» va debajo de ellos (lo pinta el asistente).
      return {
        ...state,
        step: 'done',
        automaticResult: action.result,
        reviewTarget,
        ...appendMessages(state, [
          { role: 'assistant', content: reviewTarget ? content : `${content}\n\n${NEXT_COMPANY_HINT}`, tone },
        ]),
      };
    }

    case 'NEXT_COMPANY': {
      // Bryan 04-11: otra empresa en la MISMA conversación. Se limpia lo de la empresa
      // anterior y se conservan los mensajes (y su numeración).
      return {
        ...createInitialContactEnrichmentChatState(),
        messages: state.messages,
        seq: state.seq,
      };
    }

    case 'RESET': {
      return createInitialContactEnrichmentChatState();
    }

    default:
      return state;
  }
}
