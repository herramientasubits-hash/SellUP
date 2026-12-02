'use client';

/**
 * Lo que la PÁGINA de la empresa (`/accounts/[id]`, componente del servidor) necesita del
 * navegador (Bryan 01-12):
 *  - `AccountPageRumboSync`: al terminar una búsqueda de contactos de esta empresa se relee la
 *    página (contador de Contactos y «Por revisar»), y «Revisar en empresa» de Rumbo cambia a la
 *    pestaña Contactos sin recargar.
 *  - `AccountPageBackLink`: la flecha ← vuelve a la lista con sus filtros, página y scroll si se
 *    llegó desde ella («Atrás» del navegador); si no, a `/accounts`.
 */

import * as React from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ArrowLeft } from '@/icons';
import { CONTACT_SEARCH_SETTLED_EVENT } from '@/modules/contact-enrichment/contact-search-runs-client';
import { ACCOUNT_CONTACTS_TAB_ID, onAccountReviewContacts } from '@/modules/accounts/account-contacts-review-link';
import { ACCOUNTS_LIST_ROUTE, consumeCameFromAccountsList } from '@/modules/accounts/accounts-list-return';
import { selectUrlTab } from '@/components/navigation/url-tabs';

export function AccountPageRumboSync({ accountId }: { accountId: string }) {
  const router = useRouter();

  React.useEffect(() => {
    const onSettled = (event: Event) => {
      const settledId = (event as CustomEvent<{ accountId?: string | null }>).detail?.accountId;
      if (settledId === accountId) router.refresh();
    };
    window.addEventListener(CONTACT_SEARCH_SETTLED_EVENT, onSettled);
    return () => window.removeEventListener(CONTACT_SEARCH_SETTLED_EVENT, onSettled);
  }, [accountId, router]);

  React.useEffect(
    () => onAccountReviewContacts(accountId, () => selectUrlTab(ACCOUNT_CONTACTS_TAB_ID)),
    [accountId],
  );

  return null;
}

const BACK_CLASSES =
  '-ml-1 flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-surface-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/40';

export function AccountPageBackLink() {
  const cameFromList = React.useRef(false);
  React.useEffect(() => {
    let storage: Storage | null = null;
    try {
      storage = window.sessionStorage;
    } catch {
      storage = null;
    }
    cameFromList.current = consumeCameFromAccountsList(storage, Date.now());
  }, []);

  return (
    <Link
      href={ACCOUNTS_LIST_ROUTE}
      aria-label="Volver"
      className={BACK_CLASSES}
      data-testid="account-page-back"
      onClick={(event) => {
        if (!cameFromList.current || window.history.length < 2) return;
        // Se vino directo desde la lista: «Atrás» la devuelve con sus filtros, página y scroll.
        event.preventDefault();
        window.history.back();
      }}
    >
      <ArrowLeft className="h-4 w-4" />
    </Link>
  );
}
