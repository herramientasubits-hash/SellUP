'use client';

/**
 * Contactos de la empresa en HubSpot, en la ficha de SellUp (consulta o empresa ya
 * traída). Cada uno dice si ya está en SellUp; los que no, se pueden traer.
 *
 * En la ficha de una empresa de SellUp (Bryan 01-12) funciona igual que «Contactos de otras
 * fuentes»: el nombre abre la ficha de revisión, «Aprobar» lo trae y «Rechazar» pide motivo.
 * Esa variante la arma `AccountHubSpotContactsReview` pasando `review`.
 */

import * as React from 'react';
import { ChevronDown, ExternalLink, Mail, Phone, RefreshCw, UserCheck, UserPlus, UserX, Users } from '@/icons';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { EmptyState } from '@/components/ui/empty-state';
import { Spinner } from '@/components/feedback/spinner';
import { DrawerSection } from '@/components/shared/drawer-section';
import { ListItem, ListItemGroup } from '@/components/data-display';
import { hubspotContactUrl } from '@/components/contact-enrichment/hubspot-company-url';
import { fetchHubSpotAccountContacts } from '@/modules/hubspot-lookup/client';
import type { HubSpotContactHit, HubSpotLookupUnavailable } from '@/modules/hubspot-lookup/types';

/**
 * Contactos de HubSpot de una empresa de SellUp. Se piden sólo cuando `enabled` (al abrir
 * la pestaña «Contactos»): abrir la ficha no cuesta una lectura de HubSpot de más.
 */
export function useHubSpotAccountContacts(accountId: string | null, enabled: boolean) {
  const [attempt, setAttempt] = React.useState(0);
  const key = accountId && enabled ? `${accountId}:${attempt}` : null;
  const [loaded, setLoaded] = React.useState<{ key: string; state: HubSpotContactsState } | null>(null);

  React.useEffect(() => {
    if (!key || !accountId) return;
    const controller = new AbortController();
    fetchHubSpotAccountContacts(accountId, controller.signal)
      .then((result) =>
        setLoaded({
          key,
          state:
            result.status === 'ok'
              ? {
                  status: 'ok',
                  contacts: result.contacts,
                  portalId: result.portalId,
                  reviewStatusById: result.reviewStatusById ?? {},
                }
              : result,
        }),
      )
      .catch(() => {});
    return () => controller.abort();
  }, [key, accountId]);

  const state: HubSpotContactsState | null = !key ? null : loaded?.key === key ? loaded.state : { status: 'loading' };
  const reload = React.useCallback(() => setAttempt((n) => n + 1), []);
  /** ¿La empresa está vinculada a HubSpot? (Sin vínculo no hay nada que mostrar.) */
  return { state, reload };
}

export type HubSpotContactsState =
  | { status: 'loading' }
  | {
      status: 'ok';
      contacts: HubSpotContactHit[];
      portalId: string | null;
      /** Estado en el 2A de cada contacto en la empresa (AGENT1-HUBSPOT-CONTACTS-REVIEW). */
      reviewStatusById?: Record<string, HubSpotContactReviewStatus>;
    }
  | { status: 'not_found' }
  | HubSpotLookupUnavailable;

interface HubSpotContactsSectionProps {
  state: HubSpotContactsState;
  onRetry?: () => void;
  /** Abre el contacto de SellUp (cuando ya está y quien mira lo puede abrir). */
  onOpenSellUpContact?: (contactId: string) => void;
  /** Trae el contacto a SellUp. Sin esto, no se ofrece. */
  onImport?: (contact: HubSpotContactHit) => void;
  /** El que se está trayendo ahora (se deshabilitan los demás). */
  importingId?: string | null;
  /** Mostrar sólo los que no están en SellUp (en la ficha de una empresa ya traída). */
  onlyMissing?: boolean;
  title?: string;
  /**
   * Revisión desde la ficha de la empresa (Bryan 01-12): misma interacción que «Contactos de
   * otras fuentes». Sin esto, la sección se comporta como antes («Traer»).
   */
  review?: HubSpotContactsReviewProps;
}

/** Estado del contacto de HubSpot en el Agente 2A de esta empresa. */
export type HubSpotContactReviewStatus = 'pending_review' | 'duplicate' | 'rejected';

export interface HubSpotContactsReviewProps {
  /** Clic en el nombre: abre la ficha de revisión. Sin esto (empresa archivada), no se abre. */
  onOpen?: (contact: HubSpotContactHit) => void;
  /** Rechazar con motivo. Sin esto (empresa archivada), no se ofrece. */
  onReject?: (contact: HubSpotContactHit, reason: string) => void;
  reasons: readonly string[];
  /** El que se está abriendo o rechazando ahora (se deshabilitan los demás). */
  busyId?: string | null;
}

export const HUBSPOT_CONTACTS_REVIEW_COPY = {
  approve: 'Aprobar',
  reject: 'Rechazar',
  inReview: 'En revisión',
  possibleDuplicate: 'Posible duplicado',
  hint: 'Los que están en HubSpot y todavía no en SellUp. Ábrelos para revisarlos, apruébalos o recházalos.',
} as const;

function presenceBadge(contact: HubSpotContactHit) {
  if (contact.sellup.status === 'visible') return <Badge variant="positive">En SellUp</Badge>;
  if (contact.sellup.status === 'other_owner') {
    return <Badge variant="neutral">{contact.sellup.ownerName ? `En SellUp · ${contact.sellup.ownerName}` : 'En SellUp · otra persona'}</Badge>;
  }
  return <Badge variant="outline">Sólo en HubSpot</Badge>;
}

export function HubSpotContactsSection({
  state,
  onRetry,
  onOpenSellUpContact,
  onImport,
  importingId = null,
  onlyMissing = false,
  title = 'Contactos en HubSpot',
  review,
}: HubSpotContactsSectionProps) {
  // Los rechazados en esta empresa no se muestran (quedan en «Rechazados» del 2A).
  const reviewStatusById = (state.status === 'ok' && review ? state.reviewStatusById : undefined) ?? {};
  const contacts =
    state.status === 'ok'
      ? state.contacts.filter(
          (c) =>
            !(onlyMissing && c.sellup.status === 'visible') &&
            // Rechazado en esta empresa: queda en «Rechazados» del 2A, no aquí.
            !(review && c.sellup.status === 'none' && reviewStatusById[c.id] === 'rejected'),
        )
      : [];
  const reviewBusy = review?.busyId ?? null;
  const actionsLocked = importingId !== null || reviewBusy !== null;
  return (
    <DrawerSection
      title={title}
      icon={Users}
      badge={state.status === 'ok' ? <span className="text-xs tabular-nums text-muted-foreground">{contacts.length}</span> : undefined}
      hint={
        review
          ? HUBSPOT_CONTACTS_REVIEW_COPY.hint
          : onlyMissing
            ? 'Los que están en HubSpot y todavía no en SellUp.'
            : 'Asociados a la empresa en HubSpot.'
      }
    >
      {state.status === 'loading' ? (
        <div role="status" className="flex items-center gap-2 py-6 text-sm text-muted-foreground">
          <Spinner size="xs" decorative />
          Leyendo los contactos en HubSpot…
        </div>
      ) : state.status === 'unavailable' ? (
        <EmptyState
          variant="plain"
          icon={Users}
          title={state.reason === 'not_connected' ? 'HubSpot no está conectado' : 'HubSpot no respondió'}
          description="No pudimos leer los contactos de HubSpot."
          action={
            onRetry && state.reason === 'unavailable' ? (
              <Button type="button" variant="outline" size="sm" onClick={onRetry}>
                <RefreshCw className="h-3.5 w-3.5" /> Reintentar
              </Button>
            ) : undefined
          }
        />
      ) : state.status === 'not_found' ? null : contacts.length === 0 ? (
        <EmptyState
          variant="compact"
          className="px-0"
          icon={Users}
          title={onlyMissing ? 'Todos están en SellUp' : 'Sin contactos en HubSpot'}
          description={
            onlyMissing
              ? 'Los contactos que tiene esta empresa en HubSpot ya están en SellUp.'
              : 'Esta empresa no tiene contactos asociados en HubSpot.'
          }
        />
      ) : (
        <ListItemGroup>
          {contacts.map((contact) => {
            const missing = contact.sellup.status === 'none';
            const reviewStatus = review && missing ? reviewStatusById[contact.id] ?? null : null;
            const hubspotUrl = hubspotContactUrl(contact.id, state.status === 'ok' ? state.portalId : null);
            const busy = importingId === contact.id || reviewBusy === contact.id;
            return (
              <ListItem
                key={contact.id}
                size="sm"
                title={contact.fullName}
                description={
                  <span className="flex flex-col gap-0.5">
                    {contact.jobTitle && <span>{contact.jobTitle}</span>}
                    <span className="flex flex-wrap gap-x-3 gap-y-0.5">
                      {contact.email && (
                        <span className="inline-flex items-center gap-1 break-all">
                          <Mail className="h-3 w-3 shrink-0" /> {contact.email}
                        </span>
                      )}
                      {(contact.phone ?? contact.mobilePhone) && (
                        <span className="inline-flex items-center gap-1 tabular-nums">
                          <Phone className="h-3 w-3 shrink-0" /> {contact.phone ?? contact.mobilePhone}
                        </span>
                      )}
                    </span>
                  </span>
                }
                meta={
                  reviewStatus === 'pending_review' ? (
                    <Badge variant="info">{HUBSPOT_CONTACTS_REVIEW_COPY.inReview}</Badge>
                  ) : reviewStatus === 'duplicate' ? (
                    <Badge variant="warning">{HUBSPOT_CONTACTS_REVIEW_COPY.possibleDuplicate}</Badge>
                  ) : (
                    presenceBadge(contact)
                  )
                }
                onClick={
                  contact.sellup.status === 'visible' && onOpenSellUpContact
                    ? () => onOpenSellUpContact((contact.sellup as { id: string }).id)
                    : review?.onOpen && missing && !actionsLocked
                      ? () => review.onOpen?.(contact)
                      : undefined
                }
                actions={
                  <span className="flex items-center gap-1">
                    {onImport && missing && (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={actionsLocked}
                        onClick={() => onImport(contact)}
                      >
                        {busy ? (
                          <Spinner size="xs" decorative />
                        ) : review ? (
                          <UserCheck className="h-3.5 w-3.5" />
                        ) : (
                          <UserPlus className="h-3.5 w-3.5" />
                        )}
                        {review ? HUBSPOT_CONTACTS_REVIEW_COPY.approve : 'Traer'}
                      </Button>
                    )}
                    {review?.onReject && missing && (
                      <DropdownMenu>
                        <DropdownMenuTrigger render={<Button type="button" variant="outline" size="sm" disabled={actionsLocked} />}>
                          <UserX className="h-3.5 w-3.5" />
                          {HUBSPOT_CONTACTS_REVIEW_COPY.reject}
                          <ChevronDown className="h-3.5 w-3.5" />
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end" className="min-w-56">
                          {review.reasons.map((reason) => (
                            <DropdownMenuItem key={reason} variant="destructive" onClick={() => review.onReject?.(contact, reason)}>
                              {reason}
                            </DropdownMenuItem>
                          ))}
                        </DropdownMenuContent>
                      </DropdownMenu>
                    )}
                    {hubspotUrl && (
                      <Button type="button" variant="ghost" size="icon-sm" asChild>
                        <a href={hubspotUrl} target="_blank" rel="noopener noreferrer">
                          <ExternalLink className="h-3.5 w-3.5 text-muted-foreground" />
                          <span className="sr-only">Abrir {contact.fullName} en HubSpot</span>
                        </a>
                      </Button>
                    )}
                  </span>
                }
              />
            );
          })}
        </ListItemGroup>
      )}
    </DrawerSection>
  );
}
