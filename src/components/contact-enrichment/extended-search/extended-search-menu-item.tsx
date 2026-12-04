'use client';

/**
 * Fila «Búsqueda extendida» del menú de SellUp (junto a «Personalización»).
 * Una sola línea con un interruptor que enseña si está activada; al tocarla se
 * abre el modal que explica el costo y la activa o desactiva. Sin la función
 * disponible (bandera apagada o migración sin aplicar) no se muestra.
 */

import { Layers } from '@/icons';
import { Switch } from '@/components/ui/switch';
import { useCloseWorkspaceMenu } from '@/components/layout/workspace-menu-context';
import { EXTENDED_SEARCH_LABEL } from '@/modules/contact-enrichment/apollo-extended-search-core';
import { openExtendedSearchDialog, useExtendedSearchSettings } from './extended-search-store';

export function ExtendedSearchMenuItem() {
  const settings = useExtendedSearchSettings();
  const closeMenu = useCloseWorkspaceMenu();
  if (!settings.available) return null;

  const open = () => {
    closeMenu();
    openExtendedSearchDialog();
  };

  // El interruptor es el control (teclado y lector de pantalla); la fila entera
  // también responde al clic. Ninguno cambia el estado directo: abre el modal,
  // que explica el costo y activa o desactiva.
  return (
    <div
      data-slot="extended-search-switch"
      onClick={open}
      className="flex w-full cursor-pointer items-center gap-2.5 rounded-md px-2.5 py-2 text-sm text-foreground transition-colors hover:bg-accent"
    >
      <Layers aria-hidden className="size-4 shrink-0 text-text-muted" />
      <span className="min-w-0 flex-1 truncate whitespace-nowrap text-left">{EXTENDED_SEARCH_LABEL}</span>
      <Switch
        checked={settings.enabled}
        aria-label={`${EXTENDED_SEARCH_LABEL}: ${settings.enabled ? 'activada' : 'desactivada'}`}
        onCheckedChange={() => {
          // El clic ya sube a la fila; aquí sólo llega el teclado.
        }}
        onKeyDown={(event) => {
          if (event.key === ' ' || event.key === 'Enter') {
            event.preventDefault();
            open();
          }
        }}
      />
    </div>
  );
}
