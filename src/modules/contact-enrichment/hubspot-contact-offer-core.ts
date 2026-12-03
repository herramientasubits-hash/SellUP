// Agente 2A — ¿Se le puede ofrecer a este usuario un contacto de HubSpot en la búsqueda puntual?
// Núcleo puro. AGENT2A-HUBSPOT-CONTACT-OFFER-ACCOUNT-OWNER (QA en Prod 02-12, Anto Yannone · BAT).
//
// Qué pasaba: la búsqueda por LinkedIn ofrecía «Traer de HubSpot» y, al pulsarlo, la regla de
// dueño de «Primero HubSpot» lo frenaba («es de otro vendedor») sin dar salida. Además esa regla
// sólo miraba a quien busca: la responsable de la empresa en SellUp (p. ej. Tefy con BAT
// Colombia) no podía traer los contactos de SU empresa si en HubSpot los tenía otra persona,
// aunque desde la ficha («Contactos en HubSpot») sí podía.
//
// Regla:
//   1. sin dueño en HubSpot ⇒ se ofrece;
//   2. alguna de las empresas asociadas al contacto (la principal primero; en HubSpot un
//      contacto puede estar en varias — dueña 02-12, caso BAT) ya es una ficha de SellUp que
//      el usuario puede tocar (suya o de su equipo) ⇒ se ofrece, como en «Contactos en
//      HubSpot» de la ficha;
//   3. si no ⇒ la regla de siempre de «Primero HubSpot» (dueño = quien busca, o = responsable de
//      la ficha, o dueño inactivo/del pool), ahora con la ficha para que cuente su responsable.
// Cualquier fallo al decidir ⇒ NO se ofrece (falla cerrado, como la regla original).

export interface HubSpotContactOwnerFacts {
  ownerId: string | null;
  associatedCompanyId: string | null;
  /** Todas las empresas asociadas en HubSpot, la principal primero (si se leyeron). */
  associatedCompanyIds?: readonly string[] | null;
}

/** Empresas asociadas a revisar, la principal primero y sin repetir. */
export function hubspotContactCompanyIds(contact: Pick<HubSpotContactOwnerFacts, 'associatedCompanyId' | 'associatedCompanyIds'>): string[] {
  const ids: string[] = [];
  for (const raw of [contact.associatedCompanyId, ...(contact.associatedCompanyIds ?? [])]) {
    const id = raw?.trim();
    if (id && !ids.includes(id)) ids.push(id);
  }
  return ids;
}

/** Ficha de SellUp de una de sus empresas en HubSpot, y si el usuario la puede tocar. */
export interface HubSpotCompanyInSellUp {
  hubspotCompanyId: string;
  accountId: string;
  inScope: boolean;
}

/**
 * Recorre sus empresas en HubSpot (la principal primero) y devuelve las que ya son fichas de
 * SellUp, marcando si el usuario las puede tocar. Se detiene en la primera que sí.
 */
export async function findHubSpotContactCompaniesInSellUp(
  contact: Pick<HubSpotContactOwnerFacts, 'associatedCompanyId' | 'associatedCompanyIds'>,
  deps: Pick<HubSpotContactOfferDeps, 'findAccountIdByHubSpotCompanyId' | 'canActOnAccount'>,
): Promise<HubSpotCompanyInSellUp[]> {
  const found: HubSpotCompanyInSellUp[] = [];
  for (const hubspotCompanyId of hubspotContactCompanyIds(contact)) {
    const accountId = await deps.findAccountIdByHubSpotCompanyId(hubspotCompanyId);
    if (!accountId) continue;
    const inScope = await deps.canActOnAccount(accountId);
    found.push({ hubspotCompanyId, accountId, inScope });
    if (inScope) break;
  }
  return found;
}

/**
 * La empresa de HubSpot con la que conviene crear el candidato: la primera asociada que ya es
 * ficha del usuario o de su equipo; si ninguna, la principal (como antes). Nunca lanza: ante un
 * fallo, la principal.
 */
export async function pickHubSpotCompanyForCandidate(
  contact: Pick<HubSpotContactOwnerFacts, 'associatedCompanyId' | 'associatedCompanyIds'>,
  deps: Pick<HubSpotContactOfferDeps, 'findAccountIdByHubSpotCompanyId' | 'canActOnAccount'>,
): Promise<string | null> {
  const primary = contact.associatedCompanyId?.trim() || null;
  try {
    const mine = (await findHubSpotContactCompaniesInSellUp(contact, deps)).find((c) => c.inScope);
    return mine?.hubspotCompanyId ?? primary;
  } catch {
    return primary;
  }
}

export interface HubSpotContactOfferDeps {
  /** La ficha de SellUp vinculada a esa empresa de HubSpot (por su ID), o null. */
  findAccountIdByHubSpotCompanyId: (hubspotCompanyId: string) => Promise<string | null>;
  /** ¿La ficha es del usuario o de su equipo (alcance comercial)? */
  canActOnAccount: (accountId: string) => Promise<boolean>;
  /** Regla de dueño de «Primero HubSpot» (`accountId` suma al responsable de la ficha). */
  isOfferableByOwnerRule: (ownerId: string, accountId: string | null) => Promise<boolean>;
}

export async function isHubSpotContactOfferableForUser(
  contact: HubSpotContactOwnerFacts,
  deps: HubSpotContactOfferDeps,
): Promise<boolean> {
  const ownerId = contact.ownerId?.trim() || null;
  if (!ownerId) return true;
  try {
    const companies = await findHubSpotContactCompaniesInSellUp(contact, deps);
    if (companies.some((c) => c.inScope)) return true;
    // Regla de siempre, con la primera ficha encontrada para que cuente su responsable.
    return await deps.isOfferableByOwnerRule(ownerId, companies[0]?.accountId ?? null);
  } catch {
    return false;
  }
}

/** La salida que se le da al vendedor cuando el contacto es de otro vendedor en HubSpot. */
export const HUBSPOT_OTHER_SELLER_WAY_OUT =
  'Si la empresa es tuya o de tu equipo, ábrela en Empresas y apruébalo desde «Contactos en HubSpot», en la pestaña Contactos. Si no, pídeselo a quien la tiene.';
