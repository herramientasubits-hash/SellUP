'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { MoreHorizontal, Pencil, Archive, RotateCcw } from "@/icons";
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import type { InternalUserOption } from '@/modules/accounts/types';
import { AccountEditDrawer } from './account-edit-drawer';
import { ArchiveAccountDialog } from './archive-account-dialog';
import { RestoreAccountDialog } from './restore-account-dialog';
import type { AccountEditFocusField } from '@/modules/accounts/account-profile-edit';
import { onAccountEditRequest } from '@/modules/accounts/account-edit-request-link';

interface AccountDetailActionsProps {
  accountId: string;
  users: InternalUserOption[];
  /**
   * Avisa de que la empresa cambió (al cerrar el editor). Quien muestra la empresa con datos cargados
   * en el cliente (el panel lateral) la usa para volver a leerlos; la página de
   * detalle no la necesita porque `router.refresh()` ya la repinta.
   */
  onChanged?: () => void;
  /**
   * Avisa de que la empresa se archivó. Con ella el menú NO navega a la lista:
   * quien lo aloja decide (el panel lateral se cierra).
   */
  onArchived?: () => void;
  /** La empresa está archivada: en vez de «Archivar», «Restaurar». */
  archived?: boolean;
  /**
   * Ficha de empresa (02-12): ¿puede editarla? Sin permiso no aparece «Editar empresa» ni se
   * atienden los «Agregar» de la ficha. El servidor lo exige igual al guardar.
   */
  canEdit?: boolean;
  /** Abrir el editor al montar (la página con `?editar=`): campo a enfocar, o `null` sin foco. */
  initialEditField?: AccountEditFocusField | null;
}

/**
 * El menú «Más acciones» de la empresa: editar y archivar (o restaurar, si ya está archivada). El estado ya no se cambia
 * a mano: avanza con lo que hacen los agentes (Agente 3: «Investigación en curso» y
 * «Lista para contacto»).
 */
export function AccountDetailActions({
  accountId,
  users,
  onChanged,
  onArchived,
  archived = false,
  canEdit = true,
  initialEditField,
}: AccountDetailActionsProps) {
  const router = useRouter();
  // Archivar y restaurar: cualquier usuario, sobre las empresas de su alcance (dueña 25-11).
  // Quien ve la ficha ya está en su alcance; el servidor y la RLS lo exigen igual.
  const [editOpen, setEditOpen] = React.useState(canEdit && initialEditField !== undefined);
  const [editFocus, setEditFocus] = React.useState<AccountEditFocusField | null>(initialEditField ?? null);

  // «Agregar» y el lápiz de la ficha, y «Agregar» del aviso de una búsqueda: abren este editor.
  React.useEffect(() => {
    if (!canEdit) return undefined;
    return onAccountEditRequest(accountId, (field) => {
      setEditFocus(field);
      setEditOpen(true);
    });
  }, [accountId, canEdit]);

  function openEditor() {
    setEditFocus(null);
    setEditOpen(true);
  }
  const [archiveOpen, setArchiveOpen] = React.useState(false);
  const [restoreOpen, setRestoreOpen] = React.useState(false);

  function handleRestored() {
    router.refresh();
    onChanged?.();
  }

  function handleArchived() {
    if (onArchived) {
      router.refresh();
      onArchived();
    } else {
      router.push('/accounts');
    }
  }

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button type="button" variant="outline" size="icon-sm">
              <MoreHorizontal className="h-4 w-4 text-muted-foreground" />
              <span className="sr-only">Más acciones de la empresa</span>
            </Button>
          }
        />
        <DropdownMenuContent align="end">
          {canEdit ? (
            <DropdownMenuItem onClick={openEditor}>
              <Pencil className="h-3.5 w-3.5" />
              Editar empresa
            </DropdownMenuItem>
          ) : null}
          {archived ? (
            <>
              {canEdit ? <DropdownMenuSeparator /> : null}
              <DropdownMenuItem onClick={() => setRestoreOpen(true)}>
                <RotateCcw className="h-3.5 w-3.5" />
                Restaurar empresa
              </DropdownMenuItem>
            </>
          ) : null}
          {!archived ? (
            <>
              {canEdit ? <DropdownMenuSeparator /> : null}
              <DropdownMenuItem variant="destructive" onClick={() => setArchiveOpen(true)}>
                <Archive className="h-3.5 w-3.5" />
                Archivar empresa
              </DropdownMenuItem>
            </>
          ) : null}
        </DropdownMenuContent>
      </DropdownMenu>

      <AccountEditDrawer
        accountId={accountId}
        users={users}
        focusField={editFocus}
        open={editOpen && canEdit}
        onOpenChange={(nextOpen) => {
          setEditOpen(nextOpen);
          // Al cerrar el editor, quien aloja el menú vuelve a leer la empresa.
          if (!nextOpen) onChanged?.();
        }}
      />

      <ArchiveAccountDialog
        accountId={archiveOpen ? accountId : null}
        onClose={() => setArchiveOpen(false)}
        onArchived={handleArchived}
      />

      <RestoreAccountDialog
        accountId={restoreOpen ? accountId : null}
        onClose={() => setRestoreOpen(false)}
        onRestored={handleRestored}
      />
    </>
  );
}
