/**
 * «Agregar» (ficha de empresa, propuesta 02-12): abrir «Editar empresa» con el foco en un dato.
 *
 *  - Si la ficha o la página de esa empresa están abiertas, su menú de acciones escucha
 *    `ACCOUNT_EDIT_REQUEST_EVENT`, abre el editor y marca el pedido como atendido.
 *  - Si nadie lo atiende (p. ej. desde el aviso de una búsqueda), se navega a
 *    `/accounts/{id}?editar={campo}` y la página abre el editor.
 *
 * Sin React: el evento se despacha en la ventana que se pase (la de verdad en el navegador).
 */

import { isAccountEditFocusField, type AccountEditFocusField } from './account-profile-edit';

export const ACCOUNT_EDIT_REQUEST_EVENT = 'sellup:account:edit-request';

/** Parámetro de la página de la empresa que abre el editor con ese campo. */
export const ACCOUNT_EDIT_QUERY_PARAM = 'editar';

export interface AccountEditRequestDetail {
  accountId: string;
  field: AccountEditFocusField | null;
  handled: boolean;
}

export function accountEditHref(accountId: string, field: AccountEditFocusField | null): string {
  const base = `/accounts/${encodeURIComponent(accountId)}`;
  return `${base}?${ACCOUNT_EDIT_QUERY_PARAM}=${encodeURIComponent(field ?? 'empresa')}`;
}

/** Lee `?editar=` de la página: un campo conocido, `null` (abrir sin foco) o `undefined` (no abrir). */
export function parseAccountEditParam(value: string | string[] | undefined): AccountEditFocusField | null | undefined {
  const raw = Array.isArray(value) ? value[0] : value;
  if (typeof raw !== 'string' || raw.length === 0) return undefined;
  return isAccountEditFocusField(raw) ? raw : null;
}

type EventWindow = Pick<Window, 'dispatchEvent' | 'addEventListener' | 'removeEventListener'> & {
  CustomEvent: typeof CustomEvent;
};

export function requestAccountEdit(
  accountId: string,
  field: AccountEditFocusField | null,
  navigate: (href: string) => void,
  win: EventWindow | undefined = typeof window === 'undefined' ? undefined : window,
): boolean {
  const detail: AccountEditRequestDetail = { accountId, field, handled: false };
  win?.dispatchEvent(new win.CustomEvent<AccountEditRequestDetail>(ACCOUNT_EDIT_REQUEST_EVENT, { detail }));
  if (detail.handled) return true;
  navigate(accountEditHref(accountId, field));
  return false;
}

export function onAccountEditRequest(
  accountId: string,
  onEdit: (field: AccountEditFocusField | null) => void,
  win: EventWindow | undefined = typeof window === 'undefined' ? undefined : window,
): () => void {
  if (!win) return () => {};
  const listener = (event: Event) => {
    const detail = (event as CustomEvent<AccountEditRequestDetail>).detail;
    if (!detail || detail.accountId !== accountId || detail.handled) return;
    detail.handled = true;
    onEdit(detail.field);
  };
  win.addEventListener(ACCOUNT_EDIT_REQUEST_EVENT, listener);
  return () => win.removeEventListener(ACCOUNT_EDIT_REQUEST_EVENT, listener);
}
