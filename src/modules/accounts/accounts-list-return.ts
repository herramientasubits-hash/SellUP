/**
 * Bryan 01-12 — la flecha ← de la página de una empresa vuelve a la lista de empresas tal como
 * se dejó (filtros, página y scroll) cuando se llegó desde ella: en ese caso es «Atrás» del
 * navegador. Si se llegó de otro sitio (un enlace, una recarga), va a `/accounts`.
 *
 * Cómo se sabe: la lista deja una marca con la hora al irse; la página la lee (y la borra) al
 * abrirse. Una marca reciente quiere decir que se vino directo desde la lista.
 */

export const ACCOUNTS_LIST_ROUTE = '/accounts';
export const ACCOUNTS_LIST_LEFT_KEY = 'sellup:accounts:list-left-at';
/** Entre irse de la lista y abrir la página no pasan más de unos segundos. */
export const ACCOUNTS_LIST_RETURN_WINDOW_MS = 15_000;

type MinimalStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

/** La lista se va (navegación o cierre de la pestaña): deja la marca. */
export function markAccountsListLeft(storage: MinimalStorage | null, nowMs: number): void {
  try {
    storage?.setItem(ACCOUNTS_LIST_LEFT_KEY, String(nowMs));
  } catch {
    // Sin almacenamiento (modo privado): la flecha irá a /accounts, como antes.
  }
}

/** La página se abre: ¿se vino directo desde la lista? Consume la marca. */
export function consumeCameFromAccountsList(storage: MinimalStorage | null, nowMs: number): boolean {
  try {
    const raw = storage?.getItem(ACCOUNTS_LIST_LEFT_KEY) ?? null;
    storage?.removeItem(ACCOUNTS_LIST_LEFT_KEY);
    const at = raw === null ? NaN : Number(raw);
    return Number.isFinite(at) && nowMs - at >= 0 && nowMs - at <= ACCOUNTS_LIST_RETURN_WINDOW_MS;
  } catch {
    return false;
  }
}
