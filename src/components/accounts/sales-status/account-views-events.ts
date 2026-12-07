import { ACCOUNT_VIEWS_CHANGED_EVENT } from '@/modules/accounts/sales-status';

/** Avisa al menú lateral que cambiaron estados o vistas (vuelve a contar). */
export function announceAccountViewsChanged(): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new Event(ACCOUNT_VIEWS_CHANGED_EVENT));
}

export function onAccountViewsChanged(handler: () => void): () => void {
  window.addEventListener(ACCOUNT_VIEWS_CHANGED_EVENT, handler);
  return () => window.removeEventListener(ACCOUNT_VIEWS_CHANGED_EVENT, handler);
}
