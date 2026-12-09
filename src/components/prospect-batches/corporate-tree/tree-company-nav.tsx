'use client';

/**
 * Propuesta 09-12 (árbol → ficha, Parte A) — abrir la ficha de una empresa del árbol sin
 * salir de donde se está. Este archivo sólo declara el contexto (no importa fichas, para no
 * crear ciclos): lo provee `TreeCompanyNavProvider`, montado una vez en el layout.
 *
 * Sin proveedor (p. ej. en pruebas), `open` es `null` y el árbol no vuelve clicable el nombre.
 */

import * as React from 'react';
import type { TreeCompanyOpenRequest } from '@/modules/prospect-batches/corporate-tree/tree-company-view';

export interface TreeCompanyOpenOptions {
  /** El nombre de la ficha desde la que se abre («← Volver a …»). */
  fromName: string;
  /**
   * Se llama al cerrar la pila y volver a la ficha de origen (para releer el árbol o
   * refrescar la página: la etiqueta se actualiza sola si se aprobó o descartó).
   */
  onClosed?: () => void;
}

export interface TreeCompanyNav {
  open: (request: TreeCompanyOpenRequest, options: TreeCompanyOpenOptions) => void;
}

export const TreeCompanyNavContext = React.createContext<TreeCompanyNav | null>(null);

/** `null` sin proveedor: el árbol se pinta como antes (nombres sin enlace). */
export function useTreeCompanyNav(): TreeCompanyNav | null {
  return React.useContext(TreeCompanyNavContext);
}

/** «← Volver a [empresa anterior]»: lo que la ficha abierta desde un árbol pone en su cabecera. */
export interface TreeBackTo {
  label: string;
  onBack: () => void;
}

/** Botón «← Volver a [empresa anterior]» de la cabecera. */
export function TreeBackButton({ backTo }: { backTo: TreeBackTo }) {
  return (
    <button
      type="button"
      onClick={backTo.onBack}
      className="inline-flex max-w-[16rem] items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-primary transition-colors hover:bg-primary/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
      data-testid="tree-back"
    >
      <span aria-hidden="true">←</span>
      <span className="truncate">Volver a {backTo.label}</span>
    </button>
  );
}

