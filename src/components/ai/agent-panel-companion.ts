/**
 * Una ficha (drawer) que convive con el panel de Rumbo abierto a su derecha (Bryan 01-12).
 *
 * Quien revisa empresas abre la ficha, lanza Rumbo y, mientras busca, sigue usando la ficha.
 * Con el panel abierto la ficha:
 *  - no es modal: se puede escribir en Rumbo y usar la ficha a la vez;
 *  - se corre a la izquierda y su velo deja libre el panel (`agentPanelShift`);
 *  - no se cierra por lo que pase DENTRO del panel (clic, foco o Escape al escribir): sólo por
 *    su botón de cerrar, por Escape dentro de ella o por un clic en el velo.
 */

import type * as React from 'react';
import { agentPanelShift } from './agent-panel-motion';

/** Lo que marca el panel del agente en el DOM (`AiAgentDrawer`). */
export const AGENT_PANEL_FRAME_SELECTOR = '[data-agent-panel-frame]';
/** El velo de un `Sheet` (`ui/sheet.tsx`). */
const SHEET_OVERLAY_SELECTOR = '[data-slot="sheet-overlay"]';
/** El propio cajón de un `Sheet`. */
const SHEET_CONTENT_SELECTOR = '[data-slot="sheet-content"]';

type ClosestCapable = { closest?: (selector: string) => unknown };

function closestOf(target: unknown, selector: string): boolean {
  const el = target as ClosestCapable | null | undefined;
  return !!el && typeof el.closest === 'function' && !!el.closest(selector);
}

/**
 * ¿Hay que ignorar este intento de cerrar la ficha porque el panel de Rumbo está abierto al
 * lado? Puro: recibe el motivo de Base UI y el elemento del evento.
 */
export function shouldKeepDrawerBesideAgent(
  agentPanelOpen: boolean,
  reason: string | undefined,
  target: unknown,
): boolean {
  if (!agentPanelOpen) return false;
  // El foco se fue al panel (se está escribiendo en Rumbo): no es un «cerrar».
  if (reason === 'focus-out') return true;
  // Clic fuera: sólo cierra el que cae en el velo (la lista de empresas), no el del panel ni
  // el de una capa flotante (un aviso, un desplegable).
  if (reason === 'outside-press') return !closestOf(target, SHEET_OVERLAY_SELECTOR);
  // Escape: sólo si se pulsó dentro de la ficha.
  if (reason === 'escape-key') return !closestOf(target, SHEET_CONTENT_SELECTOR);
  return false;
}

export interface DrawerBesideAgentProps {
  modal: boolean;
  contentStyle?: React.CSSProperties;
  overlayStyle?: React.CSSProperties;
}

/** Lo que la ficha pasa a `DrawerShell` según esté o no el panel de Rumbo abierto. */
export function drawerBesideAgentProps(agentPanelOpen: boolean): DrawerBesideAgentProps {
  if (!agentPanelOpen) return { modal: true };
  const shift = agentPanelShift(true);
  return { modal: false, contentStyle: shift.content, overlayStyle: shift.overlay };
}
