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
import { ACCOUNT_COMMENTS_TAB_ID, useAccountComments } from './account-comments-context';
import { useAccountNotesLeaveGuard } from './account-notes-unsaved';

export interface AccountPageTabsProps {
  tabs: readonly UrlTab[];
  initialTab?: string;
  children: React.ReactNode;
}

export function AccountPageTabs({ tabs, initialTab, children }: AccountPageTabsProps) {
  const comments = useAccountComments();
  const { guard, dialog } = useAccountNotesLeaveGuard();
  const available = comments?.state.available === true;
  const allTabs = React.useMemo<UrlTab[]>(
    () =>
      available
        ? [...tabs, { id: ACCOUNT_COMMENTS_TAB_ID, label: 'Comentarios', count: comments?.openAlertCount ?? 0 }]
        : [...tabs],
    [tabs, available, comments?.openAlertCount],
  );
  return (
    <>
      <UrlTabs ariaLabel="Secciones de la empresa" tabs={allTabs} initialTab={initialTab} guardChange={guard}>
        {children}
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
