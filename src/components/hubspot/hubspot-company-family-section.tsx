'use client';

/**
 * Feedback 04-12 — el árbol de la empresa que YA está en HubSpot (matriz y filiales
 * asociadas), en la vista de conocer la empresa, esté en SellUp o no. Sólo lectura.
 *
 * Cada empresa se puede abrir (su ficha de SellUp si está en tu alcance; si no, su
 * consulta de HubSpot). «Buscar su árbol con Rumbo» busca el grupo completo aunque la
 * empresa sea de otra persona: no se toma esa, se buscan otras que sí se pueden tomar.
 */

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { Building2, GitBranch } from '@/icons';
import { DrawerSection } from '@/components/shared/drawer-section';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { Spinner } from '@/components/feedback/spinner';
import { RumboIcon } from '@/components/chat/chat-mark';
import { useCorporateTreeAction } from '@/components/prospect-batches/corporate-tree/corporate-tree-search-panel';
import { fetchHubSpotCompanyFamily } from '@/modules/hubspot-lookup/client';
import {
  HUBSPOT_OPEN_EVENT,
  hubspotCompanyHref,
  type HubSpotCompanyFamilyResult,
  type HubSpotCompanyHit,
  type HubSpotOpenDetail,
} from '@/modules/hubspot-lookup/types';
import { OPEN_RECORD_EVENT, isOnRecordList, openRecordHref, type OpenRecordDetail } from '@/modules/global-search/open-record-link';

interface HubSpotCompanyFamilySectionProps {
  hubspotCompanyId: string | null;
  /** La empresa de la ficha: raíz de «Buscar su árbol». */
  root: { name: string; domain?: string | null; countryCode?: string | null; accountId?: string | null };
  /** Abrir otra empresa de HubSpot en la misma vista previa (si la vista lo permite). */
  onOpenHubSpotCompany?: (hubspotCompanyId: string) => void;
}

type LoadState = { key: string; result: HubSpotCompanyFamilyResult } | null;

export function HubSpotCompanyFamilySection({ hubspotCompanyId, root, onOpenHubSpotCompany }: HubSpotCompanyFamilySectionProps) {
  const router = useRouter();
  const tree = useCorporateTreeAction();
  const [attempt, setAttempt] = React.useState(0);
  const [loaded, setLoaded] = React.useState<LoadState>(null);
  const key = hubspotCompanyId ? `${hubspotCompanyId}:${attempt}` : null;

  React.useEffect(() => {
    if (!key || !hubspotCompanyId) return;
    const controller = new AbortController();
    fetchHubSpotCompanyFamily(hubspotCompanyId, controller.signal)
      .then((result) => setLoaded({ key, result }))
      .catch(() => {});
    return () => controller.abort();
  }, [key, hubspotCompanyId]);

  const result = key && loaded?.key === key ? loaded.result : null;

  function openCompany(company: HubSpotCompanyHit) {
    if (company.sellup.status === 'visible') {
      if (isOnRecordList(window.location.href, 'account')) {
        window.dispatchEvent(new CustomEvent<OpenRecordDetail>(OPEN_RECORD_EVENT, { detail: { kind: 'account', id: company.sellup.id } }));
        return;
      }
      router.push(openRecordHref('account', company.sellup.id));
      return;
    }
    if (onOpenHubSpotCompany) return onOpenHubSpotCompany(company.id);
    if (isOnRecordList(window.location.href, 'account')) {
      window.dispatchEvent(new CustomEvent<HubSpotOpenDetail>(HUBSPOT_OPEN_EVENT, { detail: { kind: 'company', id: company.id } }));
      return;
    }
    router.push(hubspotCompanyHref(company.id));
  }

  const searchButton = tree.enabled ? (
    <Button
      type="button"
      size="sm"
      variant="ai-outline"
      onClick={() =>
        tree.open({
          name: root.name,
          website: root.domain ?? undefined,
          countryCode: root.countryCode ?? undefined,
          accountId: root.accountId ?? undefined,
        })
      }
    >
      <RumboIcon />
      Buscar su árbol con Rumbo IA
    </Button>
  ) : null;

  return (
    <>
      <DrawerSection
        title="Árbol en HubSpot"
        hint="Matriz y empresas asociadas en HubSpot"
        icon={GitBranch}
        action={searchButton}
      >
        {!hubspotCompanyId ? (
          <p className="text-sm text-muted-foreground">Esta empresa no está vinculada a HubSpot.</p>
        ) : !result ? (
          <div role="status" className="flex items-center gap-2 py-3 text-sm text-muted-foreground">
            <Spinner size="xs" decorative /> Leyendo su árbol en HubSpot…
          </div>
        ) : result.status === 'unavailable' ? (
          <div className="flex items-center justify-between gap-3">
            <p className="text-sm text-muted-foreground">HubSpot no respondió.</p>
            <Button type="button" variant="outline" size="sm" onClick={() => setAttempt((n) => n + 1)}>
              Reintentar
            </Button>
          </div>
        ) : result.status === 'not_found' || (!result.parent && result.children.length === 0) ? (
          <EmptyState
            variant="plain"
            icon={GitBranch}
            title="Sin árbol en HubSpot"
            description="HubSpot no tiene matriz ni empresas asociadas a esta. Rumbo puede buscar su grupo, filiales y otros países."
          />
        ) : (
          <div className="space-y-4">
            {result.parent && (
              <div className="space-y-2">
                <p className="text-xs text-muted-foreground">Matriz</p>
                <FamilyRow company={result.parent} onOpen={openCompany} />
              </div>
            )}
            {result.children.length > 0 && (
              <div className="space-y-2">
                <p className="text-xs text-muted-foreground">
                  Empresas asociadas <span className="tabular-nums">({result.children.length})</span>
                </p>
                <ul className="space-y-2">
                  {result.children.map((company) => (
                    <li key={company.id}>
                      <FamilyRow company={company} onOpen={openCompany} />
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        )}
      </DrawerSection>
      {tree.panel}
    </>
  );
}

function FamilyRow({ company, onOpen }: { company: HubSpotCompanyHit; onOpen: (company: HubSpotCompanyHit) => void }) {
  const place = [company.city, company.country].filter(Boolean).join(', ');
  return (
    <button
      type="button"
      onClick={() => onOpen(company)}
      className="flex w-full items-start gap-3 rounded-xl border border-border/60 bg-card px-3 py-2.5 text-left transition-colors hover:bg-surface-muted focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/40"
    >
      <Building2 className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
      <span className="min-w-0 flex-1 space-y-0.5">
        <span className="block truncate text-sm font-medium text-foreground">{company.name}</span>
        <span className="block truncate text-xs text-muted-foreground">
          {[company.domain, place, company.ownerName ? `HubSpot: ${company.ownerName}` : null].filter(Boolean).join(' · ') || 'Sin datos'}
        </span>
      </span>
      {company.sellup.status === 'visible' ? (
        <Badge variant="success">En SellUp</Badge>
      ) : company.sellup.status === 'other_owner' ? (
        <Badge variant="neutral">De {company.sellup.ownerName ?? 'otra persona'}</Badge>
      ) : (
        <Badge variant="outline">Sólo HubSpot</Badge>
      )}
    </button>
  );
}
