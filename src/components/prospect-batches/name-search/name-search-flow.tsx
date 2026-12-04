'use client';

import * as React from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import {
  ChatAgentMessage,
  ChatComposer,
  ChatQuestionPanel,
  ChatThread,
  ChatUserMessage,
  type ChatMessage,
  type ChatQuestionOptionDetail,
} from '@/components/chat';
import { getFlagEmoji } from '@/components/accounts/account-form-helpers';
import { SubmittingPanel } from '@/components/prospect-batches/chat-wizard/wizard-execution-panels';
import { Stepper, type StepperStep } from '@/components/navigation/stepper';
import { LATAM_COUNTRIES } from '@/modules/prospect-batches/types';
import { executeAgentRunViaRoute, getAgentRunsStore } from '@/modules/prospect-batches/agent-runs/agent-runs-client';
import {
  NAME_SEARCH_COST_PER_LOOKUP_USD,
  NAME_SEARCH_MAX_COMPANIES,
  NAME_SEARCH_MAX_LOOKUPS,
  describeKnownRecords,
  parseNameSearchInput,
  planNameSearchLookups,
  type NameSearchCheck,
  type NameSearchCompany,
} from '@/modules/prospect-batches/name-search/name-search';

/**
 * Agente 1 · «Empresas por nombre» — la conversación (A1-NAME-SEARCH-2).
 *
 * Mismas piezas que «Árbol de una empresa»: los pasos arriba, el agente pregunta en el
 * hilo, los nombres se escriben en la caja del chat y lo demás se contesta en la tarjeta
 * acoplada abajo. Antes de buscar se mira si cada empresa ya está en SellUp o HubSpot:
 * lo que ya está no se vuelve a buscar, sólo se puede buscar en OTROS países. La corrida
 * la lleva el Centro de procesos, como las demás búsquedas.
 */

type Step = 'names' | 'checking' | 'decide' | 'countries' | 'confirm' | 'running' | 'done' | 'failed';

/** Qué se hace con cada nombre: buscarlo (en su país o en otros) o dejarlo. */
type Decision = { action: 'search'; countryCodes: string[] } | { action: 'skip' };

export type NameSearchFlowProps = {
  /** «Elegir otro tipo de búsqueda». */
  onBack?: () => void;
  onOpenBatch?: () => void;
  /** Al terminar con empresas para revisar se avisa y se cierra el panel (como el árbol). */
  onClose?: () => void;
  onRunningChange?: (clientRequestId: string | null) => void;
};

const OTHER_COUNTRIES = 'other_countries';
const SKIP = 'skip';
const RETYPE = 'retype';
const LAUNCH = 'launch';

function agent(id: string, text: string): ChatMessage {
  return { id, role: 'agent', text, createdAt: 0, status: 'done' };
}

function user(id: string, text: string): ChatMessage {
  return { id, role: 'user', text, createdAt: 0, status: 'done' };
}

function countryName(code: string): string {
  return LATAM_COUNTRIES.find((c) => c.code === code)?.name ?? code;
}

function countryList(codes: readonly string[]): string {
  return codes.map(countryName).join(', ');
}

function nowMs(): number {
  return Date.now();
}

function newClientRequestId(): string {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : '00000000-0000-4000-8000-000000000000'.replace(/0/g, () => Math.floor(Math.random() * 16).toString(16));
}

async function postCheck(names: readonly string[]): Promise<NameSearchCheck[] | null> {
  try {
    const response = await fetch('/api/prospect-batches/name-search-runs/check', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ names }),
      cache: 'no-store',
    });
    if (!response.ok) return null;
    const body = (await response.json()) as { status?: string; checks?: NameSearchCheck[] };
    return body.status === 'ok' && Array.isArray(body.checks) ? body.checks : null;
  } catch {
    return null;
  }
}

/** Las empresas que se mandan a la corrida, según lo decidido. */
function companiesToSearch(checks: readonly NameSearchCheck[], decisions: Readonly<Record<string, Decision>>): NameSearchCompany[] {
  return checks.flatMap((check) => {
    if (check.known.length === 0) return [{ query: check.query, countryCodes: [] }];
    const decision = decisions[check.query];
    return decision?.action === 'search' && decision.countryCodes.length > 0
      ? [{ query: check.query, countryCodes: decision.countryCodes }]
      : [];
  });
}

/** «**Alpina** — Ya está en HubSpot como «Alpina» (Colombia, la lleva Ana).» */
function checkLine(check: NameSearchCheck): string {
  return `- **${check.query}**: ${describeKnownRecords(check)}`;
}

export function NameSearchFlow({ onBack, onOpenBatch, onClose, onRunningChange }: NameSearchFlowProps) {
  const router = useRouter();
  const mounted = React.useRef(true);
  React.useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const [step, setStep] = React.useState<Step>('names');
  const [draft, setDraft] = React.useState('');
  const [typed, setTyped] = React.useState<string | null>(null);
  const [inputNote, setInputNote] = React.useState<string | null>(null);
  const [checks, setChecks] = React.useState<NameSearchCheck[] | null>(null);
  const [decisions, setDecisions] = React.useState<Record<string, Decision>>({});
  const [countryDraft, setCountryDraft] = React.useState<string[]>([]);
  const [run, setRun] = React.useState<{ id: string; startedAtMs: number } | null>(null);
  const [outcome, setOutcome] = React.useState<{ redirectPath: string | null; message: string } | null>(null);
  const titleRef = React.useRef<HTMLHeadingElement>(null);

  const inFlightRequestId = step === 'running' && run ? run.id : null;
  React.useEffect(() => {
    onRunningChange?.(inFlightRequestId);
  }, [inFlightRequestId, onRunningChange]);

  React.useEffect(() => {
    titleRef.current?.focus();
  }, [step]);

  const taken = React.useMemo(() => (checks ?? []).filter((c) => c.known.length > 0), [checks]);
  /** El primer nombre que ya existe y todavía no tiene decisión. */
  const pending = taken.find((c) => decisions[c.query] === undefined) ?? null;
  const toSearch = React.useMemo(() => (checks ? companiesToSearch(checks, decisions) : []), [checks, decisions]);
  const plannedLookups = planNameSearchLookups(toSearch).length;

  /** Tras cada decisión: la siguiente empresa que ya existe, o el resumen. */
  const advance = React.useCallback(
    (nextDecisions: Record<string, Decision>, nextChecks: readonly NameSearchCheck[]) => {
      const stillPending = nextChecks.some((c) => c.known.length > 0 && nextDecisions[c.query] === undefined);
      setDecisions(nextDecisions);
      setStep(stillPending ? 'decide' : 'confirm');
    },
    [],
  );

  function submitNames(text: string) {
    const parsed = parseNameSearchInput(text);
    if (parsed.names.length === 0) {
      setInputNote('Escribe el nombre o la web de al menos una empresa.');
      return;
    }
    const notes = [
      parsed.overflow > 0 ? `Sólo busco las primeras ${NAME_SEARCH_MAX_COMPANIES}.` : null,
      parsed.invalid > 0 ? `Dejé fuera ${parsed.invalid} muy corta${parsed.invalid === 1 ? '' : 's'}.` : null,
    ].filter(Boolean);
    setInputNote(notes.length > 0 ? notes.join(' ') : null);
    setDraft('');
    setTyped(parsed.names.join(', '));
    setChecks(null);
    setDecisions({});
    setStep('checking');
    void postCheck(parsed.names).then((result) => {
      if (!mounted.current) return;
      if (!result) {
        setOutcome({ redirectPath: null, message: 'No pude revisar SellUp ahora. Sin saber si ya están, no busco nada: inténtalo de nuevo.' });
        setStep('failed');
        return;
      }
      setChecks(result);
      advance({}, result);
    });
  }

  function retype() {
    setChecks(null);
    setDecisions({});
    setTyped(null);
    setOutcome(null);
    setRun(null);
    setStep('names');
  }

  function decide(value: string) {
    if (!pending || !checks) return;
    if (value === RETYPE) {
      retype();
      return;
    }
    if (value === SKIP) {
      advance({ ...decisions, [pending.query]: { action: 'skip' } }, checks);
      return;
    }
    if (value === OTHER_COUNTRIES) {
      setCountryDraft([]);
      setStep('countries');
    }
  }

  async function launch() {
    if (toSearch.length === 0) return;
    const id = newClientRequestId();
    const startedAtMs = nowMs();
    setRun({ id, startedAtMs });
    setStep('running');
    const payload = { searchMode: 'name_search', clientRequestId: id, companies: toSearch };
    const store = getAgentRunsStore();
    const title = `Por nombre · ${toSearch.map((c) => c.query).join(', ')}`.slice(0, 80);
    try {
      const result = await (store
        ? store.startRun({ title, concurrencyKey: `name:${id}`, payload })
        : executeAgentRunViaRoute(payload));
      if (result.ok) {
        finish(result.redirectPath, result.candidateCount ?? 0, result.nameSearch ?? null);
      } else {
        fail(result.message ?? 'No fue posible completar la búsqueda.');
      }
    } catch {
      const message = 'No recibimos la respuesta de la búsqueda. Si terminó, su lote aparece en «Búsquedas»; si no, inténtalo de nuevo.';
      store?.reconcile(id, { status: 'failed', message });
      fail(message);
    }
  }

  function fail(message: string) {
    if (!mounted.current) return;
    setOutcome({ redirectPath: null, message });
    setStep('failed');
  }

  /** Como el árbol: aviso, lista de «Por revisar» al día y el panel se cierra. */
  function finish(redirectPath: string, inReview: number, detail: { alreadyKnown: string[]; notFound: string[] } | null) {
    router.refresh();
    const extra = [
      detail && detail.notFound.length > 0 ? `No encontré: ${detail.notFound.join(', ')}.` : null,
      detail && detail.alreadyKnown.length > 0 ? `Ya estaban: ${detail.alreadyKnown.join(', ')}.` : null,
    ]
      .filter(Boolean)
      .join(' ');
    if (inReview === 0) {
      toast.info('No se encontraron empresas nuevas.', {
        description: `Lo que Rumbo encontró ya estaba en SellUp o en HubSpot. ${extra}`.trim(),
      });
    } else {
      toast.success('Prospectos generados correctamente.', {
        description: `${inReview} ${inReview === 1 ? 'empresa nueva' : 'empresas nuevas'} para revisar en el listado de prospectos. ${extra}`.trim(),
      });
    }
    if (!mounted.current) return;
    setOutcome({
      redirectPath,
      message:
        inReview > 0
          ? `Listo: ${inReview} ${inReview === 1 ? 'empresa quedó' : 'empresas quedaron'} en «Por revisar». ${extra}`.trim()
          : `Terminé: nada nuevo para revisar. ${extra}`.trim(),
    });
    setStep('done');
    onClose?.();
  }

  const messages = React.useMemo(() => {
    const list: ChatMessage[] = [
      agent(
        'name-intro',
        'Busco empresas por su nombre. Antes miro si ya están en SellUp o en HubSpot: esas no las vuelvo a buscar, pero puedo buscarlas en otros países.',
      ),
      agent('name-q', '¿Qué empresas busco? Escribe su nombre o su web, una por línea o separadas por comas.'),
    ];
    if (typed) list.push(user('name-a', typed));
    if (step === 'checking') list.push(agent('name-checking', 'Las busco en SellUp y en HubSpot…'));
    if (checks) {
      const note = inputNote ? `\n\n${inputNote}` : '';
      list.push(agent('name-check', `${checks.map(checkLine).join('\n')}${note}`));
    }
    for (const check of taken) {
      const decision = decisions[check.query];
      if (!decision) break;
      list.push(
        user(
          `name-decision-${check.query}`,
          decision.action === 'skip' ? `Seguir sin ${check.query}` : `Buscar ${check.query} en ${countryList(decision.countryCodes)}`,
        ),
      );
    }
    if (outcome && step === 'done') list.push(agent('name-done', outcome.message));
    return list;
  }, [typed, step, checks, taken, decisions, outcome, inputNote]);

  const question = (() => {
    switch (step) {
      case 'decide': {
        if (!pending) return null;
        const free = LATAM_COUNTRIES.filter((c) => !pending.takenCountryCodes.includes(c.code));
        const others = (checks ?? []).length > 1;
        const options: ChatQuestionOptionDetail[] = [
          ...(pending.takenEverywhere || free.length === 0
            ? []
            : [
                {
                  value: OTHER_COUNTRIES,
                  label: 'Buscarla en otros países',
                  description: `La misma empresa donde aún no está${pending.takenCountryCodes.length > 0 ? ` (ya está en ${countryList(pending.takenCountryCodes)})` : ''}.`,
                },
              ]),
          ...(others ? [{ value: SKIP, label: `Seguir sin ${pending.query}` }] : []),
          { value: RETYPE, label: 'Cambiar nombres' },
        ];
        return (
          <ChatQuestionPanel
            aria-label="Empresa que ya existe"
            title={`${pending.query} ya está en SellUp o en HubSpot`}
            description={
              pending.takenEverywhere
                ? `${describeKnownRecords(pending)} No sé en qué país, así que no la vuelvo a buscar.`
                : describeKnownRecords(pending)
            }
            titleRef={titleRef}
            options={options}
            onBack={retype}
            backLabel="Volver"
            onAnswer={decide}
          />
        );
      }
      case 'countries': {
        if (!pending || !checks) return null;
        const options = LATAM_COUNTRIES.filter((c) => !pending.takenCountryCodes.includes(c.code)).map((c) => ({
          value: c.code,
          label: `${getFlagEmoji(c.code)} ${c.name}`,
        }));
        const room = Math.max(1, NAME_SEARCH_MAX_LOOKUPS - plannedLookups);
        return (
          <ChatQuestionPanel
            aria-label="Otros países"
            title={`¿En qué países busco ${pending.query}?`}
            description={`Se busca una vez por país. Hasta ${room}.`}
            titleRef={titleRef}
            mode="multiple"
            max={room}
            options={options}
            selected={countryDraft}
            filterPlaceholder="Filtrar países"
            onBack={() => setStep('decide')}
            onSelectionChange={setCountryDraft}
            onSubmitSelection={(values) => {
              if (values.length === 0) return;
              advance({ ...decisions, [pending.query]: { action: 'search', countryCodes: values } }, checks);
            }}
          />
        );
      }
      case 'confirm': {
        if (toSearch.length === 0) {
          return (
            <ChatQuestionPanel
              aria-label="Nada por buscar"
              title="No queda ninguna empresa por buscar"
              description="Las que escribiste ya están en SellUp o en HubSpot."
              titleRef={titleRef}
              options={[{ value: RETYPE, label: 'Cambiar nombres' }]}
              onAnswer={retype}
            />
          );
        }
        const summary = toSearch
          .map((c) => (c.countryCodes.length > 0 ? `${c.query} en ${countryList(c.countryCodes)}` : c.query))
          .join(' · ');
        const cost = (plannedLookups * NAME_SEARCH_COST_PER_LOOKUP_USD).toFixed(2).replace('.', ',');
        return (
          <ChatQuestionPanel
            aria-label="Confirmar la búsqueda por nombre"
            title={toSearch.length === 1 ? `¿Busco ${toSearch[0].query}?` : `¿Busco estas ${toSearch.length} empresas?`}
            description={summary}
            titleRef={titleRef}
            options={[
              {
                value: LAUNCH,
                label: 'Buscar',
                description: `Rumbo busca cada una en la web (unos US$${cost} en total, estimado) y revisa su número fiscal, HubSpot y duplicados, como en las demás búsquedas.`,
              },
              { value: RETYPE, label: 'Cambiar nombres' },
            ]}
            onBack={
              taken.length > 0
                ? () => {
                    setDecisions({});
                    setStep('decide');
                  }
                : retype
            }
            onAnswer={(value) => (value === LAUNCH ? void launch() : retype())}
          />
        );
      }
      default:
        return null;
    }
  })();

  const stepperSteps: StepperStep[] = [
    ...(onBack ? [{ id: 'type', label: 'Tipo' }] : []),
    { id: 'names', label: 'Empresas' },
    { id: 'check', label: 'SellUp y HubSpot' },
    { id: 'review', label: 'Revisión', ...(step === 'failed' ? { status: 'error' as const } : {}) },
  ];
  const stepIndex: Record<Step, number> = { names: 0, checking: 1, decide: 1, countries: 1, confirm: 2, running: 2, failed: 2, done: 3 };
  const stepperCurrent = stepIndex[step] + (onBack ? 1 : 0);
  const running = step === 'running' && run !== null;

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col" data-testid="name-search-flow">
      <div className="relative min-h-0 flex-1 overflow-y-auto px-4 py-5">
        <div className="flex min-h-full flex-col gap-4">
          <Stepper size="sm" steps={stepperSteps} current={stepperCurrent} aria-label="Pasos de la búsqueda por nombre" />

          {running && run && <SubmittingPanel clientRequestId={run.id} startedAtMs={run.startedAtMs} />}

          {!running && (
            <ChatThread
              messages={messages}
              aria-label="Conversación de la búsqueda por nombre"
              className="gap-4"
              renderMessage={(message) =>
                message.role === 'user' ? <ChatUserMessage message={message} /> : <ChatAgentMessage message={message} isLast={false} />
              }
            />
          )}

          {step === 'done' && outcome?.redirectPath && (
            <div className="flex flex-wrap gap-2">
              <Button asChild size="sm">
                <Link href={outcome.redirectPath} onClick={onOpenBatch}>
                  Ver el lote
                </Link>
              </Button>
              <Button type="button" size="sm" variant="outline" onClick={retype}>
                Buscar otras empresas
              </Button>
            </div>
          )}

          {step === 'failed' && outcome && (
            <div className="flex flex-col gap-2">
              <Alert variant="destructive">
                <AlertDescription className="text-xs">{outcome.message}</AlertDescription>
              </Alert>
              <div className="flex flex-wrap gap-2">
                {checks && (
                  <Button type="button" size="sm" onClick={() => setStep('confirm')}>
                    Intentar de nuevo
                  </Button>
                )}
                <Button type="button" size="sm" variant="outline" onClick={retype}>
                  Cambiar nombres
                </Button>
              </div>
            </div>
          )}

          {step === 'names' && onBack && (
            <div>
              <Button type="button" size="sm" variant="ghost" onClick={onBack}>
                Elegir otro tipo de búsqueda
              </Button>
            </div>
          )}
        </div>
      </div>

      {question && <div className="shrink-0 px-4 pb-4 pt-2">{question}</div>}

      {step === 'names' && (
        <div className="shrink-0 px-4 pb-4 pt-2">
          {inputNote && (
            <p className="pb-2 text-xs text-muted-foreground" role="status">
              {inputNote}
            </p>
          )}
          <ChatComposer
            compact
            autoFocus
            value={draft}
            onChange={setDraft}
            onSend={(text) => submitNames(text)}
            placeholder="Grupo Panaca, Alpina, postobon.com (Shift+Enter para otra línea)"
          />
        </div>
      )}
    </div>
  );
}
