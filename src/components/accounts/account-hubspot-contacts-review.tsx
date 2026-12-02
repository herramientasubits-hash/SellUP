'use client';

/**
 * «Contactos en HubSpot» en la pestaña Contactos de la empresa (panel y página), con la MISMA
 * interacción que «Contactos de otras fuentes» (Bryan 01-12, AGENT1-HUBSPOT-CONTACTS-REVIEW):
 *  - el nombre abre la ficha del candidato del 2A (revelar correo, LinkedIn y teléfonos y luego
 *    aprobar o rechazar). Si ya había un candidato de esa persona en la empresa se abre ése;
 *    si no, el servidor lo crea (sin duplicar);
 *  - «Aprobar» es el «Traer» de siempre (aprueba el pendiente si lo hay);
 *  - «Rechazar» pide motivo y lo deja en «Rechazados» del 2A. No toca HubSpot.
 *
 * El servidor sigue siendo la autoridad de cada decisión: esta pieza sólo traduce sus respuestas.
 */

import * as React from 'react';
import { toast } from 'sonner';
import { HubSpotContactsSection, useHubSpotAccountContacts } from '@/components/hubspot/hubspot-contacts-section';
import { BAR_REJECTION_REASONS } from '@/components/contact-enrichment/use-reject-candidates';
import {
  importHubSpotContact,
  openHubSpotContactForReview,
  rejectHubSpotContactFromAccount,
} from '@/modules/hubspot-lookup/actions';
import { importedContactToastDescription, OPEN_IMPORTED_CONTACT_LABEL } from '@/modules/hubspot-lookup/import-copy';
import type { HubSpotContactHit } from '@/modules/hubspot-lookup/types';
import type { AccountOtherSourcesSheetFlags } from '@/modules/contact-enrichment/actions';

// La ficha del candidato es grande: sólo se carga al abrir un contacto.
const ContactCandidateDetailSheet = React.lazy(() =>
  import('@/components/contact-enrichment/contact-candidate-detail-sheet').then((m) => ({
    default: m.ContactCandidateDetailSheet,
  })),
);

export const ACCOUNT_HUBSPOT_REVIEW_COPY = {
  approved: (name: string) => `${name} quedó en SellUp`,
  approveFailed: 'No pudimos aprobar el contacto. Vuelve a intentarlo.',
  openFailed: 'No pudimos abrir el contacto. Vuelve a intentarlo.',
  rejectFailed: 'No fue posible rechazar el contacto.',
  rejectedWithReason: (reason: string) => `Motivo: ${reason}. Queda en «Rechazados» del Agente 2A.`,
} as const;

interface AccountHubSpotContactsReviewProps {
  accountId: string;
  hubspotCompanyId: string | null;
  /** Empresa archivada: se listan sin acciones. */
  archived?: boolean;
  /** Se lee al abrir la pestaña Contactos. */
  enabled?: boolean;
  /** Tras aprobar o decidir en la ficha: el bloque «Contactos aprobados» cambió. */
  onContactsChanged?: () => void;
  /** Abre un contacto de SellUp (aviso de «Aprobar» o un contacto que ya estaba). */
  onOpenContact?: (contactId: string) => void;
}

export function AccountHubSpotContactsReview({
  accountId,
  hubspotCompanyId,
  archived = false,
  enabled = true,
  onContactsChanged,
  onOpenContact,
}: AccountHubSpotContactsReviewProps) {
  const contacts = useHubSpotAccountContacts(hubspotCompanyId ? accountId : null, enabled);
  const [importingId, setImportingId] = React.useState<string | null>(null);
  const [busyId, setBusyId] = React.useState<string | null>(null);
  const [openCandidate, setOpenCandidate] = React.useState<{ id: string; flags: AccountOtherSourcesSheetFlags } | null>(null);

  const reloadContacts = contacts.reload;
  const refreshAll = React.useCallback(() => {
    reloadContacts();
    onContactsChanged?.();
  }, [reloadContacts, onContactsChanged]);

  async function handleApprove(contact: HubSpotContactHit) {
    setImportingId(contact.id);
    try {
      const res = await importHubSpotContact(contact.id, hubspotCompanyId, accountId);
      if (!res.success) {
        toast.error(res.error);
        return;
      }
      const importedId = res.contactId;
      toast.success(ACCOUNT_HUBSPOT_REVIEW_COPY.approved(contact.fullName), {
        description: importedContactToastDescription(res),
        action: onOpenContact ? { label: OPEN_IMPORTED_CONTACT_LABEL, onClick: () => onOpenContact(importedId) } : undefined,
      });
      refreshAll();
    } catch {
      toast.error(ACCOUNT_HUBSPOT_REVIEW_COPY.approveFailed);
    } finally {
      setImportingId(null);
    }
  }

  async function handleOpen(contact: HubSpotContactHit) {
    setBusyId(contact.id);
    try {
      const res = await openHubSpotContactForReview(accountId, contact.id);
      if (res.status === 'candidate') {
        setOpenCandidate({ id: res.candidateId, flags: res.flags });
        // Pasa a «En revisión» en el bloque.
        reloadContacts();
      } else if (res.status === 'contact') {
        if (onOpenContact) onOpenContact(res.contactId);
        refreshAll();
      } else {
        toast.error(res.error);
      }
    } catch {
      toast.error(ACCOUNT_HUBSPOT_REVIEW_COPY.openFailed);
    } finally {
      setBusyId(null);
    }
  }

  async function handleReject(contact: HubSpotContactHit, reason: string) {
    setBusyId(contact.id);
    try {
      const res = await rejectHubSpotContactFromAccount(accountId, contact.id, reason);
      if (res.ok) {
        toast.success(res.message, { description: ACCOUNT_HUBSPOT_REVIEW_COPY.rejectedWithReason(reason) });
        reloadContacts();
      } else {
        toast.error(res.error ?? ACCOUNT_HUBSPOT_REVIEW_COPY.rejectFailed);
      }
    } catch {
      toast.error(ACCOUNT_HUBSPOT_REVIEW_COPY.rejectFailed);
    } finally {
      setBusyId(null);
    }
  }

  if (!hubspotCompanyId || !contacts.state) return null;

  return (
    <>
      <HubSpotContactsSection
        state={contacts.state}
        onRetry={contacts.reload}
        onlyMissing
        onImport={archived ? undefined : handleApprove}
        importingId={importingId}
        review={{
          // Abrir crea el candidato si no lo había: en una empresa archivada no se ofrece.
          onOpen: archived ? undefined : (contact) => void handleOpen(contact),
          onReject: archived ? undefined : (contact, reason) => void handleReject(contact, reason),
          reasons: BAR_REJECTION_REASONS,
          busyId,
        }}
      />

      {openCandidate && (
        <React.Suspense fallback={null}>
          <ContactCandidateDetailSheet
            candidateId={openCandidate.id}
            open
            onClose={() => {
              setOpenCandidate(null);
              // En la ficha se pudo revelar, aprobar, fusionar, rechazar o reasignar la empresa.
              refreshAll();
            }}
            {...openCandidate.flags}
          />
        </React.Suspense>
      )}
    </>
  );
}
