'use client';

/**
 * Feedback 04-12 — pestaña «HubSpot y actividad» de una descartada: si la empresa está en
 * HubSpot (el duplicado con el que chocó, o la que se encuentra por su dominio), el enlace
 * para verla allí, su ficha de consulta en SellUp, su actividad (con el detalle de las
 * llamadas) y su árbol. Sólo lectura.
 */

import * as React from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Building2, ExternalLink } from '@/icons';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { Spinner } from '@/components/feedback/spinner';
import { DrawerSection } from '@/components/shared/drawer-section';
import { HubSpotActivitySection, useHubSpotActivity } from '@/components/hubspot/hubspot-activity';
import { HubSpotCompanyFamilySection } from '@/components/hubspot/hubspot-company-family-section';
import { useHubSpotPortalId } from '@/components/hubspot/use-hubspot-portal-id';
import { hubspotCompanyUrl } from '@/components/contact-enrichment/hubspot-company-url';
import { fetchHubSpotSearch } from '@/modules/hubspot-lookup/client';
import { hubspotCompanyHref } from '@/modules/hubspot-lookup/types';
import type { DiscardedProspectDetailResponse } from '@/modules/prospect-discards/discard-detail';
import type { DiscardedProspectItem } from '@/modules/prospect-discards/types';

export type DiscardedExtrasState =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'error' }
  | DiscardedProspectDetailResponse;

/** Lo extra de la descartada, leído al abrir la ficha. */
export function useDiscardedProspectExtras(itemId: string | null): DiscardedExtrasState {
  const [loaded, setLoaded] = React.useState<{ itemId: string; state: DiscardedExtrasState } | null>(null);
  React.useEffect(() => {
    if (!itemId) return;
    const controller = new AbortController();
    fetch(`/api/prospect-discards/detail?itemId=${encodeURIComponent(itemId)}`, { cache: 'no-store', signal: controller.signal })
      .then((res) => (res.ok ? (res.json() as Promise<DiscardedProspectDetailResponse>) : Promise.reject(new Error(String(res.status)))))
      .then((state) => setLoaded({ itemId, state }))
      .catch((error: unknown) => {
        if (error instanceof DOMException && error.name === 'AbortError') return;
        setLoaded({ itemId, state: { status: 'error' } });
      });
    return () => controller.abort();
  }, [itemId]);
  if (!itemId) return { status: 'idle' };
  return loaded?.itemId === itemId ? loaded.state : { status: 'loading' };
}

/** Sin ID guardado: la empresa de HubSpot con EXACTAMENTE ese dominio (si la hay). */
function useHubSpotIdByDomain(domain: string | null, enabled: boolean): { id: string | null; loading: boolean } {
  const [found, setFound] = React.useState<{ domain: string; id: string | null } | null>(null);
  const clean = domain?.trim().toLowerCase() || null;
  React.useEffect(() => {
    if (!enabled || !clean) return;
    const controller = new AbortController();
    fetchHubSpotSearch(clean, controller.signal)
      .then((result) => {
        const hit = result.status === 'ok' ? result.companies.find((c) => c.domain?.toLowerCase() === clean) : null;
        setFound({ domain: clean, id: hit?.id ?? null });
      })
      .catch(() => {});
    return () => controller.abort();
  }, [clean, enabled]);
  if (!enabled || !clean) return { id: null, loading: false };
  return found?.domain === clean ? { id: found.id, loading: false } : { id: null, loading: true };
}

export function DiscardedProspectHubSpotTab({
  item,
  extras,
  active,
}: {
  item: DiscardedProspectItem;
  extras: DiscardedExtrasState;
  /** La pestaña está a la vista: sólo entonces se lee HubSpot. */
  active: boolean;
}) {
  const router = useRouter();
  const portalId = useHubSpotPortalId();
  const more = extras.status === 'ok' ? extras.extras : null;
  const savedId = more?.hubspotCompanyId ?? null;
  const byDomain = useHubSpotIdByDomain(item.domain, active && extras.status !== 'loading' && !savedId);
  const hubspotId = savedId ?? byDomain.id;
  const activity = useHubSpotActivity('company', active ? hubspotId : null);
  const hubspotUrl = hubspotId ? hubspotCompanyUrl(hubspotId, portalId) : null;

  if (extras.status === 'loading' || (!savedId && byDomain.loading)) {
    return (
      <div role="status" className="flex items-center gap-2 py-6 text-sm text-muted-foreground">
        <Spinner size="xs" decorative /> Buscando la empresa en HubSpot…
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {more?.matchedAccountId && (
        <DrawerSection title="Ya está en SellUp" icon={Building2} tone="neutral">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm text-muted-foreground">Esta empresa choca con una empresa que ya existe en SellUp.</p>
            <Button type="button" size="sm" variant="outline" asChild>
              <Link href={`/accounts/${more.matchedAccountId}`}>Ver la empresa en SellUp</Link>
            </Button>
          </div>
        </DrawerSection>
      )}

      {!hubspotId ? (
        <EmptyState
          variant="plain"
          icon={Building2}
          title="No la encontramos en HubSpot"
          description={item.domain ? `No hay una empresa con el dominio ${item.domain} en HubSpot.` : 'Sin dominio no se puede buscar en HubSpot.'}
        />
      ) : (
        <>
          <DrawerSection
            title={savedId ? 'Está en HubSpot' : 'Encontrada en HubSpot por su dominio'}
            icon={Building2}
            tone="neutral"
          >
            <div className="flex flex-wrap items-center gap-2">
              <Button type="button" size="sm" variant="outline" onClick={() => router.push(hubspotCompanyHref(hubspotId))}>
                Consultar su ficha
              </Button>
              {hubspotUrl && (
                <Button type="button" size="sm" variant="outline" asChild>
                  <a href={hubspotUrl} target="_blank" rel="noopener noreferrer">
                    Ver en HubSpot <ExternalLink className="h-3.5 w-3.5" />
                  </a>
                </Button>
              )}
              <span className="text-xs text-muted-foreground">
                ID en HubSpot <span className="font-mono tabular-nums">{hubspotId}</span>
              </span>
            </div>
          </DrawerSection>
          <HubSpotActivitySection state={activity.state} onRetry={activity.retry} hubspotUrl={hubspotUrl} />
          <HubSpotCompanyFamilySection
            hubspotCompanyId={hubspotId}
            root={{ name: item.name, domain: item.domain, countryCode: item.countryCode }}
          />
        </>
      )}
    </div>
  );
}
