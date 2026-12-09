'use client';

import * as React from 'react';
import { ChatPanel } from '@/components/chat';
import { GitBranch } from '@/icons';
import { useAgentRuns, useCorporateTreeEnabled } from '@/modules/prospect-batches/agent-runs/agent-runs-client';
import type { AgentRun } from '@/modules/prospect-batches/agent-runs/agent-runs-store';
import { AGENT_RUNS_PROCESS_CENTER_OPEN_EVENT } from '@/components/prospect-batches/agent-runs-tray/agent-runs-tray';
import type { CorporateTreeRootRef } from '@/modules/prospect-batches/corporate-tree/corporate-tree-types';
import { CorporateTreeFlow, corporateTreeConcurrencyKey } from './corporate-tree-flow';

/** Cómo se abre el panel: con preguntas (menú de Rumbo) o buscando ya (botón «Buscar árbol»). */
export type CorporateTreeOpenOptions = {
  /** Empieza en «Buscando…» con las 3 ramas y todos los países, sin preguntas. */
  autoLaunch?: boolean;
  /** Con `autoLaunch`: búsqueda nueva, sin reutilizar el árbol guardado. */
  refresh?: boolean;
};

type OpenRequest = { root: CorporateTreeRootRef; options: CorporateTreeOpenOptions; nonce: number };

/**
 * Agente 1 · Búsqueda en árbol desde una fila (AGENT1-CORPORATE-TREE-1): el mismo
 * panel del agente, con la empresa ya elegida.
 */
export function CorporateTreeSearchPanel({
  root,
  options = {},
  nonce = 0,
  besideDetail = false,
  onClose,
}: {
  root: CorporateTreeRootRef | null;
  options?: CorporateTreeOpenOptions;
  /** Cada apertura es una conversación nueva (dos clics seguidos no reutilizan la anterior). */
  nonce?: number;
  /** Abierto desde una ficha: convive con ella, al lado (la pestaña Árbol se ve recargarse). */
  besideDetail?: boolean;
  onClose: () => void;
}) {
  return (
    <ChatPanel
      open={!!root}
      onOpenChange={(open) => !open && onClose()}
      subtitle={root ? `Árbol de ${root.name}` : 'Árbol de una empresa'}
      besideDetail={besideDetail}
      onMinimize={() => {
        onClose();
        window.dispatchEvent(new Event(AGENT_RUNS_PROCESS_CENTER_OPEN_EVENT));
      }}
    >
      {root && (
        <CorporateTreeFlow
          key={`${root.candidateId ?? ''}:${root.accountId ?? ''}:${root.name}:${nonce}`}
          initialRoot={root}
          autoLaunch={options.autoLaunch === true}
          refresh={options.refresh === true}
          onOpenBatch={onClose}
          onClose={onClose}
        />
      )}
    </ChatPanel>
  );
}

/** ¿Hay una búsqueda de árbol en cola o en curso para esta empresa? (el candado por empresa). */
export function isCorporateTreeRunActive(runs: readonly AgentRun[], rootName: string): boolean {
  const key = corporateTreeConcurrencyKey(rootName);
  return runs.some((run) => run.concurrencyKey === key && (run.status === 'queued' || run.status === 'running'));
}

/**
 * Lo que una tabla necesita para ofrecer «Buscar en árbol»: si está encendida,
 * cómo abrirla y el panel que hay que pintar.
 */
export function useCorporateTreeAction({ besideDetail = false }: { besideDetail?: boolean } = {}): {
  enabled: boolean;
  /** El panel está abierto (la ficha se corre a un lado mientras convive con él). */
  isOpen: boolean;
  open: (root: CorporateTreeRootRef, options?: CorporateTreeOpenOptions) => void;
  menuItem: (root: CorporateTreeRootRef) => { id: string; label: string; icon: typeof GitBranch; onClick: () => void } | null;
  panel: React.ReactNode;
} {
  const enabled = useCorporateTreeEnabled();
  const [request, setRequest] = React.useState<OpenRequest | null>(null);
  const open = React.useCallback(
    (root: CorporateTreeRootRef, options: CorporateTreeOpenOptions = {}) =>
      setRequest((prev) => ({ root, options, nonce: (prev?.nonce ?? 0) + 1 })),
    [],
  );
  const menuItem = React.useCallback(
    (next: CorporateTreeRootRef) =>
      enabled ? { id: 'corporate-tree', label: 'Buscar en árbol', icon: GitBranch, onClick: () => open(next) } : null,
    [enabled, open],
  );
  const close = React.useCallback(() => setRequest(null), []);
  return React.useMemo(
    () => ({
      enabled,
      isOpen: request !== null,
      open,
      menuItem,
      panel: (
        <CorporateTreeSearchPanel
          root={request?.root ?? null}
          options={request?.options}
          nonce={request?.nonce}
          besideDetail={besideDetail}
          onClose={close}
        />
      ),
    }),
    [enabled, open, menuItem, request, besideDetail, close],
  );
}

/** Para el botón «Buscar árbol»: si ya hay una búsqueda de árbol de esa empresa en curso. */
export function useCorporateTreeRunActive(rootName: string | null): boolean {
  const runs = useAgentRuns();
  return rootName ? isCorporateTreeRunActive(runs, rootName) : false;
}
