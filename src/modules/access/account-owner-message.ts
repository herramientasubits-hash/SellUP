// FEEDBACK 14-12 (Heber · contacto de Grupo Arcor / ARCOR Chile) — cuando una empresa es de
// alguien fuera del equipo, el vendedor tiene que saber DE QUIÉN es y QUÉ hacer, no sólo
// «no tienes acceso». Puro, para poder probarlo con `node --test`.

export type AccountOwnerFacts = {
  companyName: string | null;
  ownerName: string | null;
};

export type AccountBlockedAction = 'act' | 'search_contacts' | 'approve_contact' | 'associate_contact';

const ACTION_COPY: Record<AccountBlockedAction, string> = {
  act: 'trabajar en ella',
  search_contacts: 'buscar contactos en ella',
  approve_contact: 'aprobar este contacto',
  associate_contact: 'asociarle este contacto',
};

/** Mensaje claro: qué empresa, de quién es y cómo se destraba. */
export function buildAccountOutOfScopeMessage(
  facts: AccountOwnerFacts,
  action: AccountBlockedAction = 'act',
): string {
  const company = facts.companyName?.trim() ? `«${facts.companyName.trim()}»` : 'Esta empresa';
  const owner = facts.ownerName?.trim();
  const whose = owner
    ? `${company} está a cargo de ${owner} en SellUp, fuera de tu equipo.`
    : `${company} no está a tu cargo en SellUp.`;
  return `${whose} Para ${ACTION_COPY[action]}, pide a tu líder o a un administrador que te la asigne (Empresas › Responsable).`;
}
