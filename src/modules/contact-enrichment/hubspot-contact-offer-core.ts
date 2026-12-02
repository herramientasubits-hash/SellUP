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
//   2. la empresa asociada al contacto ya es una ficha de SellUp que el usuario puede tocar
//      (suya o de su equipo) ⇒ se ofrece, como en «Contactos en HubSpot» de la ficha;
//   3. si no ⇒ la regla de siempre de «Primero HubSpot» (dueño = quien busca, o = responsable de
//      la ficha, o dueño inactivo/del pool), ahora con la ficha para que cuente su responsable.
// Cualquier fallo al decidir ⇒ NO se ofrece (falla cerrado, como la regla original).

export interface HubSpotContactOwnerFacts {
  ownerId: string | null;
  associatedCompanyId: string | null;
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
    const companyId = contact.associatedCompanyId?.trim() || null;
    const accountId = companyId ? await deps.findAccountIdByHubSpotCompanyId(companyId) : null;
    if (accountId && (await deps.canActOnAccount(accountId))) return true;
    return await deps.isOfferableByOwnerRule(ownerId, accountId);
  } catch {
    return false;
  }
}

/** La salida que se le da al vendedor cuando el contacto es de otro vendedor en HubSpot. */
export const HUBSPOT_OTHER_SELLER_WAY_OUT =
  'Si la empresa es tuya o de tu equipo, ábrela en Empresas y apruébalo desde «Contactos en HubSpot», en la pestaña Contactos. Si no, pídeselo a quien la tiene.';
