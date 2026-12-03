'use client';

/**
 * «Notas» editables ahí mismo, en la ficha y en la página (propuesta 03-12).
 *
 *  - Lápiz en la cabecera (como «Datos de la empresa») y «Agregar nota» si no hay, sólo con
 *    permiso de edición.
 *  - Al editar: área de texto con el contenido, foco al final, Guardar / Cancelar.
 *    `Esc` cancela, `Ctrl/⌘ + Enter` guarda.
 *  - Vaciar el texto y guardar BORRA las notas. Hasta 5.000 caracteres.
 *  - Con cambios sin guardar, cambiar de pestaña o cerrar la ficha pide confirmar
 *    (`account-notes-unsaved.tsx`); recargar o salir de la página, el aviso del navegador.
 */

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { Tag } from '@/icons';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { saveAccountNotes } from '@/modules/accounts/actions';
import {
  ACCOUNT_NOTES_MAX_LENGTH,
  ACCOUNT_NOTES_TOO_LONG_MESSAGE,
  accountNotesChanged,
} from '@/modules/accounts/account-notes';
import { AddValueLink, EditPencilButton, ProfileSection, type AccountProfileSurface } from './account-profile-fields';
import { registerAccountNotesEditor } from './account-notes-unsaved';

export interface AccountNotesCardProps {
  accountId: string;
  notes: string | null | undefined;
  canEdit: boolean;
  surface?: AccountProfileSurface;
  className?: string;
  /** Tras guardar: la ficha actualiza su estado; la página refresca. */
  onSaved?: (notes: string | null) => void;
}

const NUMBER = new Intl.NumberFormat('es-CO');

export function AccountNotesCard({
  accountId,
  notes,
  canEdit,
  surface = 'sheet',
  className,
  onSaved,
}: AccountNotesCardProps) {
  // Lo guardado se ve de inmediato, sin esperar a que quien la usa vuelva a leer la empresa.
  const [shown, setShown] = React.useState<string | null>(notes ?? null);
  const [shownSource, setShownSource] = React.useState(notes ?? null);
  if ((notes ?? null) !== shownSource) {
    setShownSource(notes ?? null);
    setShown(notes ?? null);
  }

  const [editing, setEditing] = React.useState(false);
  const [draft, setDraft] = React.useState('');
  const [saving, setSaving] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const textareaRef = React.useRef<HTMLTextAreaElement>(null);
  const editorKey = React.useId();

  const dirty = editing && accountNotesChanged(shown, draft);

  const startEditing = () => {
    setDraft(shown ?? '');
    setError(null);
    setEditing(true);
  };
  const cancel = React.useCallback(() => {
    setEditing(false);
    setDraft('');
    setError(null);
  }, []);

  // Foco al final del texto al entrar a editar.
  React.useEffect(() => {
    if (!editing) return;
    const el = textareaRef.current;
    if (!el) return;
    el.focus();
    const end = el.value.length;
    el.setSelectionRange(end, end);
    // Sólo al entrar a editar.
  }, [editing]);

  // Cambios sin guardar: las pestañas y el cierre de la ficha preguntan antes.
  React.useEffect(() => registerAccountNotesEditor(editorKey, dirty, cancel), [editorKey, dirty, cancel]);

  // Recargar o salir de la página con cambios: el aviso del navegador.
  React.useEffect(() => {
    if (!dirty) return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [dirty]);

  const tooLong = draft.trim().length > ACCOUNT_NOTES_MAX_LENGTH;

  async function save() {
    if (saving) return;
    if (tooLong) {
      setError(ACCOUNT_NOTES_TOO_LONG_MESSAGE);
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const result = await saveAccountNotes(accountId, draft);
      if (!result.success) {
        setError(result.error);
        return;
      }
      setShown(result.notes);
      setEditing(false);
      setDraft('');
      toast.success('Notas guardadas');
      onSaved?.(result.notes);
    } catch {
      setError('No pudimos guardar las notas. Inténtalo de nuevo.');
    } finally {
      setSaving(false);
    }
  }

  function onKeyDown(event: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      if (!saving) cancel();
    } else if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      void save();
    }
  }

  return (
    <ProfileSection
      surface={surface}
      title="Notas"
      icon={Tag}
      className={className}
      testId="account-notes"
      action={canEdit && !editing ? <EditPencilButton label="Editar notas" onClick={startEditing} /> : undefined}
    >
      {editing ? (
        <div className="space-y-2">
          <Textarea
            ref={textareaRef}
            aria-label="Notas de la empresa"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={onKeyDown}
            disabled={saving}
            aria-invalid={tooLong || undefined}
            placeholder="Escribe lo que el equipo debe saber de esta empresa."
          />
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className={tooLong ? 'text-xs tabular-nums text-destructive' : 'text-xs tabular-nums text-muted-foreground'}>
              {NUMBER.format(draft.trim().length)} / {NUMBER.format(ACCOUNT_NOTES_MAX_LENGTH)}
            </span>
            <div className="flex items-center gap-2">
              <Button type="button" variant="outline" size="sm" onClick={cancel} disabled={saving}>
                Cancelar
              </Button>
              <Button type="button" size="sm" onClick={() => void save()} disabled={saving || tooLong}>
                {saving ? 'Guardando…' : 'Guardar'}
              </Button>
            </div>
          </div>
          {error && (
            <p role="alert" className="rounded-lg bg-destructive/10 px-3 py-1.5 text-xs font-medium text-destructive">
              {error}
            </p>
          )}
        </div>
      ) : shown ? (
        <p className="whitespace-pre-line break-words text-sm leading-relaxed text-foreground">{shown}</p>
      ) : (
        <p className="text-sm leading-relaxed text-muted-foreground">
          Sin notas todavía.
          {canEdit && (
            <>
              {' '}
              <AddValueLink label="nota" text="Agregar nota" testId="account-add-note" onClick={startEditing} />
            </>
          )}
        </p>
      )}
    </ProfileSection>
  );
}

/** Página: tras guardar, se vuelve a leer la empresa (`router.refresh()`). */
export function AccountPageNotesCard(props: Omit<AccountNotesCardProps, 'surface' | 'onSaved'>) {
  const router = useRouter();
  return <AccountNotesCard {...props} surface="page" onSaved={() => router.refresh()} />;
}
