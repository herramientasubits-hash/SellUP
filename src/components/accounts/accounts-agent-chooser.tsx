'use client';

/**
 * El agente de «Empresas» pregunta primero qué hacer (dueña 18-10): prospectar
 * empresas (Agente 1), buscar contactos (Agente 2) o preparar el primer contacto
 * (Agente 3). Cada respuesta abre su flujo; «Generar con IA» directo queda sólo en
 * «Por revisar».
 */

import { ChatPanel, ChatQuestionPanel } from '@/components/chat';
import { AgentChatTimeline } from '@/components/agent-chat/agent-chat-timeline';

export type AccountsAgentFlow =
  | 'prospect'
  | 'contacts'
  | 'first-contact'
  // Propuesta 17-12 — con empresas marcadas: los procesos de Rumbo por lotes.
  | 'corporate_tree'
  | 'competitors'
  | 'suppliers'
  | 'hubspot_enrichment';

/** Lo que se sabe de las marcadas para decidir qué ofrecer (propuesta 17-12). */
export interface ChooserSelectionOptions {
  /** Agente 1 · árbol encendido. */
  corporateTree?: boolean;
  /** Proveedores encendido (su bandera, como hoy). */
  suppliers?: boolean;
  /**
   * 2.5 — en cuántas de las marcadas puede buscar contactos quien busca, y cuáles se saltan.
   * `null`/ausente = todavía sin revisar: se ofrece como antes (el servidor filtra igual).
   */
  contactAccess?: { allowed: number; skippedNames: string[] } | null;
  /** Con una sola: ¿está vinculada a HubSpot? (sin ID no hay qué enriquecer). */
  singleHasHubSpot?: boolean;
  /** Con una sola: archivada (2.7: no se le lanzan procesos). */
  singleArchived?: boolean;
}

type ChooserOption = { value: string; label: string; description: string };

function namesList(names: readonly string[], max = 5): string {
  const shown = names.slice(0, max).join(', ');
  return names.length > max ? `${shown} y ${names.length - max} más` : shown;
}

/** «Busco contactos de 5 empresas · 2 no te corresponden y se saltan (A, B).» */
export function contactsBulkDescription(total: number, access: ChooserSelectionOptions['contactAccess']): string {
  if (!access || access.skippedNames.length === 0) return `Encontrar a los decisores de las ${access ? access.allowed : total} empresas, en lote.`;
  const skipped = access.skippedNames.length;
  return `Busco contactos de ${access.allowed} ${access.allowed === 1 ? 'empresa' : 'empresas'} · ${skipped} ${
    skipped === 1 ? 'no te corresponde y se salta' : 'no te corresponden y se saltan'
  } (${namesList(access.skippedNames)}).`;
}

/** Lo que Rumbo dice y ofrece, sin nada marcado o con empresas marcadas en la tabla. */
export function chooserCopy(
  companies: readonly { name: string }[] | undefined,
  prospect: 'available' | 'unavailable' | 'none',
  firstContactAvailable: boolean,
  selection: ChooserSelectionOptions = {},
) {
  if (!companies || companies.length === 0) {
    return {
      intro: 'Hola, soy Rumbo. Te ayudo a decidir qué sigue: buscar empresas nuevas, encontrar a sus decisores o preparar el primer contacto. ¿Por dónde empezamos?',
      options: [
        ...(prospect === 'none'
          ? []
          : [
              {
                value: 'prospect',
                label: prospect === 'available' ? 'Prospectar empresas' : 'Prospectar empresas (no disponible)',
                description:
                  prospect === 'available'
                    ? 'Buscar empresas nuevas por país e industria, competidores o proveedores.'
                    : 'La búsqueda de empresas no se puede usar ahora: te explicamos por qué.',
              },
            ]),
        { value: 'contacts', label: 'Buscar contactos', description: 'Encontrar a los decisores de una empresa (esté o no en SellUp).' },
        ...(firstContactAvailable
          ? [{ value: 'first-contact', label: 'Preparar el primer contacto', description: 'Investigar la empresa y a su decisor y escribir qué decirle, por cada canal.' }]
          : []),
      ],
    };
  }
  // Dueña 20-10: con empresas marcadas, el botón de Rumbo de la barra abre este mismo panel
  // ya con ellas. Propuesta 17-12: además Árbol, Competidores, Proveedores y Enriquecer en
  // HubSpot (por lotes con varias; «para una empresa» con una, ya puesta).
  const one = companies.length === 1 ? companies[0].name : null;
  if (one) {
    const processes: ChooserOption[] = selection.singleArchived
      ? []
      : [
          ...(selection.corporateTree ? [{ value: 'corporate_tree', label: 'Buscar su árbol', description: `Filiales, matriz y relacionadas de ${one}.` }] : []),
          { value: 'competitors', label: 'Buscar competidores', description: `Competidores de ${one}.` },
          ...(selection.suppliers ? [{ value: 'suppliers', label: 'Buscar proveedores', description: `Proveedores de ${one}.` }] : []),
          ...(selection.singleHasHubSpot
            ? [{ value: 'hubspot_enrichment', label: 'Enriquecer en HubSpot', description: `Completar los datos de ${one} desde HubSpot.` }]
            : []),
        ];
    return {
      intro: `Hola, soy Rumbo. ¿Qué hacemos con ${one}? Puedo encontrar a sus decisores${firstContactAvailable ? ', preparar el primer contacto' : ''}${
        processes.length > 0 ? ' o buscar su árbol, competidores y proveedores' : ''
      }.`,
      options: [
        { value: 'contacts', label: 'Buscar contactos', description: `Encontrar a los decisores de ${one}.` },
        ...(firstContactAvailable
          ? [{ value: 'first-contact', label: 'Preparar el primer contacto', description: `Investigar ${one} y a su decisor y escribir qué decirle, por cada canal.` }]
          : []),
        ...processes,
      ],
    };
  }
  const access = selection.contactAccess ?? null;
  return {
    intro: `Hola, soy Rumbo. Tienes ${companies.length} empresas marcadas. ¿Qué hacemos con todas?`,
    options: [
      // 2.5 — sólo si puede buscar contactos en al menos una de las marcadas.
      ...(access && access.allowed === 0
        ? []
        : [{ value: 'contacts', label: 'Buscar contactos', description: contactsBulkDescription(companies.length, access) }]),
      ...(selection.corporateTree
        ? [{ value: 'corporate_tree', label: 'Buscar su árbol', description: 'Filiales, matriz y relacionadas de todas, en lote.' }]
        : []),
      { value: 'competitors', label: 'Buscar competidores', description: 'Competidores de cada una, en lote.' },
      ...(selection.suppliers ? [{ value: 'suppliers', label: 'Buscar proveedores', description: 'Proveedores de cada una, en lote.' }] : []),
      { value: 'hubspot_enrichment', label: 'Enriquecer en HubSpot', description: 'Completar sus datos desde HubSpot, en lote.' },
    ],
  };
}

export function AccountsAgentChooser({
  open,
  onOpenChange,
  onChoose,
  prospect,
  firstContactAvailable,
  companies,
  selection,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onChoose: (flow: AccountsAgentFlow) => void;
  /**
   * La búsqueda de empresas (Agente 1): lista, no disponible (abre la explicación de
   * por qué, como antes) o sin resolver (no se ofrece).
   */
  prospect: 'available' | 'unavailable' | 'none';
  /** El Agente 3 está encendido. */
  firstContactAvailable: boolean;
  /** Las empresas marcadas en la tabla (desde la barra de selección); sin ellas, la pantalla. */
  companies?: readonly { name: string }[];
  /** Propuesta 17-12 — qué procesos ofrecer con las marcadas. */
  selection?: ChooserSelectionOptions;
}) {
  const copy = chooserCopy(companies, prospect, firstContactAvailable, selection);
  return (
    <ChatPanel open={open} onOpenChange={onOpenChange} subtitle="¿Qué hacemos?">
      <div className="flex h-full min-h-0 flex-1 flex-col" data-testid="accounts-agent-chooser">
        <div className="relative min-h-0 flex-1 overflow-y-auto px-4 py-5">
          <AgentChatTimeline
            messages={[
              {
                id: 'intro',
                role: 'assistant',
                // Rumbo: estratega sereno, va al grano y dice qué sigue (dueña 18-10).
                content: copy.intro,
              },
            ]}
          />
        </div>
        <div className="shrink-0 px-4 pb-4 pt-2">
          <ChatQuestionPanel
            title="¿Qué quieres hacer?"
            options={copy.options}
            onAnswer={(value) => onChoose(value as AccountsAgentFlow)}
          />
        </div>
      </div>
    </ChatPanel>
  );
}
