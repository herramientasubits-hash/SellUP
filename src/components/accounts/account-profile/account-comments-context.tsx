'use client';

/**
 * Comentarios y alertas (168) compartidos por las piezas de la PÁGINA de una empresa: los 💬 de
 * cada dato (franja y «Datos de la empresa») y la pestaña «Comentarios» leen el mismo estado,
 * como hoy en la ficha lateral (que tiene su propio `useRecordComments`).
 */

import * as React from 'react';
import { useRecordComments, type RecordCommentsState } from '@/components/record-comments/use-record-comments';
import type { CommentComposerPreset } from '@/components/record-comments/record-comments-panel';
import { FieldCommentMarker } from '@/components/record-comments/field-comment-marker';
import { selectUrlTab } from '@/components/navigation/url-tabs';
import type { RecordCommentFieldKey } from '@/modules/record-comments/types';
import type { AccountCommentMarker } from './account-profile-fields';

/** Pestaña «Comentarios» (sólo existe con la migración 168 aplicada). */
export const ACCOUNT_COMMENTS_TAB_ID = 'comentarios';

export interface AccountCommentsContextValue {
  state: RecordCommentsState;
  preset: CommentComposerPreset | null;
  openAlertCount: number;
  openComments: (fieldKey: RecordCommentFieldKey, fieldValue?: string | null) => void;
  marker: AccountCommentMarker;
}

const AccountCommentsContext = React.createContext<AccountCommentsContextValue | null>(null);

export function useAccountComments(): AccountCommentsContextValue | null {
  return React.useContext(AccountCommentsContext);
}

export function AccountCommentsProvider({ accountId, children }: { accountId: string; children: React.ReactNode }) {
  const state = useRecordComments('account', accountId);
  const [preset, setPreset] = React.useState<CommentComposerPreset | null>(null);
  const openComments = React.useCallback((fieldKey: RecordCommentFieldKey, fieldValue?: string | null) => {
    setPreset({ fieldKey, fieldValue: fieldValue ?? null, nonce: Date.now() });
    selectUrlTab(ACCOUNT_COMMENTS_TAB_ID);
  }, []);
  const openAlertCount = state.comments.filter((c) => c.kind === 'alert' && !c.resolvedAt).length;
  const value = React.useMemo<AccountCommentsContextValue>(
    () => ({
      state,
      preset,
      openAlertCount,
      openComments,
      marker: (fieldKey) =>
        state.available ? <FieldCommentMarker comments={state.comments} fieldKey={fieldKey} onOpen={openComments} /> : null,
    }),
    [state, preset, openAlertCount, openComments],
  );
  return <AccountCommentsContext.Provider value={value}>{children}</AccountCommentsContext.Provider>;
}
