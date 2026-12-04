'use client';

import * as React from 'react';
import { RumboSearchMenu } from '@/components/ai/rumbo-search-menu';
import { RUMBO_ACTION_LABELS } from '@/components/ai/rumbo-labels';
import {
  ContactEnrichmentDrawer,
  type ContactEnrichmentInitialCompany,
} from '@/components/contact-enrichment/contact-enrichment-drawer';
import {
  FirstCallLauncher,
  type FirstCallContactOption,
  type FirstContactLaunchRequest,
} from '@/components/first-call/first-call-launcher';

interface AccountRumboActionsProps {
  company: ContactEnrichmentInitialCompany & { sellupAccountId: string };
  /** Archivada: sólo quedan las búsquedas de empresas relacionadas. */
  archived?: boolean;
  /** Agente 3 encendido para esta empresa. */
  firstCallEnabled: boolean;
  contacts: readonly FirstCallContactOption[];
  hasFreshBrief: boolean;
  defaultContactId?: string | null;
  /** Ya tiene preparaciones: «Nueva preparación». */
  prepared?: boolean;
  onFirstCallDone?: () => void;
  onViewFirstCallResult?: () => void;
  /**
   * Dentro de un panel lateral (la ficha): quien la monta abre el agente después de
   * cerrar su panel (nunca dos paneles a la vez). Sin ellos, se abren aquí.
   */
  onRequestEnrich?: (company: ContactEnrichmentInitialCompany) => void;
  onRequestFirstContact?: (request: FirstContactLaunchRequest) => void;
}

/**
 * Las acciones de Rumbo de una empresa de SellUp en UN botón (feedback 04-12):
 * contactos, primer contacto, árbol, competidores y proveedores.
 */
export function AccountRumboActions({
  company,
  archived = false,
  firstCallEnabled,
  contacts,
  hasFreshBrief,
  defaultContactId = null,
  prepared = false,
  onFirstCallDone,
  onViewFirstCallResult,
  onRequestEnrich,
  onRequestFirstContact,
}: AccountRumboActionsProps) {
  const [enrichOpen, setEnrichOpen] = React.useState(false);
  const [firstCallOpen, setFirstCallOpen] = React.useState(false);

  const findContacts = archived
    ? null
    : () => (onRequestEnrich ? onRequestEnrich(company) : setEnrichOpen(true));
  const firstContact =
    archived || !firstCallEnabled
      ? null
      : () =>
          onRequestFirstContact
            ? onRequestFirstContact({
                accountId: company.sellupAccountId,
                accountName: company.name,
                contacts,
                hasFreshBrief,
                initialSelection: defaultContactId ? { contactIds: [defaultContactId] } : undefined,
              })
            : setFirstCallOpen(true);

  return (
    <>
      <RumboSearchMenu
        company={{
          name: company.name,
          domain: company.domain,
          countryCode: company.countryCode,
          accountId: company.sellupAccountId,
        }}
        onFindContacts={findContacts}
        onFirstContact={firstContact}
        firstContactLabel={prepared ? RUMBO_ACTION_LABELS.newPreparation : RUMBO_ACTION_LABELS.prepareFirstContact}
      />
      {!onRequestEnrich && !archived && (
        <ContactEnrichmentDrawer open={enrichOpen} onOpenChange={setEnrichOpen} preloadedCompany={company} />
      )}
      {!onRequestFirstContact && firstContact && (
        <FirstCallLauncher
          hideTrigger
          open={firstCallOpen}
          onOpenChange={setFirstCallOpen}
          accountId={company.sellupAccountId}
          accountName={company.name}
          contacts={contacts}
          hasFreshBrief={hasFreshBrief}
          defaultContactId={defaultContactId}
          prepared={prepared}
          onDone={onFirstCallDone}
          onViewResult={onViewFirstCallResult}
        />
      )}
    </>
  );
}
