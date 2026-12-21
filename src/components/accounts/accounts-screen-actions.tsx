'use client';

import * as React from 'react';
import { Plus } from '@/icons';

import { RailScreenActions, type RailActionSpec } from '@/components/action-rail';
import {
  type GenerateProspectsAgent,
} from '@/components/prospects/generate-prospects-agent';
import { ControlledPanelSlot } from '@/components/prospects/controlled-panel-slot';
import { CreateAccountDrawer } from './create-account-drawer';
import { FirstContactOutsideLauncher } from '@/components/first-call/first-contact-outside-launcher';
import { ContactsEnrichmentCTA } from '@/components/contact-enrichment/contacts-enrichment-cta';
import { AccountsAgentChooser, type AccountsAgentFlow } from './accounts-agent-chooser';
import { RumboIcon } from '@/components/chat';
import { RUMBO_ACTION_LABELS } from '@/components/ai/rumbo-labels';
import { ImportCandidatesDrawer } from '@/components/prospect-batches/import-candidates-drawer';
import { buildImportFileAction } from '@/components/prospects/import-file-action';

type InternalUserOption = React.ComponentProps<typeof CreateAccountDrawer>['users'][number];

interface AccountsScreenActionsProps {
  users: InternalUserOption[];
  /** ALWAYS-OWNER-ON-CREATE-1 — responsable por defecto al crear una empresa. */
  currentUserId?: string | null;
  /**
   * El asistente «Generar con IA» ya resuelto por el servidor, el mismo de
   * «Por revisar». Sin él (no se pudo resolver) la pantalla no ofrece agente.
   */
  generateAgent?: GenerateProspectsAgent | null;
  /** Agente 3 encendido: «Preparar primer contacto» para cualquier empresa (la elige o la crea). */
  firstCallEnabled?: boolean;
  /** Capacidad `importarArchivos` (servidor): «Importar archivo» siempre a mano (feedback 04-12). */
  canImport?: boolean;
}

type OpenPanel = 'create' | 'choose' | 'generate' | 'contacts' | 'first-contact' | 'import' | null;

/**
 * Lo que se puede hacer en «Empresas» sin nada marcado: crear una empresa (la
 * acción primaria) y generar empresas candidatas con IA (el agente de la
 * barra, a un clic). No pinta botones propios: le entrega las acciones a la
 * barra flotante de la pantalla (o a la cabecera, con las acciones «En la
 * pantalla») y monta los paneles que abren, controlados desde aquí.
 */
export function AccountsScreenActions({
  users,
  currentUserId = null,
  generateAgent = null,
  firstCallEnabled = false,
  canImport = false,
}: AccountsScreenActionsProps) {
  const [openPanel, setOpenPanel] = React.useState<OpenPanel>(null);

  const actions = React.useMemo<RailActionSpec[]>(
    () => [
      {
        id: 'create-account',
        label: 'Agregar empresa',
        icon: <Plus aria-hidden="true" />,
        scope: ['screen'],
        primary: true,
        onSelect: () => setOpenPanel('create'),
      },
      ...(canImport ? [buildImportFileAction(() => setOpenPanel('import'))] : []),
    ],
    [canImport],
  );

  // El agente de Empresas pregunta primero qué hacer: prospectar, buscar contactos o
  // preparar el primer contacto (dueña 18-10).
  const agentAction = React.useMemo<RailActionSpec>(
    () => ({
      id: 'accounts-agent',
      label: RUMBO_ACTION_LABELS.search,
      icon: <RumboIcon />,
      scope: ['screen'],
      variant: 'ai',
      onSelect: () => setOpenPanel('choose'),
    }),
    [],
  );
  const prospect = !generateAgent ? 'none' : generateAgent.isGenerateAvailable ? 'available' : 'unavailable';
  // Sin nada marcado sólo hay prospectar, contactos y primer contacto (los procesos por
  // lotes salen con empresas marcadas, desde la barra de la tabla).
  const choose = (flow: AccountsAgentFlow) => {
    if (flow === 'prospect') setOpenPanel('generate');
    else if (flow === 'contacts' || flow === 'first-contact') setOpenPanel(flow);
  };
  // «Volver» desde cualquiera de los tres caminos: otra vez «¿Qué quieres hacer?».
  const backToChooser = () => setOpenPanel('choose');

  const closeIf = (panel: OpenPanel) => (isOpen: boolean) => {
    if (isOpen) setOpenPanel(panel);
    else setOpenPanel((current) => (current === panel ? null : current));
  };

  return (
    <>
      <RailScreenActions
        actions={actions}
        agent={agentAction}
        isBlocked={openPanel !== null}
      />
      <AccountsAgentChooser
        open={openPanel === 'choose'}
        onOpenChange={closeIf('choose')}
        onChoose={choose}
        prospect={prospect}
        firstContactAvailable={firstCallEnabled}
      />
      <ContactsEnrichmentCTA open={openPanel === 'contacts'} onOpenChange={closeIf('contacts')} onBack={backToChooser} />
      {firstCallEnabled && (
        <FirstContactOutsideLauncher open={openPanel === 'first-contact'} onOpenChange={closeIf('first-contact')} onBack={backToChooser} />
      )}
      {canImport && <ImportCandidatesDrawer open={openPanel === 'import'} onOpenChange={closeIf('import')} />}
      <CreateAccountDrawer
        users={users}
        currentUserId={currentUserId}
        open={openPanel === 'create'}
        onOpenChange={closeIf('create')}
      />
      {generateAgent && (
        <ControlledPanelSlot
          panel={generateAgent.generateDrawer}
          open={openPanel === 'generate'}
          onOpenChange={closeIf('generate')}
          onBack={backToChooser}
        />
      )}
    </>
  );
}
