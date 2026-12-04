'use client';

/**
 * Pestañas de la PÁGINA de una empresa (propuesta 03-12): las de siempre + «Árbol» y, con la
 * migración 168 aplicada, «Comentarios» (con el contador de alertas abiertas), igual que la ficha.
 * Cambiar de pestaña con notas sin guardar pide confirmar.
 */

import * as React from 'react';
import { TabsContent } from '@/components/ui/tabs';
import { UrlTabs, type UrlTab } from '@/components/navigation/url-tabs';
import { RecordCommentsPanel } from '@/components/record-comments/record-comments-panel';
import { CorporateTreeTabContent, useCorporateTreeTab } from '@/components/prospect-batches/corporate-tree/candidate-corporate-tree-tab';
import { ACCOUNT_COMMENTS_TAB_ID, useAccountComments } from './account-comments-context';
import { useAccountNotesLeaveGuard } from './account-notes-unsaved';

/** Grupo, filiales y otros países (AGENT1-CORPORATE-TREE-4) + asociadas en HubSpot. */
const ACCOUNT_TREE_TAB_ID = 'asociaciones';

export interface AccountPageTabsProps {
  /** Para «Árbol»: se muestra sólo si la empresa tiene empresas relacionadas (dueña 04-12). */
  accountId: string;
  tabs: readonly UrlTab[];
  initialTab?: string;
  children: React.ReactNode;
}

export function AccountPageTabs({ accountId, tabs, initialTab, children }: AccountPageTabsProps) {
  const comments = useAccountComments();
  const corporateTree = useCorporateTreeTab({ accountId });
  const treeVisible = corporateTree.visible;
  const { guard, dialog } = useAccountNotesLeaveGuard();
  const available = comments?.state.available === true;
  const allTabs = React.useMemo<UrlTab[]>(
    () => [
      ...tabs,
      ...(treeVisible ? [{ id: ACCOUNT_TREE_TAB_ID, label: 'Árbol' }] : []),
      ...(available ? [{ id: ACCOUNT_COMMENTS_TAB_ID, label: 'Comentarios', count: comments?.openAlertCount ?? 0 }] : []),
    ],
    [tabs, treeVisible, available, comments?.openAlertCount],
  );
  return (
    <>
      <UrlTabs ariaLabel="Secciones de la empresa" tabs={allTabs} initialTab={initialTab} guardChange={guard}>
        {children}
        {treeVisible && (
          <TabsContent value={ACCOUNT_TREE_TAB_ID}>
            <CorporateTreeTabContent state={corporateTree.state} />
          </TabsContent>
        )}
        {available && comments && (
          <TabsContent value={ACCOUNT_COMMENTS_TAB_ID}>
            <RecordCommentsPanel target="account" state={comments.state} preset={comments.preset} />
          </TabsContent>
        )}
      </UrlTabs>
      {dialog}
    </>
  );
}
