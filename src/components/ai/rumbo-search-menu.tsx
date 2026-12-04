'use client';

/**
 * «Buscar con Rumbo IA» — UN solo botón desplegable en la vista de una empresa
 * (feedback de vendedores 04-12), en vez de un botón por agente.
 *
 * Reúne lo que Rumbo puede hacer a partir de esa empresa:
 * - Agente 2: buscar sus contactos.
 * - Agente 3: preparar el primer contacto.
 * - Agente 1: buscar su árbol (grupo, filiales, otros países), sus competidores y
 *   sus proveedores. Estas tres valen para CUALQUIER empresa, también una de HubSpot
 *   que lleve otra persona: no se toma esa empresa, se buscan otras que sí se pueden
 *   tomar (las resultantes pasan por «una empresa, un vendedor» como siempre).
 *
 * Muestra el estado de lo que corre para esa empresa («En curso», «Listo», «Falló»).
 */

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { ChevronDown, GitBranch, PackageOpen, PhoneCall, Target, UserSearch } from '@/icons';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { StatusBadge } from '@/components/data-display/status-badge';
import { Spinner } from '@/components/feedback/spinner';
import { RumboIcon } from '@/components/chat/chat-mark';
import { RUMBO_ACTION_LABELS } from '@/components/ai/rumbo-labels';
import { useCorporateTreeAction } from '@/components/prospect-batches/corporate-tree/corporate-tree-search-panel';
import { useContactSearchRuns } from '@/modules/contact-enrichment/contact-search-runs-client';
import { useFirstContactRuns } from '@/modules/speech/first-contact-runs-client';
import {
  referenceSearchFallbackHref,
  requestOpenReferenceSearchInChat,
  type ReferenceSearchMode,
} from '@/modules/prospect-batches/agent-runs/agent-chat-events';

export interface RumboSearchCompany {
  name: string;
  domain?: string | null;
  countryCode?: string | null;
  /** Cuenta de SellUp, si la hay (y está en el alcance de quien mira). */
  accountId?: string | null;
}

interface RumboSearchMenuProps {
  company: RumboSearchCompany;
  /** Agente 2. Sin él (archivada, de otra persona) no se ofrece. */
  onFindContacts?: (() => void) | null;
  /** Agente 3. Sin él (apagado, archivada, de otra persona) no se ofrece. */
  onFirstContact?: (() => void) | null;
  /** «Preparar primer contacto» o «Nueva preparación». */
  firstContactLabel?: string;
  /** Algo de la ficha está ocupado (se está trayendo la empresa…). */
  busy?: boolean;
  /** `ai` cuando es LA acción de la vista; `ai-outline` si acompaña a otra primaria. */
  variant?: 'ai' | 'ai-outline';
}

type RunState = 'running' | 'succeeded' | 'failed' | null;

const RUN_BADGE: Record<Exclude<RunState, null>, { status: 'info' | 'completed' | 'error'; label: string }> = {
  running: { status: 'info', label: 'En curso' },
  succeeded: { status: 'completed', label: 'Listo' },
  failed: { status: 'error', label: 'Falló' },
};

/** Lo último que corrió para esa cuenta (lo que está en curso manda). */
function latestRunState(runs: ReadonlyArray<{ accountId: string | null; status: string; startedAtMs: number }>, accountId: string | null | undefined): RunState {
  if (!accountId) return null;
  const mine = runs.filter((run) => run.accountId === accountId);
  if (mine.some((run) => run.status === 'running')) return 'running';
  const last = [...mine].sort((a, b) => b.startedAtMs - a.startedAtMs)[0];
  return last?.status === 'succeeded' || last?.status === 'failed' ? last.status : null;
}

export function useRumboReferenceSearch(): (mode: ReferenceSearchMode, company: RumboSearchCompany) => void {
  const router = useRouter();
  return React.useCallback(
    (mode, company) => {
      const prefill = {
        mode,
        accountId: company.accountId ?? null,
        name: company.name,
        countryCode: company.countryCode ?? null,
      };
      if (requestOpenReferenceSearchInChat(prefill)) return;
      // Esta pantalla no tiene el asistente: Empresas lo abre con la búsqueda armada.
      toast.info('Abriendo Rumbo en Empresas…');
      router.push(referenceSearchFallbackHref(prefill));
    },
    [router],
  );
}

export function RumboSearchMenu({
  company,
  onFindContacts = null,
  onFirstContact = null,
  firstContactLabel = RUMBO_ACTION_LABELS.prepareFirstContact,
  busy = false,
  variant = 'ai',
}: RumboSearchMenuProps) {
  const tree = useCorporateTreeAction();
  const searchByReference = useRumboReferenceSearch();
  const contactState = latestRunState(useContactSearchRuns(), company.accountId);
  const firstContactState = latestRunState(useFirstContactRuns(), company.accountId);
  const isRunning = contactState === 'running' || firstContactState === 'running';

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button type="button" size="sm" variant={variant} disabled={busy} data-testid="rumbo-search-menu">
              {busy || isRunning ? <Spinner size="xs" decorative /> : <RumboIcon />}
              {isRunning ? 'Rumbo trabajando…' : RUMBO_ACTION_LABELS.search}
              <ChevronDown aria-hidden="true" className="h-3.5 w-3.5" />
            </Button>
          }
        />
        <DropdownMenuContent align="end" className="min-w-64">
          {(onFindContacts || onFirstContact) && (
            <>
              <DropdownMenuGroup>
                <DropdownMenuLabel>En esta empresa</DropdownMenuLabel>
                {onFindContacts && (
                  <DropdownMenuItem onClick={onFindContacts}>
                    <UserSearch className="h-3.5 w-3.5" />
                    <span className="flex-1">Buscar contactos</span>
                    {contactState && <StatusBadge {...RUN_BADGE[contactState]} />}
                  </DropdownMenuItem>
                )}
                {onFirstContact && (
                  <DropdownMenuItem onClick={onFirstContact}>
                    <PhoneCall className="h-3.5 w-3.5" />
                    <span className="flex-1">{firstContactLabel.replace(/ con Rumbo IA$/, '')}</span>
                    {firstContactState && <StatusBadge {...RUN_BADGE[firstContactState]} />}
                  </DropdownMenuItem>
                )}
              </DropdownMenuGroup>
              <DropdownMenuSeparator />
            </>
          )}
          <DropdownMenuGroup>
            <DropdownMenuLabel>Empresas parecidas o relacionadas</DropdownMenuLabel>
            {tree.enabled && (
              <DropdownMenuItem
                onClick={() =>
                  tree.open({
                    name: company.name,
                    website: company.domain ?? undefined,
                    countryCode: company.countryCode ?? undefined,
                    accountId: company.accountId ?? undefined,
                  })
                }
              >
                <GitBranch className="h-3.5 w-3.5" />
                Buscar su árbol
              </DropdownMenuItem>
            )}
            <DropdownMenuItem onClick={() => searchByReference('competitors', company)}>
              <Target className="h-3.5 w-3.5" />
              Buscar competidores
            </DropdownMenuItem>
            <DropdownMenuItem onClick={() => searchByReference('suppliers', company)}>
              <PackageOpen className="h-3.5 w-3.5" />
              Buscar proveedores
            </DropdownMenuItem>
          </DropdownMenuGroup>
        </DropdownMenuContent>
      </DropdownMenu>
      {tree.panel}
    </>
  );
}
