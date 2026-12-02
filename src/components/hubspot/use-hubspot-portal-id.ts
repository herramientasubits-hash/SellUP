'use client';

/**
 * HUBSPOT-RECORD-LINKS (Bryan 01-12) — el portal de HubSpot para armar enlaces que abren el
 * registro (`/contacts/{portal}/record/0-1/{id}`). Se pide una sola vez por pestaña del
 * navegador y se comparte entre todas las fichas. Mientras no llega (o si no se pudo saber),
 * vale `null` y los enlaces a HubSpot no se muestran.
 */

import * as React from 'react';
import { fetchHubSpotPortalId } from '@/modules/hubspot-lookup/client';

let cached: string | null | undefined;
let inflight: Promise<string | null> | null = null;

function loadPortalId(): Promise<string | null> {
  if (cached !== undefined) return Promise.resolve(cached);
  if (!inflight) {
    inflight = fetchHubSpotPortalId()
      .then((portalId) => {
        // Sólo se recuerda un portal real: si falló, se vuelve a intentar en la próxima ficha.
        if (portalId) cached = portalId;
        return portalId;
      })
      .catch(() => null)
      .finally(() => {
        inflight = null;
      });
  }
  return inflight;
}

/** `initial`: el portal que ya trajo otra lectura (si lo hay); evita esperar. */
export function useHubSpotPortalId(initial?: string | null): string | null {
  const [portalId, setPortalId] = React.useState<string | null>(initial ?? cached ?? null);
  React.useEffect(() => {
    if (initial) return;
    let alive = true;
    void loadPortalId().then((value) => {
      if (alive && value) setPortalId(value);
    });
    return () => {
      alive = false;
    };
  }, [initial]);
  return initial ?? portalId;
}
