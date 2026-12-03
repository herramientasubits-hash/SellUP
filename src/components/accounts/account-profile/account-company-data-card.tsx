'use client';

/**
 * «Datos de la empresa», en la ficha y en la página (propuesta 03-12): Industria · Tamaño ·
 * ID fiscal (+ Fuente · HubSpot · Creada en la ficha). Lápiz en la cabecera, «Agregar» donde falta
 * un dato y 💬 por campo. Sin permiso de edición, los vacíos muestran «—».
 */

import { Briefcase, Building2, Calendar, Globe, Hash, Tag, Users } from '@/icons';
import { formatInAppZone } from '@/lib/format-date';
import { SOURCE_LABELS, type AccountSource, type AccountWithOwner } from '@/modules/accounts/types';
import type { AccountEditFocusField } from '@/modules/accounts/account-profile-edit';
import {
  ADD_LINK_LABELS,
  AddValueLink,
  DetailRow,
  EditPencilButton,
  EmptyValue,
  ProfileSection,
  openAccountEditor,
  type AccountCommentMarker,
  type AccountProfileSurface,
} from './account-profile-fields';
import { useAccountComments } from './account-comments-context';

function formatShortDate(iso: string) {
  return formatInAppZone(iso, { day: '2-digit', month: 'short', year: 'numeric' }, 'es-CO');
}

export type AccountCompanyDataAccount = Pick<
  AccountWithOwner,
  | 'id'
  | 'industry'
  | 'company_size'
  | 'tax_identifier'
  | 'tax_identifier_type'
  | 'source'
  | 'hubspot_company_id'
  | 'created_at'
  | 'can_edit'
>;

export interface AccountCompanyDataCardProps {
  account: AccountCompanyDataAccount;
  surface?: AccountProfileSurface;
  /**
   * Fuente · HubSpot · Creada. En la página van en «Seguimiento» y aquí se ocultan, para que
   * nada salga dos veces.
   */
  showTracking?: boolean;
  marker?: AccountCommentMarker;
  className?: string;
}

export function AccountCompanyDataCard({
  account,
  surface = 'sheet',
  showTracking = true,
  marker: markerProp,
  className,
}: AccountCompanyDataCardProps) {
  const commentsCtx = useAccountComments();
  const marker: AccountCommentMarker = markerProp ?? commentsCtx?.marker ?? (() => null);
  const canEdit = account.can_edit === true;
  const addLink = (field: AccountEditFocusField) =>
    canEdit ? <AddValueLink label={ADD_LINK_LABELS[field]} onClick={() => openAccountEditor(account.id, field)} /> : null;

  return (
    <ProfileSection
      surface={surface}
      title="Datos de la empresa"
      icon={Building2}
      className={className}
      testId="account-company-data"
      action={canEdit ? <EditPencilButton label="Editar empresa" onClick={() => openAccountEditor(account.id, null)} /> : undefined}
    >
      <dl className="space-y-3">
        <DetailRow icon={Briefcase} label="Industria" marker={marker('industry')}>
          {account.industry || addLink('industry') || <EmptyValue />}
        </DetailRow>
        <DetailRow icon={Users} label="Tamaño" marker={marker('employees')}>
          {account.company_size || addLink('company_size') || <EmptyValue />}
        </DetailRow>
        <DetailRow icon={Hash} label={account.tax_identifier_type ?? 'ID fiscal'} marker={marker('tax_id')}>
          {account.tax_identifier
            ? <span className="break-all font-mono text-xs tabular-nums">{account.tax_identifier}</span>
            : addLink('tax_identifier') || <EmptyValue />}
        </DetailRow>
        {showTracking && (
          <>
            <DetailRow icon={Tag} label="Fuente">
              {SOURCE_LABELS[account.source as AccountSource]}
            </DetailRow>
            {/* «Ficha n.º …», como en la página (Bryan 01-12). */}
            <DetailRow icon={Globe} label="HubSpot">
              {account.hubspot_company_id
                ? <span className="break-all text-xs tabular-nums">Ficha n.º {account.hubspot_company_id}</span>
                : <EmptyValue>Sin sincronizar</EmptyValue>}
            </DetailRow>
            <DetailRow icon={Calendar} label="Creada">
              {formatShortDate(account.created_at)}
            </DetailRow>
          </>
        )}
      </dl>
    </ProfileSection>
  );
}
