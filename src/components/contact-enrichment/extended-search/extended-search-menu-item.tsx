'use client';

/**
 * Fila «Búsqueda extendida» del menú de SellUp (junto a «Personalización»).
 * Enseña si está activada y abre el modal para activarla o desactivarla. Sin la
 * función disponible (bandera apagada o migración sin aplicar) no se muestra.
 */

import { ChevronRight, Layers } from '@/icons';
import { cn } from '@/lib/utils';
import { useCloseWorkspaceMenu } from '@/components/layout/workspace-menu-context';
import { EXTENDED_SEARCH_LABEL } from '@/modules/contact-enrichment/apollo-extended-search-core';
import { openExtendedSearchDialog, useExtendedSearchSettings } from './extended-search-store';

export function ExtendedSearchMenuItem() {
  const settings = useExtendedSearchSettings();
  const closeMenu = useCloseWorkspaceMenu();
  if (!settings.available) return null;

  return (
    <button
      type="button"
      data-slot="extended-search-switch"
      aria-label={`${EXTENDED_SEARCH_LABEL}: ${settings.enabled ? 'activada' : 'desactivada'}`}
      onClick={() => {
        closeMenu();
        openExtendedSearchDialog();
      }}
      className="flex w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-sm text-foreground outline-none transition-colors hover:bg-accent focus-visible:bg-accent"
    >
      <Layers aria-hidden className="size-4 shrink-0 text-text-muted" />
      <span className="flex-1 text-left">{EXTENDED_SEARCH_LABEL}</span>
      <span
        className={cn(
          'rounded-md px-1.5 py-0.5 text-xs font-medium',
          settings.enabled ? 'bg-success/10 text-success' : 'bg-muted text-muted-foreground',
        )}
      >
        {settings.enabled ? 'Activada' : 'Desactivada'}
      </span>
      <ChevronRight aria-hidden className="size-4 shrink-0 text-text-muted" />
    </button>
  );
}
