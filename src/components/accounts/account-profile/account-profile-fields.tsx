'use client';

/**
 * Piezas pequeñas de la ficha de empresa que comparten el panel lateral y la página
 * (propuesta 03-12, «Página de empresa igual a la ficha»). Antes vivían dentro de
 * `account-detail-sheet.tsx`.
 */

import * as React from 'react';
import { Pencil } from '@/icons';
import { Button } from '@/components/ui/button';
import { DrawerSection } from '@/components/shared/drawer-section';
import { SurfaceCard, SurfaceCardHeader } from '@/components/shared/surface-card';
import type { LucideIcon } from '@/icons';
import { requestAccountEdit } from '@/modules/accounts/account-edit-request-link';
import type { AccountEditFocusField } from '@/modules/accounts/account-profile-edit';
import type { RecordCommentFieldKey } from '@/modules/record-comments/types';

/** Dónde se pinta la pieza: el panel lateral (`DrawerSection`) o la página (`SurfaceCard`). */
export type AccountProfileSurface = 'sheet' | 'page';

/** Marca 💬 de un dato (migración 168). `null` cuando no hay comentarios disponibles. */
export type AccountCommentMarker = (fieldKey: RecordCommentFieldKey) => React.ReactNode;

/** Abre «Editar empresa» (el menú «⋯» de la ficha o de la página lo atiende) con el foco en un dato. */
export function openAccountEditor(accountId: string, field: AccountEditFocusField | null): void {
  requestAccountEdit(accountId, field, () => {});
}

/** «Agregar» en gris tenue donde falta un dato: abre «Editar empresa» con el foco ahí (02-12). */
export function AddValueLink({
  label,
  onClick,
  text = 'Agregar',
  testId = 'account-add-value',
}: {
  label: string;
  onClick: () => void;
  /** Lo que se lee («Agregar», «Agregar nota»). */
  text?: string;
  testId?: string;
}) {
  return (
    <button
      type="button"
      data-testid={testId}
      aria-label={text === 'Agregar' ? `Agregar ${label}` : text}
      className="rounded-sm text-text-muted hover:text-primary hover:underline focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/40"
      onClick={onClick}
    >
      {text}
    </button>
  );
}

export const ADD_LINK_LABELS: Record<AccountEditFocusField, string> = {
  website: 'sitio web',
  linkedin: 'LinkedIn',
  additional_domains: 'otros dominios',
  industry: 'industria',
  company_size: 'tamaño',
  country: 'ubicación',
  tax_identifier: 'ID fiscal',
};

/** Valor vacío consistente para campos sin dato (— o texto custom). */
export function EmptyValue({ children }: { children?: React.ReactNode }) {
  return <span className="text-text-muted">{children ?? '—'}</span>;
}

/** Botón lápiz de la cabecera de una tarjeta («Editar empresa», «Editar notas»). */
export function EditPencilButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <Button type="button" variant="ghost" size="icon-xs" aria-label={label} title={label} onClick={onClick}>
      <Pencil className="size-3.5 text-muted-foreground" />
    </Button>
  );
}

export function DetailRow({
  icon: Icon,
  label,
  children,
  marker,
}: {
  icon: React.ComponentType<{ className?: string }>;
  label: string;
  children: React.ReactNode;
  /** Marca de comentarios de este dato (168), junto a la etiqueta. */
  marker?: React.ReactNode;
}) {
  // Design Refresh v3: label en fila horizontal (label a la izquierda, valor a
  // la derecha) para una lectura más tabular y ordenada.
  return (
    <div className="flex flex-col gap-1 sm:flex-row sm:items-start sm:gap-3">
      <div className="flex shrink-0 items-center gap-2 min-w-[104px]">
        <Icon className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
        <dt className="text-xs text-muted-foreground">{label}</dt>
        {marker}
      </div>
      <dd className="min-w-0 flex-1 break-words text-sm text-foreground sm:text-right">{children}</dd>
    </div>
  );
}

/** La tarjeta de una sección: `DrawerSection` en el panel, `SurfaceCard` en la página. */
export function ProfileSection({
  surface,
  title,
  icon,
  action,
  className,
  testId,
  children,
}: {
  surface: AccountProfileSurface;
  title: string;
  icon: LucideIcon;
  action?: React.ReactNode;
  className?: string;
  testId?: string;
  children: React.ReactNode;
}) {
  if (surface === 'sheet') {
    return (
      <DrawerSection title={title} icon={icon} action={action} className={className}>
        {testId ? <div data-testid={testId}>{children}</div> : children}
      </DrawerSection>
    );
  }
  return (
    <SurfaceCard className={className}>
      <SurfaceCardHeader title={title} actions={action} />
      {testId ? <div data-testid={testId}>{children}</div> : children}
    </SurfaceCard>
  );
}
