'use client';

import * as React from 'react';
import type { CorporateTreeRootRef } from '@/modules/prospect-batches/corporate-tree/corporate-tree-types';
import type { CorporateTreeTabSearch } from './candidate-corporate-tree-tab';
import { useCorporateTreeAction, useCorporateTreeRunActive } from './corporate-tree-search-panel';

/**
 * El botón «Buscar árbol» de la pestaña Árbol de una empresa (propuesta 08-12), igual en la
 * ficha y en la página:
 *  - Sólo con el Agente 1 · árbol encendido (`search` es `null` si no).
 *  - Un clic abre Rumbo «Árbol de [empresa]» ya buscando, con las 3 ramas y todos los países.
 *  - Si ya hay una búsqueda de árbol de esa empresa en cola o en curso, el botón dice
 *    «Buscando…» y no lanza otra (el candado por empresa del almacén).
 *  - Al terminar (aunque se haya cerrado o minimizado el panel), la pestaña se recarga sola.
 */
export function useAccountCorporateTreeSearch({
  root,
  reload,
  besideDetail = false,
}: {
  root: CorporateTreeRootRef | null;
  reload: () => void;
  /** En la ficha: Rumbo se abre al lado y la ficha no se cierra. */
  besideDetail?: boolean;
}): { search: CorporateTreeTabSearch | null; panel: React.ReactNode; panelOpen: boolean } {
  const tree = useCorporateTreeAction({ besideDetail });
  const running = useCorporateTreeRunActive(root?.name ?? null);

  const wasRunning = React.useRef(running);
  React.useEffect(() => {
    if (wasRunning.current && !running) reload();
    wasRunning.current = running;
  }, [running, reload]);

  const { open } = tree;
  const search = React.useMemo<CorporateTreeTabSearch | null>(
    () =>
      tree.enabled && root
        ? { running, onSearch: ({ refresh }) => open(root, { autoLaunch: true, refresh }) }
        : null,
    [tree.enabled, root, running, open],
  );

  return { search, panel: tree.panel, panelOpen: tree.isOpen };
}
