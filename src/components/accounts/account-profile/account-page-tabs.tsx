'use client';

/**
 * Pestañas de la PÁGINA de una empresa (propuesta 03-12): las de siempre + «Árbol» y, con la
 * migración 168 aplicada, «Comentarios» (con el contador de alertas abiertas), igual que la ficha.
 * Cambiar de pestaña con notas sin guardar pide confirmar.
 *
 * Propuesta 08-12: «Árbol» sale siempre (aunque no tenga empresas relacionadas) y trae el botón
 * «Buscar árbol», que abre Rumbo ya buscando.
 */

import * as React from 'react';
import { TabsContent } from '@/components/ui/tabs';
import { UrlTabs, type UrlTab } from '@/components/navigation/url-tabs';
import { RecordCommentsPanel } from '@/components/record-comments/record-comments-panel';
import { CorporateTreeTabContent, useCorporateTreeTab } from '@/components/prospect-batches/corporate-tree/candidate-corporate-tree-tab';
import { useAccountCorporateTreeSearch } from '@/components/prospect-batches/corporate-tree/account-corporate-tree-search';
import { useTreeCompanyNav } from '@/components/prospect-batches/corporate-tree/tree-company-nav';
import { CompanySearchesTabContent, useCompanyRelatedSearches } from '@/components/prospect-batches/rumbo-bulk/company-searches-tab';
import type { TreeCompanyOpenRequest } from '@/modules/prospect-batches/corporate-tree/tree-company-view';
import { ACCOUNT_COMMENTS_TAB_ID, useAccountComments } from './account-comments-context';
import { useAccountNotesLeaveGuard } from './account-notes-unsaved';

/** Grupo, filiales y otros países (AGENT1-CORPORATE-TREE-4) + asociadas en HubSpot. */
const ACCOUNT_TREE_TAB_ID = 'asociaciones';
/** Propuesta 15-12 (sección 9) — lo que Rumbo buscó de esta empresa. */
const ACCOUNT_COMPETITORS_TAB_ID = 'competidores';
const ACCOUNT_SUPPLIERS_TAB_ID = 'proveedores';

export interface AccountPageTabsProps {
  /** Para «Árbol»: lo que hay de la empresa en SellUp y HubSpot. */
  accountId: string;
  /** La empresa desde la que «Buscar árbol» parte (nombre, web y país). */
  company: { name: string; domain?: string | null; countryCode?: string | null };
  tabs: readonly UrlTab[];
  initialTab?: string;
  children: React.ReactNode;
}

export function AccountPageTabs({ accountId, company, tabs, initialTab, children }: AccountPageTabsProps) {
  const comments = useAccountComments();
  const corporateTree = useCorporateTreeTab({ accountId });
  const treeRoot = React.useMemo(
    () => ({
      name: company.name,
      website: company.domain ?? undefined,
      countryCode: company.countryCode ?? undefined,
      accountId,
    }),
    [company.name, company.domain, company.countryCode, accountId],
  );
  const treeSearch = useAccountCorporateTreeSearch({ root: treeRoot, reload: corporateTree.reload });
  // Propuesta 09-12 — en la página de la cuenta, la ficha de la empresa elegida sale como panel
  // encima; al volver se relee el árbol.
  const treeNav = useTreeCompanyNav();
  const reloadTree = corporateTree.reload;
  const openTreeCompany = React.useMemo(
    () =>
      treeNav
        ? (request: TreeCompanyOpenRequest) => treeNav.open(request, { fromName: company.name, onClosed: reloadTree })
        : null,
    [treeNav, company.name, reloadTree],
  );
  const competitorSearches = useCompanyRelatedSearches({ accountId, mode: 'competitors' });
  const supplierSearches = useCompanyRelatedSearches({ accountId, mode: 'suppliers' });
  const rumboCompany = React.useMemo(
    () => ({ name: company.name, domain: company.domain ?? null, countryCode: company.countryCode ?? null, accountId }),
    [company.name, company.domain, company.countryCode, accountId],
  );
  const competitorsCount = competitorSearches.state.kind === 'ready' ? competitorSearches.state.searches.length : 0;
  const suppliersVisible = supplierSearches.state.kind === 'ready' && supplierSearches.state.suppliersEnabled;
  const suppliersCount = supplierSearches.state.kind === 'ready' ? supplierSearches.state.searches.length : 0;
  const { guard, dialog } = useAccountNotesLeaveGuard();
  const available = comments?.state.available === true;
  const allTabs = React.useMemo<UrlTab[]>(
    () => [
      ...tabs,
      // Propuesta 08-12: «Árbol» sale siempre; vacía, invita a buscar el árbol.
      { id: ACCOUNT_TREE_TAB_ID, label: 'Árbol' },
      // Propuesta 15-12 — siempre visibles, como Árbol; «Proveedores» sólo con su bandera.
      { id: ACCOUNT_COMPETITORS_TAB_ID, label: 'Competidores', ...(competitorsCount > 0 ? { count: competitorsCount } : {}) },
      ...(suppliersVisible
        ? [{ id: ACCOUNT_SUPPLIERS_TAB_ID, label: 'Proveedores', ...(suppliersCount > 0 ? { count: suppliersCount } : {}) }]
        : []),
      ...(available ? [{ id: ACCOUNT_COMMENTS_TAB_ID, label: 'Comentarios', count: comments?.openAlertCount ?? 0 }] : []),
    ],
    [tabs, available, comments?.openAlertCount, competitorsCount, suppliersVisible, suppliersCount],
  );
  return (
    <>
      <UrlTabs ariaLabel="Secciones de la empresa" tabs={allTabs} initialTab={initialTab} guardChange={guard}>
        {children}
        <TabsContent value={ACCOUNT_TREE_TAB_ID}>
          <CorporateTreeTabContent state={corporateTree.state} search={treeSearch.search} onOpenCompany={openTreeCompany} />
        </TabsContent>
        <TabsContent value={ACCOUNT_COMPETITORS_TAB_ID}>
          <CompanySearchesTabContent mode="competitors" state={competitorSearches.state} company={rumboCompany} onOpenCompany={openTreeCompany} />
        </TabsContent>
        {suppliersVisible && (
          <TabsContent value={ACCOUNT_SUPPLIERS_TAB_ID}>
            <CompanySearchesTabContent mode="suppliers" state={supplierSearches.state} company={rumboCompany} onOpenCompany={openTreeCompany} />
          </TabsContent>
        )}
        {available && comments && (
          <TabsContent value={ACCOUNT_COMMENTS_TAB_ID}>
            <RecordCommentsPanel target="account" state={comments.state} preset={comments.preset} />
          </TabsContent>
        )}
      </UrlTabs>
      {dialog}
      {treeSearch.panel}
    </>
  );
}
