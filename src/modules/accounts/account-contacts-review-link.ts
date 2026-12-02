/**
 * «Revisar en empresa» (Bryan 01-12): al terminar una búsqueda de contactos de UNA empresa,
 * Rumbo lleva a la pestaña Contactos de esa empresa, al bloque «Contactos de otras fuentes →
 * Por revisar».
 *
 *  - Si la ficha o la página de esa empresa ya están abiertas, cambian a Contactos sin recargar:
 *    escuchan `ACCOUNT_REVIEW_CONTACTS_EVENT` y marcan el aviso como atendido.
 *  - Si nadie lo atiende, se navega a `/accounts/{id}?tab=contactos`.
 *
 * Sin React: el evento se despacha en la ventana que se pase (la de verdad en el navegador).
 */

/** La pestaña Contactos de la empresa (ficha y página usan el mismo id). */
export const ACCOUNT_CONTACTS_TAB_ID = 'contactos';

/** Evento de ventana: «cambia a Contactos de esta empresa si la tienes abierta». */
export const ACCOUNT_REVIEW_CONTACTS_EVENT = 'sellup:account:review-contacts';

export interface AccountReviewContactsDetail {
  accountId: string;
  /** Lo pone en `true` quien tenga abierta la empresa y haya cambiado de pestaña. */
  handled: boolean;
}

/** `/accounts/{id}?tab=contactos`. */
export function accountContactsReviewHref(accountId: string): string {
  return `/accounts/${encodeURIComponent(accountId)}?tab=${ACCOUNT_CONTACTS_TAB_ID}`;
}

type EventWindow = Pick<Window, 'dispatchEvent' | 'addEventListener' | 'removeEventListener'> & {
  CustomEvent: typeof CustomEvent;
};

/**
 * Pide ver los contactos por revisar de la empresa. Devuelve `true` si una vista abierta lo
 * atendió; si no, llama a `navigate` con la ruta y devuelve `false`.
 */
export function requestAccountContactsReview(
  accountId: string,
  navigate: (href: string) => void,
  win: EventWindow | undefined = typeof window === 'undefined' ? undefined : window,
): boolean {
  const detail: AccountReviewContactsDetail = { accountId, handled: false };
  win?.dispatchEvent(new win.CustomEvent<AccountReviewContactsDetail>(ACCOUNT_REVIEW_CONTACTS_EVENT, { detail }));
  if (detail.handled) return true;
  navigate(accountContactsReviewHref(accountId));
  return false;
}

/**
 * Escucha «Revisar en empresa» para UNA empresa. `onReview` cambia a la pestaña Contactos; el
 * aviso queda atendido y no se navega. Devuelve la función para dejar de escuchar.
 */
export function onAccountReviewContacts(
  accountId: string,
  onReview: () => void,
  win: EventWindow | undefined = typeof window === 'undefined' ? undefined : window,
): () => void {
  if (!win) return () => {};
  const listener = (event: Event) => {
    const detail = (event as CustomEvent<AccountReviewContactsDetail>).detail;
    if (!detail || detail.accountId !== accountId || detail.handled) return;
    detail.handled = true;
    onReview();
  };
  win.addEventListener(ACCOUNT_REVIEW_CONTACTS_EVENT, listener);
  return () => win.removeEventListener(ACCOUNT_REVIEW_CONTACTS_EVENT, listener);
}
