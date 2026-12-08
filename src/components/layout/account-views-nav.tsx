"use client";

// Propuesta 03-12 («Tus vistas»): dentro de Empresas, debajo de «Lista de
// empresas», dos grupos plegables con conteos de tu alcance:
//
//   ▾ Estados      — vistas de estado, iguales para todos (no se renombran ni
//                    se borran). Negocio abierto y Cliente vienen de HubSpot.
//   ▾ Tus vistas   — las tuyas: Renombrar · Sacar o no de la lista · Eliminar,
//                    y «+ Nueva vista».
//
// Clic → la misma Lista de empresas filtrada (`?estado=` / `?vista=`). Los
// grupos recuerdan si quedaron abiertos. Si la base no tiene la migración 175,
// no se pinta nada.

import * as React from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { toast } from "sonner";
import { ChevronDown, EyeOff, MoreHorizontal, Pencil, Plus, Trash2 } from "@/icons";
import { cn } from "@/lib/utils";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { ConfirmDialog } from "@/components/shared/confirm-dialog";
import { SUB_ROW, SUB_ROW_ACTIVE } from "@/components/layout/sidebar-row-styles";
import {
  ACCOUNT_VIEWS_GROUP_LABELS,
  ACCOUNT_VIEWS_MAX_PER_USER,
  ACCOUNT_VIEW_NAME_MAX,
  EMPTY_ACCOUNT_VIEWS_MENU,
  accountsStatusHref,
  accountsViewHref,
  isAccountSalesStatus,
  isUuid,
  type AccountViewsMenu,
} from "@/modules/accounts/sales-status";
import {
  createAccountView,
  deleteAccountView,
  getAccountViewsMenu,
  renameAccountView,
  setAccountViewHideFromMain,
} from "@/modules/accounts/sales-status-actions";
import {
  announceAccountViewsChanged,
  onAccountViewsChanged,
} from "@/components/accounts/sales-status/account-views-events";

/** ¿La URL es un estado o una vista tuya de la Lista de empresas? */
export function isAccountsSubViewUrl(pathname: string, search: URLSearchParams): boolean {
  if (pathname !== "/accounts") return false;
  const tab = search.get("tab");
  if (tab && tab !== "empresas") return false;
  return isAccountSalesStatus(search.get("estado")) || search.get("estado") === "todas" || isUuid(search.get("vista"));
}

const GROUP_STORAGE_KEY = "sellup.sidebar.account-views.groups";

function readStoredGroups(): Record<string, boolean> {
  try {
    const raw = window.localStorage.getItem(GROUP_STORAGE_KEY);
    const parsed = raw ? (JSON.parse(raw) as unknown) : null;
    return parsed && typeof parsed === "object" ? (parsed as Record<string, boolean>) : {};
  } catch {
    return {};
  }
}

function storeGroups(groups: Record<string, boolean>): void {
  try {
    window.localStorage.setItem(GROUP_STORAGE_KEY, JSON.stringify(groups));
  } catch {
    // Sin almacenamiento (modo privado): se recuerda solo en esta pestaña.
  }
}

// Un caché del menú para no parpadear al navegar (cada página vuelve a contar).
let cachedMenu: AccountViewsMenu | null = null;

/** Fila de un grupo: más adentro que las vistas del módulo, con su propia guía. */
const NESTED_ROW = cn(SUB_ROW, "h-7 gap-2 pr-1.5 text-xs");
const NESTED_GUIDE_MARK =
  "before:absolute before:top-1/2 before:-left-[11px] before:h-3.5 before:w-0.5 before:-translate-y-1/2 before:rounded-full before:bg-primary";

function Count({ value }: { value: number }) {
  return <span className="ml-auto shrink-0 tabular-nums text-text-muted">{value}</span>;
}

function Group({
  id,
  label,
  open,
  onOpenChange,
  children,
}: {
  id: string;
  label: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  children: React.ReactNode;
}) {
  return (
    <Collapsible open={open} onOpenChange={onOpenChange} data-slot="sidebar-subgroup" data-group={id} className="min-w-0">
      <CollapsibleTrigger className={cn(SUB_ROW, "gap-1.5")}>
        <ChevronDown
          aria-hidden
          className={cn("size-3 shrink-0 text-text-muted transition-transform duration-200", !open && "-rotate-90")}
        />
        <span className="min-w-0 flex-1 truncate text-left">{label}</span>
      </CollapsibleTrigger>
      <CollapsibleContent role="group" aria-label={label} className="min-w-0">
        <div className="ml-3 flex min-w-0 flex-col gap-0.5 border-l border-sidebar-border py-0.5 pl-2.5">{children}</div>
      </CollapsibleContent>
    </Collapsible>
  );
}

export function AccountViewsNav({ onNavigate }: { onNavigate?: () => void }) {
  const pathname = usePathname() ?? "";
  const searchParams = useSearchParams();
  const router = useRouter();
  const [menu, setMenu] = React.useState<AccountViewsMenu | null>(cachedMenu);
  const [groups, setGroups] = React.useState<Record<string, boolean>>({ states: true, personal: true });
  const [creating, setCreating] = React.useState(false);
  const [newName, setNewName] = React.useState("");
  const [renamingId, setRenamingId] = React.useState<string | null>(null);
  const [renameValue, setRenameValue] = React.useState("");
  const [deleting, setDeleting] = React.useState<{ id: string; name: string } | null>(null);
  const [busy, setBusy] = React.useState(false);

  // Lo guardado se lee después de montar (en el servidor no hay almacenamiento).
  React.useEffect(() => {
    const stored = readStoredGroups();
    // Rationale: lee el almacenamiento UNA vez al montar.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setGroups((current) => ({ ...current, ...stored }));
  }, []);

  const setGroupOpen = (id: string, open: boolean) =>
    setGroups((current) => {
      const next = { ...current, [id]: open };
      storeGroups(next);
      return next;
    });

  const reload = React.useCallback(() => {
    getAccountViewsMenu()
      .then((next) => {
        cachedMenu = next;
        setMenu(next);
      })
      .catch(() => {
        setMenu((current) => current ?? EMPTY_ACCOUNT_VIEWS_MENU);
      });
  }, []);

  const searchKey = searchParams?.toString() ?? "";
  React.useEffect(() => {
    reload();
  }, [reload, pathname, searchKey]);
  React.useEffect(() => onAccountViewsChanged(reload), [reload]);

  if (!menu?.available) return null;

  const inList = pathname === "/accounts" && (!searchParams?.get("tab") || searchParams.get("tab") === "empresas");
  const activeStatus = inList ? searchParams?.get("estado") : null;
  const activeView = inList ? searchParams?.get("vista") : null;

  async function act(action: () => Promise<{ success: boolean; error?: string }>, ok?: string) {
    if (busy) return false;
    setBusy(true);
    try {
      const result = await action();
      if (!result.success) {
        toast.error(result.error ?? "No se pudo guardar.");
        return false;
      }
      if (ok) toast.success(ok);
      announceAccountViewsChanged();
      router.refresh();
      return true;
    } catch {
      toast.error("No se pudo guardar. Inténtalo de nuevo.");
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function submitNew() {
    const name = newName.trim();
    if (!name) {
      setCreating(false);
      return;
    }
    const done = await act(() => createAccountView({ name }), `Vista «${name}» creada`);
    if (done) {
      setCreating(false);
      setNewName("");
    }
  }

  async function submitRename(id: string) {
    const name = renameValue.trim();
    const done = name ? await act(() => renameAccountView(id, name)) : true;
    if (done) setRenamingId(null);
  }

  return (
    <>
      <Group
        id="states"
        label={ACCOUNT_VIEWS_GROUP_LABELS.states}
        open={groups.states !== false}
        onOpenChange={(open) => setGroupOpen("states", open)}
      >
        {menu.states.map((entry) => {
          const current = activeStatus === entry.status;
          return (
            <Link
              key={entry.status}
              href={accountsStatusHref(entry.status)}
              onClick={onNavigate}
              aria-current={current ? "page" : undefined}
              title={entry.fromHubSpot ? "Lo pone HubSpot" : undefined}
              className={cn(NESTED_ROW, current && cn(SUB_ROW_ACTIVE, NESTED_GUIDE_MARK))}
            >
              <span className="min-w-0 flex-1 truncate text-left">{entry.label}</span>
              {entry.fromHubSpot ? <span className="shrink-0 text-text-muted">HubSpot</span> : null}
              <Count value={entry.count} />
            </Link>
          );
        })}
      </Group>

      <Group
        id="personal"
        label={ACCOUNT_VIEWS_GROUP_LABELS.personal}
        open={groups.personal !== false}
        onOpenChange={(open) => setGroupOpen("personal", open)}
      >
        {menu.views.map((view) => {
          const current = activeView === view.id;
          if (renamingId === view.id) {
            return (
              <Input
                key={view.id}
                inputSize="sm"
                autoFocus
                aria-label={`Nuevo nombre de «${view.name}»`}
                maxLength={ACCOUNT_VIEW_NAME_MAX}
                value={renameValue}
                disabled={busy}
                onChange={(e) => setRenameValue(e.target.value)}
                onBlur={() => void submitRename(view.id)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    void submitRename(view.id);
                  }
                  if (e.key === "Escape") setRenamingId(null);
                }}
              />
            );
          }
          return (
            <div key={view.id} className="group/view relative flex min-w-0 items-center">
              <Link
                href={accountsViewHref(view.id)}
                onClick={onNavigate}
                aria-current={current ? "page" : undefined}
                className={cn(NESTED_ROW, "pr-7", current && cn(SUB_ROW_ACTIVE, NESTED_GUIDE_MARK))}
              >
                <span className="min-w-0 flex-1 truncate text-left">{view.name}</span>
                {view.hideFromMainList ? (
                  <EyeOff aria-label="Fuera de tu Lista de empresas" className="size-3 shrink-0 text-text-muted" />
                ) : null}
                <Count value={view.count} />
              </Link>
              <DropdownMenu>
                <DropdownMenuTrigger
                  render={
                    <button
                      type="button"
                      aria-label={`Más acciones de «${view.name}»`}
                      className="absolute right-0.5 flex size-6 items-center justify-center rounded-md text-text-muted opacity-0 transition-opacity hover:bg-sidebar-accent hover:text-sidebar-foreground focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 group-hover/view:opacity-100 data-[popup-open]:opacity-100"
                    >
                      <MoreHorizontal className="size-3.5" />
                    </button>
                  }
                />
                <DropdownMenuContent align="start" side="right">
                  <DropdownMenuItem
                    onClick={() => {
                      setRenameValue(view.name);
                      setRenamingId(view.id);
                    }}
                  >
                    <Pencil className="h-3.5 w-3.5" />
                    Renombrar
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    onClick={() =>
                      void act(
                        () => setAccountViewHideFromMain(view.id, !view.hideFromMainList),
                        view.hideFromMainList
                          ? `Las empresas de «${view.name}» vuelven a tu Lista de empresas`
                          : `Las empresas de «${view.name}» salen de tu Lista de empresas`,
                      )
                    }
                  >
                    <EyeOff className="h-3.5 w-3.5" />
                    {view.hideFromMainList ? "Mostrar también en la Lista de empresas" : "Sacar de la Lista de empresas"}
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem variant="destructive" onClick={() => setDeleting({ id: view.id, name: view.name })}>
                    <Trash2 className="h-3.5 w-3.5" />
                    Eliminar
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          );
        })}

        {creating ? (
          <Input
            inputSize="sm"
            autoFocus
            aria-label="Nombre de la nueva vista"
            placeholder="Nombre de la vista"
            maxLength={ACCOUNT_VIEW_NAME_MAX}
            value={newName}
            disabled={busy}
            onChange={(e) => setNewName(e.target.value)}
            onBlur={() => void submitNew()}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                void submitNew();
              }
              if (e.key === "Escape") {
                setCreating(false);
                setNewName("");
              }
            }}
          />
        ) : menu.views.length < ACCOUNT_VIEWS_MAX_PER_USER ? (
          <button type="button" onClick={() => setCreating(true)} className={cn(NESTED_ROW, "text-text-muted")}>
            <Plus aria-hidden className="size-3.5 shrink-0" />
            <span className="min-w-0 flex-1 truncate text-left">Nueva vista</span>
          </button>
        ) : null}
      </Group>

      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(open) => !open && setDeleting(null)}
        variant="destructive"
        icon={Trash2}
        title="Eliminar vista"
        description={
          deleting
            ? `«${deleting.name}» deja de existir. Sus empresas no se borran ni se archivan: vuelven a tu Lista de empresas.`
            : undefined
        }
        confirmLabel="Eliminar vista"
        loading={busy}
        onConfirm={async () => {
          if (!deleting) return;
          const target = deleting;
          const done = await act(() => deleteAccountView(target.id), `Vista «${target.name}» eliminada`);
          if (done) {
            setDeleting(null);
            if (activeView === target.id) router.push("/accounts?tab=empresas");
          }
        }}
      />
    </>
  );
}
