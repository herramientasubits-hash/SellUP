'use client';

// Estado compartido de la búsqueda extendida en el navegador: la preferencia de
// la persona (se lee una vez y la comparten el menú, el modal y la ficha) y la
// orden de abrir el modal desde cualquier parte.

import * as React from 'react';
import {
  getMyExtendedSearchSettingsAction,
  setMyExtendedSearchSettingsAction,
} from '@/modules/contact-enrichment/apollo-extended-search-actions';
import type { ExtendedSearchSettings } from '@/modules/contact-enrichment/apollo-extended-search.server';

const UNKNOWN: ExtendedSearchSettings = { available: false, enabled: false, introSeen: true };

let current: ExtendedSearchSettings | null = null;
let loading: Promise<void> | null = null;
const listeners = new Set<() => void>();
const openListeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) listener();
}

function load(): Promise<void> {
  if (!loading) {
    loading = getMyExtendedSearchSettingsAction()
      .then((settings) => {
        current = settings;
      })
      .catch(() => {
        current = UNKNOWN;
      })
      .finally(emit);
  }
  return loading;
}

/** Preferencia actual (UNKNOWN mientras carga: nada se muestra hasta saberla). */
export function useExtendedSearchSettings(): ExtendedSearchSettings {
  const [, force] = React.useReducer((n: number) => n + 1, 0);
  React.useEffect(() => {
    listeners.add(force);
    void load();
    return () => {
      listeners.delete(force);
    };
  }, []);
  return current ?? UNKNOWN;
}

export async function updateExtendedSearchSettings(input: { enabled?: boolean; introSeen?: boolean }): Promise<ExtendedSearchSettings> {
  const next = await setMyExtendedSearchSettingsAction(input);
  current = next;
  emit();
  return next;
}

/** Pide abrir el modal (lo escucha el anfitrión montado en el shell). */
export function openExtendedSearchDialog(): void {
  for (const listener of openListeners) listener();
}

export function useOpenExtendedSearchDialogListener(onOpen: () => void): void {
  React.useEffect(() => {
    openListeners.add(onOpen);
    return () => {
      openListeners.delete(onOpen);
    };
  }, [onOpen]);
}
