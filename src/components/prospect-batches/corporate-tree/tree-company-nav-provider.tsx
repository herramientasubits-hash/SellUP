'use client';

/**
 * Propuesta 09-12 (árbol → ficha, Parte A) — la pila de fichas que se abren desde un árbol.
 *
 * Desde cualquier árbol (tarjeta «Árbol de X» de «Búsquedas», pestaña «Árbol» de la ficha de
 * «Por revisar», de la ficha de cuenta y de la página de cuenta) el nombre de una empresa abre
 * su ficha encima, sin salir de donde se está, con «← Volver a [empresa anterior]». Se puede
 * encadenar (A → B → C) y volver paso a paso; al volver a la ficha de origen se relee su árbol.
 *
 * Ver no da permiso de actuar: la ficha llega del servidor con `canDecide` / `canAct`. Si no le
 * toca, se abre en solo lectura con el aviso «La trabaja [responsable]…».
 */

import * as React from 'react';
import dynamic from 'next/dynamic';
import { toast } from 'sonner';
import { Building2, GitBranch, MapPin, PackageOpen, Target } from '@/icons';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { CorporateTreeTabContent, useCorporateTreeTab } from './candidate-corporate-tree-tab';
import { useAccountCorporateTreeSearch } from './account-corporate-tree-search';
import { CompanySearchesTabContent, useCompanyRelatedSearches } from '@/components/prospect-batches/rumbo-bulk/company-searches-tab';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { DrawerShell } from '@/components/shared/drawer-shell';
import { DrawerSection } from '@/components/shared/drawer-section';
import { ViewCompanyInHubSpotButton } from '@/components/hubspot/view-in-hubspot-button';
import { countryName } from '@/components/shared/table-cells';
import { getTreeCompanyForView } from '@/modules/prospect-batches/corporate-tree/tree-company-view-actions';
import {
  treeReadOnlyNotice,
  type TreeAccountPreview,
  type TreeCompanyOpenRequest,
  type TreeCompanyViewResult,
} from '@/modules/prospect-batches/corporate-tree/tree-company-view';
import type { ProspectCandidateWithReviewer } from '@/modules/prospect-batches/types';
import { TreeBackButton, TreeCompanyNavContext, type TreeCompanyNav, type TreeCompanyOpenOptions } from './tree-company-nav';

// Las fichas se cargan al abrir la primera desde un árbol: el proveedor vive en el layout y no
// debe sumar su peso a todas las páginas.
const CandidateDetailSheet = dynamic(
  () => import('@/components/prospect-batches/candidate-detail-sheet').then((m) => m.CandidateDetailSheet),
  { ssr: false },
);
const AccountDetailSheet = dynamic(
  () => import('@/components/accounts/account-detail-sheet').then((m) => m.AccountDetailSheet),
  { ssr: false },
);

type LoadedView = Extract<TreeCompanyViewResult, { ok: true }>;

interface StackEntry {
  key: number;
  request: TreeCompanyOpenRequest;
  /** De dónde viene («← Volver a …»). */
  fromName: string;
  view: LoadedView | null;
  /** «Aprobar» a la mano sólo la primera vez que se abre. */
  approveIntent: boolean;
}

const NOT_VISIBLE_MESSAGE = 'No puedes ver esa empresa desde este árbol.';
const NOT_DECIDE_MESSAGE = 'Solo su responsable puede aprobarla. Abre su nombre para verla.';

export function TreeCompanyNavProvider({ children }: { children: React.ReactNode }) {
  const [stack, setStack] = React.useState<StackEntry[]>([]);
  const onClosedRef = React.useRef<(() => void) | null>(null);
  const keyRef = React.useRef(0);

  const closeAll = React.useCallback(() => {
    setStack([]);
    const onClosed = onClosedRef.current;
    onClosedRef.current = null;
    onClosed?.();
  }, []);

  const back = React.useCallback(() => {
    // Volver desde la primera: se vuelve a la ficha de origen y se relee su árbol.
    if (stack.length <= 1) closeAll();
    else setStack((current) => current.slice(0, -1));
  }, [stack.length, closeAll]);

  const open = React.useCallback<TreeCompanyNav['open']>((request, options: TreeCompanyOpenOptions) => {
    const key = ++keyRef.current;
    setStack((current) => {
      if (current.length === 0) onClosedRef.current = options.onClosed ?? null;
      return [...current, { key, request, fromName: options.fromName, view: null, approveIntent: request.intent === 'approve' }];
    });
    const { target, treeBatchId } = request;
    void getTreeCompanyForView(
      target.kind === 'candidate'
        ? { candidateId: target.candidateId, treeBatchId }
        : { accountId: target.accountId, treeBatchId },
    )
      .then((view) => {
        const drop = (message: string) => {
          toast.info(message);
          setStack((current) => {
            const next = current.filter((entry) => entry.key !== key);
            // No se abrió nada: la ficha de origen no cambió, no hace falta releer su árbol.
            if (next.length === 0) onClosedRef.current = null;
            return next;
          });
        };
        if (!view.ok) return drop(NOT_VISIBLE_MESSAGE);
        // Clic en la etiqueta «Por revisar» sin poder decidir: no se abre nada.
        if (request.intent === 'approve' && view.kind === 'candidate' && !view.canDecide) return drop(NOT_DECIDE_MESSAGE);
        setStack((current) => current.map((entry) => (entry.key === key ? { ...entry, view } : entry)));
      })
      .catch(() => {
        toast.error('No pudimos abrir la ficha. Vuelve a intentarlo.');
        setStack((current) => {
          const next = current.filter((entry) => entry.key !== key);
          if (next.length === 0) onClosedRef.current = null;
          return next;
        });
      });
  }, []);

  const nav = React.useMemo<TreeCompanyNav>(() => ({ open }), [open]);
  const top = stack.at(-1) ?? null;

  const updateCandidate = React.useCallback((key: number, candidate: ProspectCandidateWithReviewer) => {
    setStack((current) =>
      current.map((entry) =>
        entry.key === key && entry.view?.kind === 'candidate' ? { ...entry, view: { ...entry.view, candidate } } : entry,
      ),
    );
  }, []);

  const consumeApproveIntent = React.useCallback((key: number) => {
    setStack((current) => current.map((entry) => (entry.key === key ? { ...entry, approveIntent: false } : entry)));
  }, []);

  return (
    <TreeCompanyNavContext.Provider value={nav}>
      {children}
      {top && (
        <TreeCompanyStackSheet
          key={top.key}
          entry={top}
          onBack={back}
          onClose={closeAll}
          onCandidateUpdated={(candidate) => updateCandidate(top.key, candidate)}
          onApproveIntentConsumed={() => consumeApproveIntent(top.key)}
        />
      )}
    </TreeCompanyNavContext.Provider>
  );
}

function TreeCompanyStackSheet({
  entry,
  onBack,
  onClose,
  onCandidateUpdated,
  onApproveIntentConsumed,
}: {
  entry: StackEntry;
  onBack: () => void;
  onClose: () => void;
  onCandidateUpdated: (candidate: ProspectCandidateWithReviewer) => void;
  onApproveIntentConsumed: () => void;
}) {
  const backTo = { label: entry.fromName, onBack };
  const { view, request } = entry;
  if (!view) {
    return (
      <DrawerShell
        open
        onOpenChange={(next) => !next && onClose()}
        side="right"
        className="w-full md:w-[70vw] lg:w-[50vw] lg:min-w-[720px] lg:max-w-[960px]"
        icon={<Building2 className="h-4 w-4" />}
        title={request.name}
        loading
      />
    );
  }
  if (view.kind === 'candidate') {
    return (
      <CandidateDetailSheet
        candidate={view.candidate}
        open
        onOpenChange={(next) => !next && onClose()}
        onCandidateUpdated={onCandidateUpdated}
        readOnly={!view.canDecide}
        ownerName={view.responsibleName}
        backTo={backTo}
        treeBatchId={request.treeBatchId}
        initialApproveIntent={entry.approveIntent && view.canDecide}
        onApproveIntentConsumed={onApproveIntentConsumed}
      />
    );
  }
  if (view.canAct) {
    return <AccountDetailSheet accountId={view.accountId} open onClose={onClose} backTo={backTo} />;
  }
  return <TreeAccountReadOnlySheet preview={view.preview} name={view.name} ownerName={view.ownerName} backTo={backTo} onClose={onClose} />;
}

/**
 * Una cuenta que la persona no puede abrir (es de otro equipo): lo que se sabe de ella, en solo
 * lectura, con «Ver en HubSpot». Sin acciones.
 */
function TreeAccountReadOnlySheet({
  preview,
  name,
  ownerName,
  backTo,
  onClose,
}: {
  preview: TreeAccountPreview | null;
  name: string;
  ownerName: string | null;
  backTo: { label: string; onBack: () => void };
  onClose: () => void;
}) {
  const rows: Array<[string, string | null]> = [
    ['Razón social', preview?.legalName ?? null],
    ['Dominio', preview?.domain ?? null],
    ['Página web', preview?.website ?? null],
    ['País', countryName(preview?.countryCode)],
    ['Ciudad', preview?.city ?? null],
    ['Industria', preview?.industry ?? null],
    ['Responsable', ownerName],
  ];
  return (
    <DrawerShell
      open
      onOpenChange={(next) => !next && onClose()}
      side="right"
      className="w-full sm:w-[58vw] sm:min-w-[660px] sm:!max-w-[900px]"
      icon={<Building2 className="h-4 w-4" />}
      title={name}
      titleBadge={<ViewCompanyInHubSpotButton hubspotCompanyId={preview?.hubspotCompanyId} />}
      description={
        preview?.countryCode ? (
          <span className="flex items-center gap-1">
            <MapPin className="h-3 w-3" aria-hidden="true" />
            {countryName(preview.countryCode)}
          </span>
        ) : undefined
      }
      headerActions={<TreeBackButton backTo={backTo} />}
    >
      <div className="space-y-4 px-7 py-6">
        <Alert variant="info" data-testid="tree-read-only-notice">
          <AlertDescription className="text-xs">{treeReadOnlyNotice(ownerName)}</AlertDescription>
        </Alert>
        <DrawerSection title="Datos de la empresa" icon={Building2}>
          <dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-2 text-sm">
            {rows.map(([label, value]) => (
              <React.Fragment key={label}>
                <dt className="text-muted-foreground">{label}</dt>
                <dd className="min-w-0 truncate text-foreground">{value ?? '—'}</dd>
              </React.Fragment>
            ))}
          </dl>
        </DrawerSection>
        {preview && <ReadOnlyCompanySearchTabs preview={preview} name={name} />}
      </div>
    </DrawerShell>
  );
}

/**
 * Propuesta 15-12 (sección 9) — la empresa de otra persona se abre en solo lectura, pero
 * Árbol, Competidores y Proveedores se ven completos y sus botones «Buscar…» quedan
 * activos (cualquier persona puede buscarlos). Siguen ocultos editar, aprobar, revelar y
 * buscar contactos.
 */
function ReadOnlyCompanySearchTabs({ preview, name }: { preview: TreeAccountPreview; name: string }) {
  const [tab, setTab] = React.useState('asociaciones');
  const tree = useCorporateTreeTab({ accountId: preview.id });
  const root = React.useMemo(
    () => ({ name, website: preview.domain ?? preview.website ?? undefined, countryCode: preview.countryCode ?? undefined, accountId: preview.id }),
    [name, preview.domain, preview.website, preview.countryCode, preview.id],
  );
  const treeSearch = useAccountCorporateTreeSearch({ root, reload: tree.reload, besideDetail: true });
  const competitors = useCompanyRelatedSearches({ accountId: preview.id, mode: 'competitors' });
  const suppliers = useCompanyRelatedSearches({ accountId: preview.id, mode: 'suppliers' });
  const suppliersVisible = suppliers.state.kind === 'ready' && suppliers.state.suppliersEnabled;
  const company = React.useMemo(
    () => ({ name, domain: preview.domain, countryCode: preview.countryCode, accountId: preview.id }),
    [name, preview.domain, preview.countryCode, preview.id],
  );
  return (
    <>
      <Tabs value={tab} onValueChange={setTab}>
        <TabsList variant="segmented" className="mb-2 max-w-full overflow-x-auto">
          <TabsTrigger value="asociaciones"><GitBranch className="h-4 w-4" /> Árbol</TabsTrigger>
          <TabsTrigger value="competidores"><Target className="h-4 w-4" /> Competidores</TabsTrigger>
          {suppliersVisible && <TabsTrigger value="proveedores"><PackageOpen className="h-4 w-4" /> Proveedores</TabsTrigger>}
        </TabsList>
        <TabsContent value="asociaciones">
          <CorporateTreeTabContent state={tree.state} search={treeSearch.search} />
        </TabsContent>
        <TabsContent value="competidores">
          <CompanySearchesTabContent mode="competitors" state={competitors.state} company={company} />
        </TabsContent>
        {suppliersVisible && (
          <TabsContent value="proveedores">
            <CompanySearchesTabContent mode="suppliers" state={suppliers.state} company={company} />
          </TabsContent>
        )}
      </Tabs>
      {treeSearch.panel}
    </>
  );
}
