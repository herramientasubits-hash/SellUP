'use client';

/**
 * La franja de lo esencial, antes de las pestañas, en la ficha y en la página (propuesta 03-12):
 * Responsable · Ubicación · Sitio web · Otros dominios · LinkedIn · Contactos. Donde falta un
 * dato y se puede editar, «Agregar» abre «Editar empresa» con el foco ahí; cada dato lleva su 💬.
 */

import { Globe, Link2, MapPin, User, Users } from '@/icons';
import { Badge } from '@/components/ui/badge';
import { SurfaceCard } from '@/components/shared/surface-card';
import { DetailItem, DetailList, type DetailListColumns } from '@/components/shared/detail-list';
import type { AccountWithOwner } from '@/modules/accounts/types';
import type { AccountEditFocusField } from '@/modules/accounts/account-profile-edit';
import {
  ADD_LINK_LABELS,
  AddValueLink,
  openAccountEditor,
  type AccountCommentMarker,
} from './account-profile-fields';
import { useAccountComments } from './account-comments-context';

const LINK_CLASSES =
  'break-all rounded-sm text-primary hover:underline focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/40';

export type AccountKeyFactsAccount = Pick<
  AccountWithOwner,
  'id' | 'owner' | 'city' | 'region' | 'country' | 'website' | 'domain' | 'additional_domains' | 'linkedin_url' | 'can_edit'
>;

export interface AccountKeyFactsProps {
  account: AccountKeyFactsAccount;
  contactsCount: number;
  /** Página: «· N decisores» junto al total. */
  decisionMakers?: number;
  /** 3 en la ficha y en la página (3×2). */
  columns?: DetailListColumns;
  className?: string;
  /** Marca 💬; si no se pasa, la toma de `AccountCommentsProvider` (página). */
  marker?: AccountCommentMarker;
}

export function AccountKeyFacts({
  account,
  contactsCount,
  decisionMakers,
  columns = 3,
  className = 'p-4',
  marker: markerProp,
}: AccountKeyFactsProps) {
  const commentsCtx = useAccountComments();
  const marker: AccountCommentMarker = markerProp ?? commentsCtx?.marker ?? (() => null);
  const canEdit = account.can_edit === true;
  const addLink = (field: AccountEditFocusField) =>
    canEdit ? <AddValueLink label={ADD_LINK_LABELS[field]} onClick={() => openAccountEditor(account.id, field)} /> : null;

  const ownerName = account.owner?.full_name ?? account.owner?.email ?? null;
  const location = [account.city, account.region, account.country].filter(Boolean).join(', ');
  const domains = account.additional_domains ?? [];

  return (
    <section aria-label="Resumen de la empresa">
      <SurfaceCard className={className}>
        <DetailList columns={columns}>
          <DetailItem icon={User} label="Responsable" emptyLabel="Sin asignar">
            {ownerName ? (
              <span className="inline-flex flex-wrap items-center gap-1">
                {ownerName}
                {marker('owner')}
              </span>
            ) : null}
          </DetailItem>
          <DetailItem icon={MapPin} label="Ubicación" emptyLabel="Sin ubicación">
            {location ? (
              <span className="inline-flex flex-wrap items-center gap-1">
                {location}
                {marker('country')}
              </span>
            ) : addLink('country')}
          </DetailItem>
          <DetailItem icon={Globe} label="Sitio web" emptyLabel="Sin sitio web">
            {account.website ? (
              <a href={account.website} target="_blank" rel="noopener noreferrer" className={LINK_CLASSES}>
                {account.domain ?? account.website}
              </a>
            ) : addLink('website')}
            {account.website ? marker('website') : null}
          </DetailItem>
          {/* Ficha de empresa (02-12): lo que usa la búsqueda de contactos, a la vista. */}
          <DetailItem icon={Globe} label="Otros dominios" emptyLabel="—">
            {domains.length > 0 ? (
              <span className="flex flex-wrap items-center gap-1" data-testid="account-additional-domains">
                {domains.slice(0, 2).map((d) => (
                  <Badge key={d} variant="neutral">{d}</Badge>
                ))}
                {domains.length > 2 && (
                  <Badge variant="outline" title={domains.slice(2).join(', ')}>
                    +{domains.length - 2}
                  </Badge>
                )}
              </span>
            ) : addLink('additional_domains')}
          </DetailItem>
          <DetailItem icon={Link2} label="LinkedIn" emptyLabel="—">
            {account.linkedin_url ? (
              <a href={account.linkedin_url} target="_blank" rel="noopener noreferrer" className={LINK_CLASSES}>
                {account.linkedin_url.replace(/^https?:\/\/(www\.)?/i, '')}
              </a>
            ) : addLink('linkedin')}
          </DetailItem>
          <DetailItem icon={Users} label="Contactos">
            <span className="tabular-nums">
              {contactsCount}
              {decisionMakers !== undefined && decisionMakers > 0 && (
                <span className="text-muted-foreground">
                  {' '}· {decisionMakers} {decisionMakers === 1 ? 'decisor' : 'decisores'}
                </span>
              )}
            </span>
          </DetailItem>
        </DetailList>
      </SurfaceCard>
    </section>
  );
}
