'use client';

import * as React from 'react';
import Link from 'next/link';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { Skeleton } from '@/components/ui/skeleton';
import { ChevronDown, PackageOpen, Target } from '@/icons';
import { cn } from '@/lib/utils';
import { useRumboReferenceSearch, type RumboSearchCompany } from '@/components/ai/rumbo-search-menu';
import { useAgentRuns } from '@/modules/prospect-batches/agent-runs/agent-runs-client';
import type { TreeCompanyOpenRequest } from '@/modules/prospect-batches/corporate-tree/tree-company-view';
import { getCompanyRelatedSearches } from '@/modules/prospect-batches/reference-company/company-related-searches-actions';
import {
  companySearchesButtonLabel,
  companySearchesEmptyMessage,
  type CompanyRelatedSearch,
  type CompanySearchMode,
} from '@/modules/prospect-batches/reference-company/company-related-searches';
import { formatRumboBulkDate } from '@/modules/prospect-batches/rumbo-bulk/rumbo-bulk-view';
import { FoundCompaniesList } from './found-companies-list';

/**
 * Propuesta 15-12 (sección 9) — apartados «Competidores» y «Proveedores» de una empresa,
 * iguales en la ficha (ventana), en la página y en la ficha de «Por revisar».
 *
 *  - Vacía: «Rumbo todavía no ha buscado competidores de esta empresa.» + «Buscar competidores».
 *  - El botón abre Rumbo al lado con esta empresa ya puesta como referencia y sigue con sus
 *    preguntas (país, criterios) sin preguntar cuál.
 *  - Con búsquedas: una fila por búsqueda, más nueva arriba, con desplegable de lo encontrado.
 *  - Empresa de otra persona: se ve completa y el botón queda activo (ver no da permiso
 *    de actuar: cada empresa encontrada trae su solo lectura).
 *  - Al terminar una búsqueda de Rumbo, el apartado se recarga solo.
 */

export type CompanySearchesState =
  | { kind: 'loading' }
  | { kind: 'error'; message: string }
  | { kind: 'ready'; searches: CompanyRelatedSearch[]; suppliersEnabled: boolean };

export function useCompanyRelatedSearches(ref: {
  accountId?: string | null;
  candidateId?: string | null;
  mode: CompanySearchMode;
  /** Sólo se lee cuando la pestaña existe (ficha abierta). */
  enabled?: boolean;
}): { state: CompanySearchesState; reload: () => void } {
  const [state, setState] = React.useState<CompanySearchesState>({ kind: 'loading' });
  const [nonce, setNonce] = React.useState(0);
  const reload = React.useCallback(() => setNonce((n) => n + 1), []);
  const enabled = ref.enabled !== false && Boolean(ref.accountId || ref.candidateId);
  const key = `${ref.accountId ?? ''}:${ref.candidateId ?? ''}:${ref.mode}`;
  const loadedKey = React.useRef<string | null>(null);

  // Al terminar una búsqueda de Rumbo (en el Centro de procesos), se relee.
  const runs = useAgentRuns();
  const finishedSignal = runs.filter((run) => run.status === 'succeeded' || run.status === 'failed').length;
  const lastSignal = React.useRef(finishedSignal);
  React.useEffect(() => {
    if (finishedSignal !== lastSignal.current) {
      lastSignal.current = finishedSignal;
      reload();
    }
  }, [finishedSignal, reload]);

  React.useEffect(() => {
    if (!enabled) return;
    let alive = true;
    if (loadedKey.current !== key) {
      loadedKey.current = key;
      setState({ kind: 'loading' });
    }
    getCompanyRelatedSearches({ accountId: ref.accountId ?? null, candidateId: ref.candidateId ?? null, mode: ref.mode })
      .then((result) => {
        if (!alive) return;
        setState(result.ok ? { kind: 'ready', searches: result.searches, suppliersEnabled: result.suppliersEnabled } : { kind: 'error', message: result.message });
      })
      .catch(() => alive && setState({ kind: 'error', message: 'No pude leer las búsquedas de esta empresa.' }));
    return () => {
      alive = false;
    };
    // `key` resume accountId, candidateId y mode.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, enabled, nonce]);

  return { state, reload };
}

function SearchRow({
  search,
  defaultOpen,
  onOpenCompany,
}: {
  search: CompanyRelatedSearch;
  defaultOpen: boolean;
  onOpenCompany: ((request: TreeCompanyOpenRequest) => void) | null;
}) {
  const [open, setOpen] = React.useState(defaultOpen);
  const label = search.mode === 'competitors' ? 'Competidores' : 'Proveedores';
  const header = [label, formatRumboBulkDate(search.createdAt), search.countryLabels.join(', ') || null, search.createdByName ? `por ${search.createdByName}` : null]
    .filter(Boolean)
    .join(' · ');
  return (
    <Collapsible open={open} onOpenChange={setOpen} className="rounded-xl border border-border/60" data-testid="company-search-row">
      <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
        <CollapsibleTrigger
          render={
            <button
              type="button"
              className="flex min-w-0 flex-1 items-center gap-2 text-left text-sm font-medium text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
              aria-label={`${open ? 'Contraer' : 'Desplegar'}: ${header}`}
            />
          }
        >
          <ChevronDown className={cn('size-4 shrink-0 transition-transform duration-200', !open && '-rotate-90')} aria-hidden="true" />
          <span className="min-w-0 break-words">{header}</span>
        </CollapsibleTrigger>
        <div className="flex shrink-0 items-center gap-2 text-xs text-muted-foreground">
          <span className="tabular-nums">
            {search.found} {search.found === 1 ? 'encontrada' : 'encontradas'}
          </span>
          {search.matchedByName && <span title="Búsqueda anterior que sólo guardó el nombre de la empresa.">buscada por nombre</span>}
          <Button size="xs" variant="outline" asChild>
            <Link href={`/prospect-batches/${search.batchId}`}>Abrir búsqueda</Link>
          </Button>
        </div>
      </div>
      <CollapsibleContent>
        <div className="border-t border-border/60 px-3">
          <FoundCompaniesList companies={search.companies} batchId={search.batchId} onOpenCompany={onOpenCompany} />
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
}

export function CompanySearchesTabContent({
  mode,
  state,
  company,
  onOpenCompany = null,
}: {
  mode: CompanySearchMode;
  state: CompanySearchesState;
  /** La empresa desde la que «Buscar…» parte (nombre, web, país y su cuenta si la hay). */
  company: RumboSearchCompany | null;
  onOpenCompany?: ((request: TreeCompanyOpenRequest) => void) | null;
}) {
  const searchByReference = useRumboReferenceSearch();
  const Icon = mode === 'competitors' ? Target : PackageOpen;
  const button = company ? (
    <Button type="button" size="sm" variant="ai" onClick={() => searchByReference(mode, company)} data-testid={`company-search-${mode}`}>
      <Icon className="h-3.5 w-3.5" aria-hidden="true" />
      {companySearchesButtonLabel(mode)}
    </Button>
  ) : null;

  if (state.kind === 'loading') {
    return (
      <div className="space-y-2" aria-busy="true">
        <Skeleton className="h-5 w-40" />
        <Skeleton className="h-16 w-full" />
      </div>
    );
  }
  if (state.kind === 'error') {
    return (
      <Alert variant="destructive">
        <AlertDescription className="text-xs">{state.message}</AlertDescription>
      </Alert>
    );
  }
  if (state.searches.length === 0) {
    return (
      <div className="space-y-3">
        <p className="text-sm text-muted-foreground">{companySearchesEmptyMessage(mode)}</p>
        {button}
      </div>
    );
  }
  return (
    <div className="space-y-3">
      {button}
      {state.searches.map((search, index) => (
        <SearchRow key={search.batchId} search={search} defaultOpen={index === 0} onOpenCompany={onOpenCompany} />
      ))}
    </div>
  );
}
