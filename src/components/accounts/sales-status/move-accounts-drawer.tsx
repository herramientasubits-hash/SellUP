'use client';

// «Mover a…» (propuesta 03-12, «Tus vistas»): un panel lateral con dos secciones.
//   · Estado — compartido con el equipo (No contesta, No le interesa…). Sale
//     de la Lista de empresas según el estado; NO se archiva.
//   · Tus vistas — carpetas tuyas («Prioridad diciembre»…). No cambian el estado.
// Lo usan la barra de selección de la tabla, el menú «⋯» de la fila y el chip de
// estado de la ficha.

import * as React from 'react';
import { toast } from 'sonner';
import { Check, Folder, FolderPlus, Tag } from '@/icons';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Spinner } from '@/components/feedback/spinner';
import { DrawerShell } from '@/components/shared/drawer-shell';
import { cn } from '@/lib/utils';
import {
  ACCOUNT_SALES_STATUS_CHIP_LABELS,
  ACCOUNT_VIEWS_MAX_PER_USER,
  ACCOUNT_VIEW_NAME_MAX,
  MANUAL_SALES_STATUSES,
  NOT_INTERESTED_REASONS,
  SALES_STATUSES_HIDDEN_FROM_MAIN,
  isHubSpotSalesStatus,
  type AccountSalesStatus,
  type ManualAccountSalesStatus,
} from '@/modules/accounts/sales-status';
import {
  clearAccountsSalesStatus,
  createAccountView,
  getMyAccountViewOptions,
  moveAccountsToView,
  removeAccountsFromViews,
  setAccountsSalesStatus,
  type MyAccountViewOption,
} from '@/modules/accounts/sales-status-actions';
import { announceAccountViewsChanged } from './account-views-events';

export interface MovableAccount {
  id: string;
  name: string;
  sales_status?: AccountSalesStatus | null;
  personal_view?: { id: string; name: string } | null;
}

export type MoveSection = 'status' | 'view';

interface MoveAccountsDrawerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  accounts: MovableAccount[];
  initialSection?: MoveSection;
  /** Tras mover con éxito (limpiar selección, refrescar). */
  onMoved?: () => void;
}

const STATUS_HINTS: Record<ManualAccountSalesStatus, string> = {
  in_conversation: 'Sigue en tu Lista de empresas.',
  meeting_scheduled: 'Sigue en tu Lista de empresas.',
  bad_timing: 'Sale de la lista y vuelve sola en la fecha que elijas.',
  no_answer: 'Sale de la lista.',
  not_interested: 'Sale de la lista; vuelve sola a los 120 días.',
};

function OptionRow({
  selected,
  onSelect,
  title,
  hint,
  icon: Icon,
  disabled,
}: {
  selected: boolean;
  onSelect: () => void;
  title: string;
  hint?: string;
  icon?: typeof Tag;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onSelect}
      disabled={disabled}
      aria-pressed={selected}
      className={cn(
        'flex w-full items-center gap-3 rounded-md border border-border/60 bg-card px-3 py-2 text-left text-sm transition-colors hover:bg-surface-muted focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50',
        selected && 'border-primary/40 bg-primary/5',
      )}
    >
      {Icon ? <Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" /> : null}
      <span className="flex min-w-0 flex-1 flex-col">
        <span className={cn('truncate font-medium text-foreground', selected && 'text-primary')}>{title}</span>
        {hint ? <span className="truncate text-xs text-muted-foreground">{hint}</span> : null}
      </span>
      <Check aria-hidden className={cn('size-4 shrink-0 text-primary', !selected && 'invisible')} />
    </button>
  );
}

export function MoveAccountsDrawer({ open, onOpenChange, accounts, initialSection = 'status', onMoved }: MoveAccountsDrawerProps) {
  const [section, setSection] = React.useState<MoveSection>(initialSection);
  const [pending, setPending] = React.useState(false);

  // Estado
  const [status, setStatus] = React.useState<ManualAccountSalesStatus | null>(null);
  const [date, setDate] = React.useState('');
  const [attempts, setAttempts] = React.useState('');
  const [reason, setReason] = React.useState<string | null>(null);
  const [note, setNote] = React.useState('');

  // Tus vistas
  const [views, setViews] = React.useState<MyAccountViewOption[] | null>(null);
  const [viewsAvailable, setViewsAvailable] = React.useState(true);
  const [viewId, setViewId] = React.useState<string | null>(null);
  const [creating, setCreating] = React.useState(false);
  const [newName, setNewName] = React.useState('');
  const [newHide, setNewHide] = React.useState(false);

  // Cada apertura empieza limpia, en la sección pedida.
  const [openedFor, setOpenedFor] = React.useState<string | null>(null);
  const openKey = open ? `${initialSection}:${accounts.map((a) => a.id).join(',')}` : null;
  if (openKey !== openedFor) {
    setOpenedFor(openKey);
    if (openKey) {
      setSection(initialSection);
      setStatus(null);
      setDate('');
      setAttempts('');
      setReason(null);
      setNote('');
      setViewId(null);
      setCreating(false);
      setNewName('');
      setNewHide(false);
    }
  }

  React.useEffect(() => {
    if (!open) return;
    let cancelled = false;
    getMyAccountViewOptions()
      .then((result) => {
        if (cancelled) return;
        setViewsAvailable(result.available);
        setViews(result.views);
      })
      .catch(() => {
        if (!cancelled) setViews([]);
      });
    return () => {
      cancelled = true;
    };
  }, [open]);

  const count = accounts.length;
  const ids = accounts.map((a) => a.id);
  const title = count === 1 ? `Mover «${accounts[0]?.name ?? ''}»` : `Mover ${count} empresas`;
  const hubspotLocked = accounts.filter((a) => isHubSpotSalesStatus(a.sales_status)).length;
  const withStatus = accounts.filter((a) => a.sales_status && !isHubSpotSalesStatus(a.sales_status)).length;
  const inAView = accounts.filter((a) => a.personal_view).length;

  function close() {
    if (pending) return;
    onOpenChange(false);
  }

  function done(message: string) {
    toast.success(message);
    announceAccountViewsChanged();
    onOpenChange(false);
    onMoved?.();
  }

  async function run(action: () => Promise<void>) {
    if (pending) return;
    setPending(true);
    try {
      await action();
    } catch {
      toast.error('No se pudo mover. Inténtalo de nuevo.');
    } finally {
      setPending(false);
    }
  }

  const confirmStatus = () =>
    run(async () => {
      if (!status) return;
      const result = await setAccountsSalesStatus(ids, {
        status,
        date: date || null,
        attempts: attempts ? Number(attempts) : null,
        reason,
        note,
      });
      if (!result.success) {
        toast.error(result.error);
        return;
      }
      const label = ACCOUNT_SALES_STATUS_CHIP_LABELS[status];
      const skipped = result.skipped > 0 ? ` (${result.skipped} no se cambiaron: su estado lo pone HubSpot)` : '';
      done(result.changed === 1 ? `Empresa en «${label}»${skipped}` : `${result.changed} empresas en «${label}»${skipped}`);
    });

  const clearStatus = () =>
    run(async () => {
      const result = await clearAccountsSalesStatus(ids);
      if (!result.success) {
        toast.error(result.error);
        return;
      }
      done(result.changed === 1 ? 'Volvió a la Lista de empresas' : `${result.changed} empresas volvieron a la Lista de empresas`);
    });

  const confirmView = () =>
    run(async () => {
      if (!viewId) return;
      const view = views?.find((v) => v.id === viewId);
      const result = await moveAccountsToView(ids, viewId);
      if (!result.success) {
        toast.error(result.error);
        return;
      }
      done(result.moved === 1 ? `Empresa en «${view?.name ?? 'tu vista'}»` : `${result.moved} empresas en «${view?.name ?? 'tu vista'}»`);
    });

  const removeFromView = () =>
    run(async () => {
      const result = await removeAccountsFromViews(ids);
      if (!result.success) {
        toast.error(result.error);
        return;
      }
      done(result.moved === 1 ? 'Salió de tu vista' : `${result.moved} empresas salieron de tus vistas`);
    });

  const createView = () =>
    run(async () => {
      const result = await createAccountView({ name: newName, hideFromMainList: newHide });
      if (!result.success) {
        toast.error(result.error);
        return;
      }
      setViews((current) => [...(current ?? []), result.view]);
      setViewId(result.view.id);
      setCreating(false);
      setNewName('');
      setNewHide(false);
      announceAccountViewsChanged();
    });

  const today = new Date().toISOString().slice(0, 10);
  const statusReady =
    status !== null &&
    (status !== 'bad_timing' || date > today) &&
    (status !== 'not_interested' || (reason !== null && (reason !== 'other' || note.trim().length > 0)));

  const actions =
    section === 'status' ? (
      <>
        {withStatus > 0 ? (
          <Button variant="ghost" onClick={clearStatus} disabled={pending} className="mr-auto">
            Quitar estado
          </Button>
        ) : null}
        <Button variant="outline" onClick={close} disabled={pending}>
          Cancelar
        </Button>
        <Button onClick={confirmStatus} disabled={!statusReady || pending || hubspotLocked === count}>
          {pending && <Spinner size="sm" tone="inverse" decorative />}
          Cambiar estado
        </Button>
      </>
    ) : (
      <>
        {inAView > 0 ? (
          <Button variant="ghost" onClick={removeFromView} disabled={pending} className="mr-auto">
            Quitar de tu vista
          </Button>
        ) : null}
        <Button variant="outline" onClick={close} disabled={pending}>
          Cancelar
        </Button>
        <Button onClick={confirmView} disabled={!viewId || pending}>
          {pending && <Spinner size="sm" tone="inverse" decorative />}
          {viewId ? `Mover a «${views?.find((v) => v.id === viewId)?.name ?? ''}»` : 'Mover'}
        </Button>
      </>
    );

  return (
    <DrawerShell
      open={open}
      onOpenChange={(next) => !next && close()}
      title={title}
      description="El estado lo ve todo el equipo. Tus vistas son solo tuyas. Ninguno archiva la empresa."
      icon={<Folder className="h-4 w-4" />}
      size="md"
      actions={actions}
    >
      <div className="flex flex-col gap-4 px-6 py-5">
        <Tabs value={section} onValueChange={(value) => setSection(value as MoveSection)}>
          <TabsList variant="segmented">
            <TabsTrigger value="status">Estado</TabsTrigger>
            <TabsTrigger value="view">Tus vistas</TabsTrigger>
          </TabsList>
        </Tabs>

        {section === 'status' ? (
          <div className="flex flex-col gap-3">
            {hubspotLocked > 0 ? (
              <p className="rounded-md bg-surface-muted px-3 py-2 text-xs text-muted-foreground">
                {hubspotLocked === count
                  ? 'El estado de esta selección lo pone HubSpot (negocio abierto o cliente): no se cambia a mano.'
                  : `${hubspotLocked} de las empresas tienen su estado desde HubSpot y no se cambiarán.`}
              </p>
            ) : null}
            <div className="flex flex-col gap-1.5" role="group" aria-label="Estado">
              {MANUAL_SALES_STATUSES.map((value) => (
                <OptionRow
                  key={value}
                  selected={status === value}
                  onSelect={() => setStatus(value)}
                  title={ACCOUNT_SALES_STATUS_CHIP_LABELS[value]}
                  hint={STATUS_HINTS[value]}
                  icon={Tag}
                />
              ))}
            </div>

            {status === 'bad_timing' || status === 'meeting_scheduled' ? (
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="move-status-date">
                  {status === 'bad_timing' ? 'Fecha para retomar' : 'Fecha de la reunión (opcional)'}
                </Label>
                <Input id="move-status-date" type="date" min={status === 'bad_timing' ? today : undefined} value={date} onChange={(e) => setDate(e.target.value)} />
              </div>
            ) : null}

            {status === 'no_answer' ? (
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="move-status-attempts">Intentos (opcional)</Label>
                <Input id="move-status-attempts" type="number" min={1} max={99} value={attempts} onChange={(e) => setAttempts(e.target.value)} />
              </div>
            ) : null}

            {status === 'not_interested' ? (
              <div className="flex flex-col gap-1.5" role="group" aria-label="Motivo">
                <Label>Motivo</Label>
                <div className="flex flex-wrap gap-1.5">
                  {NOT_INTERESTED_REASONS.map((option) => (
                    <Button
                      key={option.value}
                      type="button"
                      size="sm"
                      variant={reason === option.value ? 'default' : 'outline'}
                      aria-pressed={reason === option.value}
                      onClick={() => setReason(option.value)}
                    >
                      {option.label}
                    </Button>
                  ))}
                </div>
              </div>
            ) : null}

            {status ? (
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="move-status-note">
                  {status === 'not_interested' && reason === 'other' ? '¿Cuál es el motivo?' : 'Nota (opcional)'}
                </Label>
                <Textarea id="move-status-note" rows={2} maxLength={400} value={note} onChange={(e) => setNote(e.target.value)} />
              </div>
            ) : null}

            {status && (SALES_STATUSES_HIDDEN_FROM_MAIN as readonly string[]).includes(status) ? (
              <p className="text-xs text-muted-foreground">
                Sale de la Lista de empresas (no se archiva). La encuentras en «Estados › {ACCOUNT_SALES_STATUS_CHIP_LABELS[status]}».
              </p>
            ) : null}
          </div>
        ) : (
          <div className="flex flex-col gap-3">
            {!viewsAvailable ? (
              <p className="text-sm text-muted-foreground">«Tus vistas» todavía no están activas en este entorno.</p>
            ) : views === null ? (
              <div className="flex items-center gap-2 text-sm text-muted-foreground">
                <Spinner size="sm" decorative /> Cargando tus vistas…
              </div>
            ) : (
              <>
                {views.length === 0 && !creating ? (
                  <p className="text-sm text-muted-foreground">
                    Todavía no tienes vistas. Crea una para organizar tus empresas a tu manera: solo tú la ves.
                  </p>
                ) : null}
                <div className="flex flex-col gap-1.5" role="group" aria-label="Tus vistas">
                  {views.map((view) => (
                    <OptionRow
                      key={view.id}
                      selected={viewId === view.id}
                      onSelect={() => setViewId(view.id)}
                      title={view.name}
                      hint={view.hideFromMainList ? 'Las saca de tu Lista de empresas' : 'Siguen también en tu Lista de empresas'}
                      icon={Folder}
                    />
                  ))}
                </div>
                {creating ? (
                  <div className="flex flex-col gap-3 rounded-xl border border-border/60 bg-card p-3">
                    <div className="flex flex-col gap-1.5">
                      <Label htmlFor="move-new-view-name">Nombre de la vista</Label>
                      <Input
                        id="move-new-view-name"
                        autoFocus
                        maxLength={ACCOUNT_VIEW_NAME_MAX}
                        placeholder="Prioridad diciembre"
                        value={newName}
                        onChange={(e) => setNewName(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' && newName.trim()) {
                            e.preventDefault();
                            void createView();
                          }
                        }}
                      />
                    </div>
                    <label className="flex items-center gap-2 text-sm text-foreground">
                      <Switch checked={newHide} onCheckedChange={setNewHide} />
                      Sacar estas empresas de mi Lista de empresas
                    </label>
                    <div className="flex justify-end gap-2">
                      <Button variant="ghost" size="sm" onClick={() => setCreating(false)} disabled={pending}>
                        Cancelar
                      </Button>
                      <Button size="sm" onClick={createView} disabled={!newName.trim() || pending}>
                        Crear vista
                      </Button>
                    </div>
                  </div>
                ) : views.length < ACCOUNT_VIEWS_MAX_PER_USER ? (
                  <Button variant="outline" size="sm" className="self-start" onClick={() => setCreating(true)}>
                    <FolderPlus className="size-4" />
                    Nueva vista
                  </Button>
                ) : (
                  <p className="text-xs text-muted-foreground">Llegaste al tope de {ACCOUNT_VIEWS_MAX_PER_USER} vistas.</p>
                )}
                <p className="text-xs text-muted-foreground">
                  Una empresa está en una sola vista tuya: si ya estaba en otra, se mueve. No cambia su estado ni se ve en HubSpot.
                </p>
              </>
            )}
          </div>
        )}
      </div>
    </DrawerShell>
  );
}
