'use client';

/**
 * ¿Caben ahora mismo la ficha y Rumbo uno al lado del otro? Sigue el ancho de la ventana: al
 * achicarla por debajo de `DRAWER_BESIDE_AGENT_MIN_VIEWPORT_PX` vuelve la regla de un solo
 * panel (abrir Rumbo cierra la ficha). En el servidor, sí.
 */

import * as React from 'react';
import { DRAWER_BESIDE_AGENT_MIN_VIEWPORT_PX } from './agent-panel-companion';

const QUERY = `(min-width: ${DRAWER_BESIDE_AGENT_MIN_VIEWPORT_PX}px)`;

function subscribe(onChange: () => void): () => void {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return () => {};
  const media = window.matchMedia(QUERY);
  media.addEventListener?.('change', onChange);
  return () => media.removeEventListener?.('change', onChange);
}

function read(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return true;
  return window.matchMedia(QUERY).matches;
}

export function useDrawerBesideAgentFits(): boolean {
  return React.useSyncExternalStore(subscribe, read, () => true);
}
