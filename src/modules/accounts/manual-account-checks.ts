// «Agregar empresa» (el BD, a mano) no deja entrar basura: sin sitio web ni NIT no hay
// forma de saber si la empresa ya existe, y lo que ya está en SellUp o en HubSpot no se
// duplica. Aquí están las reglas, sin red, para poder probarlas; la acción las cablea.

import type { HubspotMatchStatus } from '@/server/agents/prospecting-toolkit/structured-candidate-types';
import {
  decideAllowedAccountOwner,
  describeHubSpotOwnerBlock,
  type HubSpotCompanyOwnership,
} from './hubspot-owner-guard';

export const MANUAL_ACCOUNT_MESSAGES = {
  missingIdentity: 'Agrega el sitio web o el NIT: sin uno de los dos no podemos saber si la empresa ya existe.',
  existsVisible: (name: string | null) =>
    `${name ? `«${name}»` : 'Esta empresa'} ya está en SellUp. Ábrela en vez de crearla de nuevo.`,
  existsOtherSeller: 'Esta empresa ya está en SellUp y la lleva otro vendedor.',
  hubspotCustomer: 'Esta empresa ya es cliente en HubSpot: no se agrega como prospecto.',
  hubspotActive: 'Esta empresa ya la está trabajando un vendedor en HubSpot. Si es tuya, pide que te la asignen.',
  hubspotLinked: 'Ya existía en HubSpot: quedó vinculada a esa empresa, no se creó otra.',
  hubspotPossible: 'Hay una empresa parecida en HubSpot. Se revisa antes de mandar su primer contacto.',
  hubspotUnavailable: 'No pudimos revisar HubSpot ahora. Inténtalo de nuevo en unos minutos: sin esa revisión no se agrega.',
} as const;

/** Sin dominio ni NIT no hay con qué buscar duplicados. */
export function manualAccountIdentityError(keys: { domain: string | null; taxIdentifier: string | null }): string | null {
  return keys.domain || keys.taxIdentifier?.trim() ? null : MANUAL_ACCOUNT_MESSAGES.missingIdentity;
}

export type ManualAccountHubSpotDecision =
  | { kind: 'create'; notice: string | null }
  | { kind: 'link'; hubspotCompanyId: string; notice: string }
  | { kind: 'block'; error: string };

/**
 * Qué hacer con lo que HubSpot dice de la empresa:
 *  - cliente o prospecto activo de alguien ⇒ no se agrega;
 *  - prospecto reciclable o ex cliente ⇒ se agrega VINCULADA a esa empresa (no se duplica);
 *  - parecida ⇒ se agrega sin vincular; la guarda antes de crear en HubSpot (al aprobar su
 *    primer contacto) vuelve a buscar y falla cerrada;
 *  - sin respuesta de HubSpot ⇒ NO se agrega (HUBSPOT-OWNER-GUARD-1, 14-12): sin la revisión
 *    podría quedar con quien la agrega una empresa que en HubSpot es de otra persona.
 */
export function decideManualAccountHubSpot(check: {
  hubspotMatchStatus: HubspotMatchStatus;
  match: { hubspotCompanyId: string } | null;
}): ManualAccountHubSpotDecision {
  switch (check.hubspotMatchStatus) {
    case 'no_match':
      return { kind: 'create', notice: null };
    case 'exact_match_customer':
      return { kind: 'block', error: MANUAL_ACCOUNT_MESSAGES.hubspotCustomer };
    case 'exact_match_prospect_active':
      return { kind: 'block', error: MANUAL_ACCOUNT_MESSAGES.hubspotActive };
    case 'exact_match_prospect_recyclable':
    case 'exact_match_ex_customer':
      return check.match
        ? { kind: 'link', hubspotCompanyId: check.match.hubspotCompanyId, notice: MANUAL_ACCOUNT_MESSAGES.hubspotLinked }
        : { kind: 'create', notice: MANUAL_ACCOUNT_MESSAGES.hubspotPossible };
    case 'possible_match_requires_review':
      return { kind: 'create', notice: MANUAL_ACCOUNT_MESSAGES.hubspotPossible };
    default:
      return { kind: 'block', error: MANUAL_ACCOUNT_MESSAGES.hubspotUnavailable };
  }
}

/**
 * HUBSPOT-OWNER-GUARD-1 — antes de vincular la empresa nueva a una ficha de HubSpot (reciclable
 * o ex cliente) se mira su dueño en HubSpot: si es de otra persona y no está libre, o no se
 * pudo comprobar, no se agrega. `chosenOwnerId` = el responsable con que se va a crear.
 */
export function decideManualLinkedOwner(
  ownership: HubSpotCompanyOwnership,
  chosenOwnerId: string,
  companyName: string | null,
): { kind: 'allow' } | { kind: 'block'; error: string } {
  const allowed = decideAllowedAccountOwner(ownership, chosenOwnerId);
  if (allowed.ok && allowed.ownerId === chosenOwnerId) return { kind: 'allow' };
  return { kind: 'block', error: describeHubSpotOwnerBlock(companyName, ownership) };
}
