'use client';

/**
 * La pestaña «Contactos» de la PÁGINA de la empresa (`/accounts/[accountId]`), con el nombre de
 * cada contacto clicable (AGENT2A-CONTACT-PAGE-ACTIONS, Bryan 19-11).
 *
 * `ContactsTab` sólo vuelve el nombre clicable si recibe `onViewContact`. El panel de la empresa
 * se lo pasaba; la página no, así que la única salida era «⋯ → Ver detalle». Aquí el clic abre el
 * panel lateral del contacto (igual que en «Lista de contactos»): se revisa y se revela sin salir
 * de la empresa. Al cerrarlo se relee la página para que la tabla muestre lo revelado.
 *
 * Debajo va «Contactos de otras fuentes» (Bryan 25-11): lo de Apollo, Lusha y otras fuentes que
 * espera decisión, para aprobarlo, fusionarlo o rechazarlo desde la empresa.
 */

import * as React from 'react';
import { useRouter } from 'next/navigation';
import type { Contact, ContactsSummary } from '@/modules/contacts/types';
import { ContactsTab } from './contacts-tab';
import { ContactDetailSheet } from './contact-detail-sheet';
import { AccountOtherSourcesContacts } from '@/components/accounts/account-other-sources-contacts-section';
import { AccountOtherDomainContacts } from '@/components/accounts/account-other-domain-contacts-section';

export function AccountContactsTabClient({
  accountId,
  contacts,
  summary,
  hasHubSpotCompany = false,
  archived = false,
  previousOwner = null,
}: {
  accountId: string;
  contacts: Contact[];
  summary: ContactsSummary;
  hasHubSpotCompany?: boolean;
  /** LLAMATON-2 — quien la tenía antes del llamatón (sus contactos llevan «De X»). */
  previousOwner?: { id: string; name: string } | null;
  /** Empresa archivada: «Contactos de otras fuentes» se lista sin acciones. */
  archived?: boolean;
}) {
  const router = useRouter();
  const [selectedId, setSelectedId] = React.useState<string | null>(null);
  const [open, setOpen] = React.useState(false);

  const view = React.useCallback((contactId: string) => {
    setSelectedId(contactId);
    setOpen(true);
  }, []);

  return (
    <>
      <ContactsTab
        accountId={accountId}
        contacts={contacts}
        summary={summary}
        onViewContact={view}
        onContactsChanged={() => router.refresh()}
        hasHubSpotCompany={hasHubSpotCompany}
        previousOwner={previousOwner}
      />
      <div className="mt-4">
        <AccountOtherSourcesContacts
          accountId={accountId}
          archived={archived}
          onContactsChanged={() => router.refresh()}
          onOpenContact={view}
        />
      </div>
      <ContactDetailSheet
        contactId={selectedId}
        open={open}
        onClose={() => {
          setOpen(false);
          router.refresh();
        }}
      />
    </>
  );
}

/**
 * Propuesta 01-12 — «Posibles contactos con otros dominios» en la PÁGINA de la empresa: va como
 * última sección, debajo de «Contactos en HubSpot». Al aprobar o descartar se relee la página.
 */
export function AccountOtherDomainContactsClient({ accountId }: { accountId: string }) {
  const router = useRouter();
  return <AccountOtherDomainContacts accountId={accountId} onContactsChanged={() => router.refresh()} />;
}
