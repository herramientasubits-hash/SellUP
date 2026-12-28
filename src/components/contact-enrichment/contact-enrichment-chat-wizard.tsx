'use client';

import * as React from 'react';
import { Building2, Inbox, Layers, PenLine, Search, Sparkles, UserSearch } from "@/icons";
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Field } from '@/components/forms/field';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { AgentChatTimeline, useProgressiveReveal } from '@/components/agent-chat';
import { ChatComposer, ChatQuestionCard, type ChatQuestionOptionDetail } from '@/components/chat';
import { createContactEnrichmentRequestAction } from '@/modules/contact-enrichment/actions';
// AGENT2-RESOLVE-COMPANY-ROUTE-1 — identificar la empresa va por ruta y con tiempo límite: como
// acción del servidor quedaba en la fila de la pestaña (198 s en «Buscando…», 20-10).
import { resolveCompanyViaRoute } from '@/modules/contact-enrichment/resolve-company-client';
// AGENT2-ROUTING-WIRE-1: the wizard CTA runs the automatic Apollo→Lusha router.
// It no longer imports the manual per-provider request actions — the user never
// picks a provider; routing is decided by the orchestrator behind
// ENABLE_CONTACT_ENRICHMENT_AUTOMATIC_ROUTING.
// Dueña 20-10: la búsqueda corre fuera del panel (por ruta), para minimizarlo o cerrarlo,
// hacer varias a la vez y seguirla en el Centro de procesos.
import {
  CONTACT_SEARCH_REVIEW_ACCOUNT_LABEL,
  CONTACT_SEARCH_REVIEW_HREF,
  CONTACT_SEARCH_REVIEW_QUEUE_LABEL,
  getContactSearchRunsStore,
  newContactSearchRunId,
} from '@/modules/contact-enrichment/contact-search-runs-client';
import type { ContactSearchRunResponse } from '@/modules/contact-enrichment/contact-search-runs-store';
import { requestAccountContactsReview } from '@/modules/accounts/account-contacts-review-link';
import { ContactSearchLoader } from './contact-search-loader';
import type { CompanyCandidate } from '@/modules/contact-enrichment/types';
import { searchCountryNames, shouldAskSearchCountry } from '@/modules/contact-enrichment/search-country-core';
import { loadTeamSearchCountry } from '@/modules/contact-enrichment/team-search-country-client';
import { CompanySearchCountryConfirm } from './company-search-country-confirm';
import {
  contactEnrichmentChatReducer,
  createInitialContactEnrichmentChatState,
  batchOfferButtonLabel,
  personLinkSource,
  PERSON_OFFER_BUTTON_LABEL,
  buildExtraDataResolveInput,
  buildResolveInput,
  classifyCompanyQuery,
  companyNameFromQuery,
  companyQueryBatch,
  extraDataPrefill,
  isComposerUnlocked,
  NEXT_COMPANY_HINT,
  planExtraDataResolution,
  planResolution,
} from './contact-enrichment-chat-reducer';
import type {
  ContactEnrichmentChatStep,
  ContactEnrichmentInitialCompany,
  ExtraCompanyData,
  ExtraDataPrefill,
} from './contact-enrichment-chat-types';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { LATAM_COUNTRIES } from '@/modules/prospect-batches/types';
import {
  CONTACT_ENRICHMENT_COMPANY_SEARCH_UNEXPECTED_ERROR_COPY,
  CONTACT_ENRICHMENT_REQUEST_UNEXPECTED_ERROR_COPY,
  CONTACT_ENRICHMENT_SEARCH_CONTACTS_UNEXPECTED_ERROR_COPY,
} from './contact-enrichment-chat-error-copy';
import { parseCompanyPageUrl } from '@/modules/contact-enrichment/company-page-url';
import { SurfaceCard } from '@/components/shared/surface-card';
import { CompanyChip, RunResultSnapshot } from './contact-enrichment-chat-result';
import type { ManualContactContext } from './contact-enrichment-chat-types';

// ── Composer copy by step ──────────────────────────────────────────────────────

/** F1 — lo que dice la caja en el modo «Por empresa» mientras espera la empresa. */
export const COMPANY_MODE_PLACEHOLDER = 'Nombre o dominio de la empresa';

/** Bryan 04-11 — terminada una búsqueda (o tras un error), la conversación sigue con otra empresa. */
export const NEXT_COMPANY_PLACEHOLDER = 'Escribe otra empresa para buscar';

export function composerPlaceholder(step: ContactEnrichmentChatStep, awaitCompanyPlaceholder?: string): string {
  switch (step) {
    case 'await_company':
      return awaitCompanyPlaceholder ?? COMPANY_MODE_PLACEHOLDER;
    case 'resolving':
      return 'Buscando empresa…';
    case 'selecting_company':
      return 'Elige una empresa para continuar';
    case 'needs_extra_data':
      return 'Completa los datos de la empresa';
    case 'confirming':
      return 'Confirma la empresa para continuar';
    case 'creating_run':
      return 'Creando run…';
    case 'searching_contacts':
      return 'Buscando contactos…';
    case 'searching_apollo':
      return 'Buscando en Apollo…';
    case 'searching_lusha':
      return 'Buscando en Lusha…';
    case 'done':
      return 'Enriquecimiento preparado';
    case 'offer_batch':
    case 'offer_person':
      return NEXT_COMPANY_PLACEHOLDER;
    case 'error':
      return 'Corrige el problema para continuar';
    default:
      return '';
  }
}

function typingLabelForStep(step: ContactEnrichmentChatStep): string {
  if (step === 'resolving') return 'Buscando en SellUp y HubSpot…';
  if (step === 'creating_run') return 'Creando run y revisando contactos existentes…';
  if (step === 'searching_contacts') return 'Buscando contactos con el proveedor configurado…';
  if (step === 'searching_apollo') return 'Buscando perfiles relevantes en Apollo…';
  if (step === 'searching_lusha') return 'Buscando perfiles en Lusha…';
  return 'Escribiendo…';
}

const SOURCE_LABELS: Record<CompanyCandidate['source'], string> = {
  sellup: 'SellUp',
  hubspot: 'HubSpot',
  manual: 'Manual',
};

/** Lo que distingue a una empresa de otra con el mismo nombre: dominio, país e id de HubSpot. */
function candidateDescription(candidate: CompanyCandidate): string | undefined {
  const parts = [
    candidate.domain,
    candidate.country,
    candidate.hubspotCompanyId ? `HS: ${candidate.hubspotCompanyId}` : undefined,
  ].filter((part): part is string => Boolean(part));
  return parts.length > 0 ? parts.join(' · ') : undefined;
}

function candidateKey(candidate: CompanyCandidate, index: number): string {
  return `${candidate.source}-${candidate.sellupAccountId ?? candidate.hubspotCompanyId ?? candidate.domain ?? index}`;
}

// ── Main wizard ─────────────────────────────────────────────────────────────────

/** Lo que la cabecera del panel del agente puede pedirle al asistente: empezar con otra empresa. */
export type ContactEnrichmentChatWizardHandle = {
  reset: () => void;
  /**
   * F1 — si hay algo en curso que se pueda cancelar (el lote por Company IDs), lo cancela y
   * devuelve true: el panel deja a la vista el resultado y NO abre todavía la conversación nueva.
   * Devuelve false (o no existe) cuando no había nada que cancelar.
   */
  cancelInProgress?: () => boolean;
};

interface ContactEnrichmentChatWizardProps {
  initialCompany?: ContactEnrichmentInitialCompany;
  onCreateManualContact?: (ctx: ManualContactContext) => void;
  /**
   * `panel` (dentro del panel del agente): el hilo desplaza y la caja se queda
   * abajo. `page` (la pantalla suelta): columna centrada que desplaza con la página.
   */
  layout?: 'panel' | 'page';
  ref?: React.Ref<ContactEnrichmentChatWizardHandle>;
  /** Avisa de si hay una llamada en vuelo, para no ofrecer «Nueva conversación» a medias. */
  onBusyChange?: (busy: boolean) => void;
  /** F1 — texto de la caja mientras espera la empresa (por defecto, el de «Por empresa»). */
  placeholder?: string;
  /**
   * Bryan 17-11 — las otras formas de buscar (lote y contacto puntual), encima de la caja cuando
   * el asistente espera una empresa. Opcionales: escribir una empresa sigue como siempre.
   */
  modeOptions?: React.ReactNode;
  /**
   * Bryan 17-11 — «Buscarlas como lote»: se pegaron varios HubSpot IDs en «Por empresa». Sin él
   * (la pantalla suelta) lo escrito se busca como siempre.
   */
  onSearchAsBatch?: (raw: string) => void;
  /**
   * Dueña 24-11 — «Buscar a esta persona»: se pegó un perfil de LinkedIn de persona en «Por
   * empresa». Sin él (bandera de LinkedIn apagada o pantalla suelta) sólo se explica el error.
   */
  onSearchAsPerson?: (raw: string) => void;
}

export function ContactEnrichmentChatWizard({
  initialCompany,
  onCreateManualContact,
  layout = 'page',
  ref,
  onBusyChange,
  placeholder,
  modeOptions,
  onSearchAsBatch,
  onSearchAsPerson,
}: ContactEnrichmentChatWizardProps = {}) {
  const [state, dispatch] = React.useReducer(
    contactEnrichmentChatReducer,
    initialCompany,
    createInitialContactEnrichmentChatState,
  );

  const [composerText, setComposerText] = React.useState('');
  // Los países elegidos para el pedido vigente: viajan al lanzar la búsqueda (28-12).
  const searchCountryCodesRef = React.useRef<string[]>([]);
  const scrollRef = React.useRef<HTMLDivElement>(null);

  const { visibleCount, isRevealing } = useProgressiveReveal(state.messages.length);
  const isLoadingStep =
    state.step === 'resolving' ||
    state.step === 'creating_run' ||
    state.step === 'searching_contacts' ||
    state.step === 'searching_apollo' ||
    state.step === 'searching_lusha';
  // La búsqueda de contactos corre en segundo plano: mientras tanto se ve su avance real y
  // se puede empezar otra conversación (la búsqueda sigue en el Centro de procesos).
  const [search, setSearch] = React.useState<{ runId: string; requestId: string; startedAtMs: number } | null>(null);
  // La búsqueda que esta conversación espera (otra conversación la suelta sin cortarla).
  const awaitedRunRef = React.useRef<string | null>(null);
  // Sube con cada conversación nueva: lo que llegue de la anterior se descarta.
  const generationRef = React.useRef(0);
  const searchingInBackground = state.step === 'searching_contacts' && search !== null;
  const isTyping = isRevealing || (isLoadingStep && !searchingInBackground);
  const showActiveRegion = !isTyping && !searchingInBackground;

  React.useEffect(() => {
    onBusyChange?.(isLoadingStep && !searchingInBackground);
  }, [isLoadingStep, searchingInBackground, onBusyChange]);

  const composerInputRef = React.useRef<HTMLTextAreaElement>(null);

  // ── Autoscroll to bottom as messages reveal / step changes ──────────────────
  React.useEffect(() => {
    requestAnimationFrame(() => {
      const scrollEl =
        (scrollRef.current?.closest('.overflow-y-auto') as HTMLElement | null) ??
        (scrollRef.current?.parentElement as HTMLElement | null);
      if (scrollEl) {
        const prefersReduced =
          typeof window !== 'undefined' &&
          window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        scrollEl.scrollTo({
          top: scrollEl.scrollHeight,
          behavior: prefersReduced ? 'auto' : 'smooth',
        });
      }
    });
  }, [visibleCount, state.step, isTyping]);

  // ── Handlers ────────────────────────────────────────────────────────────────

  async function handleSubmitCompany() {
    if (!isComposerUnlocked(state)) return;
    const query = composerText.trim();
    if (!query) return;
    setComposerText('');
    // Bryan 04-11: después de una búsqueda (o un error) se sigue en la misma conversación.
    if (state.step !== 'await_company') {
      awaitedRunRef.current = null;
      setSearch(null);
      dispatch({ type: 'NEXT_COMPANY' });
    }

    // Dueña 24-11: el enlace de una persona (perfil de LinkedIn o contacto de HubSpot) no es una
    // empresa: antes se buscaba «Rosario Gómez Yáñez» o «app.hubspot.com». Se ofrece buscarla.
    const personSource = personLinkSource(query);
    if (personSource) {
      dispatch({ type: 'OFFER_PERSON', query, canSearch: Boolean(onSearchAsPerson), source: personSource });
      return;
    }

    // Bryan 17-11: varios HubSpot IDs no son una empresa: se ofrece buscarlos como lote.
    const batch = onSearchAsBatch ? companyQueryBatch(query) : null;
    if (batch) {
      dispatch(
        batch.kind === 'batch'
          ? { type: 'OFFER_BATCH', query, ids: batch.ids }
          : { type: 'BATCH_TOO_MANY', query, count: batch.count },
      );
      return;
    }

    dispatch({ type: 'SUBMIT_QUERY', query });

    // Un correo personal (gmail, hotmail…) no dice la empresa: se piden sus datos de una vez.
    // Lo mismo con un enlace de LinkedIn cuya ruta no dice el nombre (`/company/12345`).
    const queryKind = classifyCompanyQuery(query);
    if (queryKind === 'personal_email' || (queryKind === 'company_page' && !companyNameFromQuery(query))) {
      dispatch({ type: 'RESOLVED_NONE_NEEDS_DATA', prefill: extraDataPrefill(query) });
      return;
    }

    // AGENT2A-PROD-INCIDENT: el `catch` es lo que garantiza que el paso de carga
    // SIEMPRE se cierre. Sin él, una llamada que rechaza (invocación cortada,
    // red caída, función matada por la plataforma tras esperar a HubSpot) dejaba
    // el wizard en `resolving` para siempre: el spinner infinito del incidente.
    let result: Awaited<ReturnType<typeof resolveCompanyViaRoute>>;
    try {
      result = await resolveCompanyViaRoute({ ...buildResolveInput(query) });
    } catch {
      dispatch({
        type: 'RESOLVE_FAILED',
        message: CONTACT_ENRICHMENT_COMPANY_SEARCH_UNEXPECTED_ERROR_COPY,
      });
      return;
    }
    if (!result.success || !result.data) {
      dispatch({ type: 'RESOLVE_FAILED', message: result.error ?? 'Error buscando empresa' });
      return;
    }
    dispatch(planResolution(query, result.data));
  }

  function handleSelectCandidate(candidate: CompanyCandidate) {
    dispatch({ type: 'SELECT_CANDIDATE', candidate });
  }

  function handleContinueAsManual() {
    const kind = classifyCompanyQuery(state.query);
    const page = kind === 'company_page' ? parseCompanyPageUrl(state.query) : null;
    const manual: CompanyCandidate = {
      source: 'manual',
      // Un enlace de LinkedIn no es el nombre: va el nombre que dice su ruta (feedback 19-11).
      name: page ? page.nameGuess ?? state.query.trim() : state.query.trim(),
      domain: kind === 'domain' ? state.query.trim() : undefined,
      ...(page?.linkedinCompanyUrl ? { linkedinUrl: page.linkedinCompanyUrl } : {}),
      matchConfidence: 0.5,
    };
    dispatch({ type: 'SELECT_CANDIDATE', candidate: manual });
  }

  /** Con nombre, país y dominio se vuelve a buscar; si no aparece, va como empresa nueva. */
  async function handleExtraData(data: ExtraCompanyData) {
    dispatch({ type: 'SUBMIT_EXTRA_DATA', data });
    let result: Awaited<ReturnType<typeof resolveCompanyViaRoute>>;
    try {
      result = await resolveCompanyViaRoute(buildExtraDataResolveInput(data));
    } catch {
      dispatch({ type: 'RESOLVE_FAILED', message: CONTACT_ENRICHMENT_COMPANY_SEARCH_UNEXPECTED_ERROR_COPY });
      return;
    }
    if (!result.success || !result.data) {
      dispatch({ type: 'RESOLVE_FAILED', message: result.error ?? 'Error buscando empresa' });
      return;
    }
    dispatch(planExtraDataResolution(data, result.data));
  }

  /** Los países elegidos van sólo a la búsqueda: nunca a la ficha de la empresa (28-12). */
  async function handleConfirm(searchCountryCodes: string[]) {
    const candidate = state.selectedCandidate;
    if (!candidate) return;
    dispatch({ type: 'CONFIRM', countryName: searchCountryNames(searchCountryCodes) });
    const requestId = await createRequest(candidate, searchCountryCodes);
    // Abierta desde una empresa, elegir el país es lo último que se pregunta: se busca de una vez.
    if (requestId && state.autoSearch) await runSearch(requestId);
  }

  /** Crea el pedido de la empresa; devuelve su id (o `null`, ya avisado en el chat). */
  async function createRequest(candidate: CompanyCandidate, searchCountryCodes: string[] = []): Promise<string | null> {
    // Si mientras tanto se empezó otra conversación, lo que llegue ya no es de ésta.
    const generation = generationRef.current;
    searchCountryCodesRef.current = searchCountryCodes;

    // Mismo contrato que `handleSubmitCompany`: el paso de carga se cierra
    // incluso si la llamada rechaza (AGENT2A-PROD-INCIDENT).
    let result: Awaited<ReturnType<typeof createContactEnrichmentRequestAction>>;
    try {
      result = await createContactEnrichmentRequestAction(candidate, { searchCountryCodes });
    } catch {
      if (generation !== generationRef.current) return null;
      dispatch({
        type: 'RUN_FAILED',
        message: CONTACT_ENRICHMENT_REQUEST_UNEXPECTED_ERROR_COPY,
      });
      return null;
    }

    if (generation !== generationRef.current) return null;
    if (!result.success || !result.requestId) {
      dispatch({ type: 'RUN_FAILED', message: result.error ?? 'Error creando la request de enriquecimiento' });
      return null;
    }
    dispatch({ type: 'REQUEST_CREATED', requestId: result.requestId });
    return result.requestId;
  }

  /**
   * AGENT2-ROUTING-WIRE-1 — single automatic search entry point.
   *
   * Runs the Apollo→Lusha automatic router through the browser store of contact
   * searches (`contact-search-runs-client`), which POSTs to
   * `/api/contact-enrichment/requests/[id]/search` — the same core the former
   * server action called. By route, so the panel can be minimized or closed, several
   * searches can run at once and the process center follows them (dueña 20-10). The
   * user picks nothing: the
   * primary provider (Apollo) and the fallback provider (Lusha) are decided by
   * the orchestrator, gated by ENABLE_CONTACT_ENRICHMENT_AUTOMATIC_ROUTING.
   *
   * The action always leaves candidates in pending_review — it never approves
   * or creates official contacts and never writes to HubSpot. With the flag off
   * (the production default) it is a safe no-op and the UI shows a "routing
   * disabled" notice for QA.
   */
  async function handleSearchContacts() {
    const requestId = state.requestId;
    if (!requestId || state.step !== 'done') return;
    await runSearch(requestId);
  }

  /** Lanza la búsqueda del pedido y sigue su respuesta hasta el mensaje final. */
  async function runSearch(requestId: string) {
    const store = getContactSearchRunsStore();
    if (!store) return;
    dispatch({ type: 'AUTOMATIC_ROUTING_START' });
    const runId = newContactSearchRunId();
    awaitedRunRef.current = runId;
    setSearch({ runId, requestId, startedAtMs: Date.now() });

    // Mismo contrato que los otros dos pasos (AGENT2A-PROD-INCIDENT): el paso de carga
    // se cierra siempre, también si se perdió la respuesta.
    const response = await store.startRun({
      id: runId,
      requestId,
      accountId: state.selectedCandidate?.sellupAccountId ?? null,
      companyName: state.selectedCandidate?.name ?? state.query,
      // Ficha de empresa (02-12): abierta desde la empresa, el aviso puede sugerir completar datos.
      fromAccount: state.autoSearch === true,
      searchCountryCodes: searchCountryCodesRef.current,
    });
    settleSearch(runId, response);
  }

  /**
   * Bryan 01-12 — abierto desde una empresa: Rumbo busca de una vez. Si ya hay una búsqueda en
   * curso de esa empresa, muestra ésa (no lanza otra); si terminó hace poco, busca de nuevo (los
   * frenos de costo evitan pagar dos veces).
   */
  async function startPreloadedSearch() {
    const candidate = state.selectedCandidate;
    if (!candidate) return;
    const store = getContactSearchRunsStore();
    const active = candidate.sellupAccountId && store ? store.activeRunForAccount(candidate.sellupAccountId) : null;
    if (active && store) {
      const follow = store.followRun(active.id);
      if (!follow) {
        // Lanzada antes de recargar: sigue en el servidor, pero su respuesta no llega aquí.
        dispatch({ type: 'SEARCH_RUNNING_ELSEWHERE' });
        return;
      }
      dispatch({ type: 'ATTACH_RUNNING_SEARCH', requestId: active.requestId });
      awaitedRunRef.current = active.id;
      setSearch({ runId: active.id, requestId: active.requestId, startedAtMs: active.startedAtMs });
      settleSearch(active.id, await follow);
      return;
    }
    // 28-12 (caso Gensler): la ficha está en un país que el equipo no atiende ⇒ se pregunta dónde
    // buscar. En los demás casos arranca sola, como pidió Bryan el 01-12.
    const generation = generationRef.current;
    const asksCountry = shouldAskSearchCountry(candidate.countryCode, await loadTeamSearchCountry());
    if (generation !== generationRef.current) return;
    if (asksCountry) {
      dispatch({ type: 'ASK_SEARCH_COUNTRY', companyCountryName: searchCountryNames([candidate.countryCode ?? '']) ?? '' });
      return;
    }
    const requestId = await createRequest(candidate);
    if (requestId) await runSearch(requestId);
  }

  // Una sola vez por conversación (también con el doble montaje de StrictMode).
  const autoStartedRef = React.useRef(false);
  React.useEffect(() => {
    if (!state.autoSearch || state.step !== 'creating_run' || autoStartedRef.current) return;
    autoStartedRef.current = true;
    void startPreloadedSearch();
    // Rationale: arranca UNA vez al montar con la empresa precargada; lo demás va por el reducer.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** La respuesta de la búsqueda que esta conversación espera: el mensaje final o el error. */
  function settleSearch(runId: string, response: ContactSearchRunResponse) {
    // Si se empezó otra conversación, el resultado lo avisa el Centro de procesos.
    if (awaitedRunRef.current !== runId) return;
    awaitedRunRef.current = null;
    setSearch(null);
    if (!response.ok) {
      dispatch({
        type: 'RUN_FAILED',
        message: response.code === 'detached' ? response.message : CONTACT_ENRICHMENT_SEARCH_CONTACTS_UNEXPECTED_ERROR_COPY,
      });
      return;
    }
    const result = response.result;
    if (!result.success) {
      dispatch({
        type: 'RUN_FAILED',
        message: result.blockedReason ?? 'No se pudo iniciar la búsqueda de contactos',
      });
      return;
    }
    // Bryan 04-11: el panel ya no se cierra al encontrar. El resultado queda a la vista y se
    // puede seguir con otra empresa; a «Por revisar» se va desde el aviso o el Centro de procesos.
    dispatch({ type: 'AUTOMATIC_ROUTING_SETTLED', result });
  }

  function handleReset() {
    generationRef.current += 1;
    setComposerText('');
    // La búsqueda en curso no se corta: sigue en el Centro de procesos.
    awaitedRunRef.current = null;
    setSearch(null);
    dispatch({ type: 'RESET' });
  }

  React.useImperativeHandle(ref, () => ({ reset: handleReset }));

  const composerUnlocked = isComposerUnlocked(state);

  // La caja se enfoca sola en cuanto se puede escribir en ella.
  React.useEffect(() => {
    if (!composerUnlocked) return;
    const id = setTimeout(() => composerInputRef.current?.focus(), 60);
    return () => clearTimeout(id);
  }, [composerUnlocked]);

  // Las empresas encontradas, como opciones numeradas de la pregunta del agente.
  const candidateOptions: ChatQuestionOptionDetail[] = state.candidates.map((candidate, index) => ({
    value: candidateKey(candidate, index),
    label: candidate.name,
    description: candidateDescription(candidate),
    hint: SOURCE_LABELS[candidate.source],
  }));

  // ── Render ────────────────────────────────────────────────────────────────────

  const isPanel = layout === 'panel';

  // Dueña 20-10: mientras busca, la espera ocupa TODO el panel (como la búsqueda de empresas y
  // la preparación de Rumbo): sin la conversación arriba ni la caja de escribir abajo.
  if (searchingInBackground && search) {
    return (
      <div
        className={cn(
          'flex flex-col',
          isPanel ? 'h-full min-h-0 flex-1 px-4 py-5' : 'mx-auto min-h-full w-full max-w-2xl',
        )}
      >
        <ContactSearchLoader
          requestId={search.requestId}
          startedAtMs={search.startedAtMs}
          companyName={state.selectedCandidate?.name ?? state.query}
        />
        {/* Bryan 01-12 — abierta desde una empresa no se confirma nada: por si no era ésa. La
            búsqueda no se corta: sigue en el Centro de procesos. */}
        {state.autoSearch && (
          <div className="flex justify-center pb-2">
            <SecondaryReset onReset={handleReset} label="Cambiar empresa" />
          </div>
        )}
      </div>
    );
  }

  return (
    <div
      className={cn(
        'flex flex-col',
        isPanel ? 'h-full min-h-0 flex-1' : 'mx-auto min-h-full w-full max-w-2xl',
      )}
    >
      <div className={cn(isPanel && 'min-h-0 flex-1 overflow-y-auto px-4 py-5')}>
      <div ref={scrollRef} className="flex flex-col gap-4 pb-4">
        <AgentChatTimeline
          messages={state.messages}
          visibleCount={visibleCount}
          isTyping={isTyping}
          typingLabel={typingLabelForStep(state.step)}
        />

        {showActiveRegion && (
          <div className="space-y-3">
            {state.step === 'selecting_company' && (
              <>
                {/* Las coincidencias son una pregunta del agente: se elige tocando
                    una o con la tecla de su número. */}
                <ChatQuestionCard
                  aria-label="Elige la empresa"
                  question={{ options: candidateOptions }}
                  active
                  onAnswer={(key) => {
                    const index = candidateOptions.findIndex((option) => option.value === key);
                    const candidate = state.candidates[index];
                    if (candidate) handleSelectCandidate(candidate);
                  }}
                />
                <Button
                  variant="outline"
                  size="sm"
                  onClick={handleContinueAsManual}
                  className="w-full"
                >
                  <PenLine className="h-4 w-4" aria-hidden />
                  Continuar como empresa manual
                </Button>
                <SecondaryReset onReset={handleReset} label="Buscar otra empresa" />
              </>
            )}

            {state.step === 'needs_extra_data' && (
              <ExtraDataCard
                prefill={state.extraDataPrefill ?? { name: '', domain: '' }}
                onConfirm={handleExtraData}
                onReset={handleReset}
              />
            )}

            {state.step === 'confirming' && state.selectedCandidate && (
              <CompanyChip candidate={state.selectedCandidate} />
            )}

            {state.step === 'done' && (
              <div className="space-y-3">
                {state.runResult && (
                  <RunResultSnapshot
                    runResult={state.runResult}
                    candidate={state.selectedCandidate}
                    apolloResult={state.apolloResult}
                    lushaResult={state.lushaResult}
                    provider={state.selectedProvider}
                    onCreateManualContact={
                      onCreateManualContact && state.selectedCandidate?.sellupAccountId
                        ? () =>
                            onCreateManualContact({
                              accountId: state.selectedCandidate!.sellupAccountId!,
                              runId: state.runResult!.runId,
                              companyName: state.selectedCandidate?.name ?? null,
                              companyDomain: state.selectedCandidate?.domain ?? null,
                            })
                        : undefined
                    }
                  />
                )}
                {state.reviewTarget && (
                  <ContactSearchReviewActions accountId={state.reviewTarget.accountId} />
                )}
                {!state.automaticResult && !state.searchElsewhere && (
                  <>
                    <AutomaticEnrichmentInfoCard />
                    <Button onClick={handleSearchContacts} className="w-full">
                      <Sparkles className="h-4 w-4" aria-hidden />
                      Buscar contactos con IA
                    </Button>
                  </>
                )}
              </div>
            )}

            {state.step === 'offer_batch' && state.batchOffer && onSearchAsBatch && (
              <Button
                className="w-full"
                onClick={() => onSearchAsBatch(state.batchOffer!.raw)}
                data-testid="contact-enrichment-search-as-batch"
              >
                <Layers className="h-4 w-4" aria-hidden />
                {batchOfferButtonLabel(state.batchOffer.ids.length)}
              </Button>
            )}

            {state.step === 'offer_person' && state.personOffer?.canSearch && onSearchAsPerson && (
              <Button
                className="w-full"
                onClick={() => onSearchAsPerson(state.personOffer!.raw)}
                data-testid="contact-enrichment-search-as-person"
              >
                <UserSearch className="h-4 w-4" aria-hidden />
                {PERSON_OFFER_BUTTON_LABEL}
              </Button>
            )}

            {state.step === 'error' && (
              <Alert variant="destructive">
                <AlertTitle>No se pudo continuar</AlertTitle>
                <AlertDescription>
                  <p>{state.errorMessage ?? 'Error desconocido'}</p>
                  <Button variant="outline" size="sm" onClick={handleReset} className="mt-3">
                    Intentar de nuevo
                  </Button>
                </AlertDescription>
              </Alert>
            )}
          </div>
        )}
      </div>

      </div>

      {/* La caja de escribir de Thema. Se enciende cuando el agente espera el nombre de la
          empresa, también después de una búsqueda; el resto del flujo se contesta eligiendo. */}
      <div className={cn(isPanel ? 'shrink-0 px-4 pb-4 pt-2' : 'sticky bottom-0 mt-auto bg-background pb-2 pt-3')}>
        {modeOptions && composerUnlocked && showActiveRegion && state.step !== 'offer_batch' && (
          <div className="mb-3">{modeOptions}</div>
        )}
        {state.step === 'confirming' && state.selectedCandidate && showActiveRegion ? (
          <CompanySearchCountryConfirm
            key={candidateKey(state.selectedCandidate, 0)}
            candidate={state.selectedCandidate}
            searchesOnConfirm={state.autoSearch === true}
            onConfirm={handleConfirm}
            onReset={handleReset}
          />
        ) : (
          <ChatComposer
            compact
            value={composerUnlocked ? composerText : ''}
            onChange={setComposerText}
            onSend={handleSubmitCompany}
            placeholder={
              composerUnlocked && state.step !== 'await_company'
                ? NEXT_COMPANY_PLACEHOLDER
                : composerPlaceholder(state.step, placeholder)
            }
            disabled={!composerUnlocked}
            // Bryan 17-11: caben 10 HubSpot IDs pegados (para ofrecer el lote).
            maxLength={400}
            inputRef={composerInputRef}
          />
        )}
      </div>
    </div>
  );
}

// ── Sub-components ───────────────────────────────────────────────────────────────

/**
 * Bryan 01-12 — bajo el mensaje final de una búsqueda de UNA empresa con algo por revisar:
 * «Revisar en empresa» (la pestaña Contactos de esa empresa; si está abierta, cambia de
 * pestaña) y «Ver en Por revisar» (la cola de candidatos). Debajo, la invitación a seguir.
 */
export function ContactSearchReviewActions({ accountId }: { accountId: string | null }) {
  return (
    <div className="space-y-3" data-testid="contact-search-review-actions">
      <div className="flex flex-wrap gap-2">
        {accountId && (
          <Button
            type="button"
            size="sm"
            className="flex-1"
            onClick={() => requestAccountContactsReview(accountId, (href) => window.location.assign(href))}
            data-testid="contact-search-review-account"
          >
            <Building2 className="h-4 w-4" aria-hidden />
            {CONTACT_SEARCH_REVIEW_ACCOUNT_LABEL}
          </Button>
        )}
        <Button
          type="button"
          size="sm"
          variant={accountId ? 'outline' : 'default'}
          className="flex-1"
          onClick={() => window.location.assign(CONTACT_SEARCH_REVIEW_HREF)}
          data-testid="contact-search-review-queue"
        >
          <Inbox className="h-4 w-4" aria-hidden />
          {CONTACT_SEARCH_REVIEW_QUEUE_LABEL}
        </Button>
      </div>
      <p className="text-sm text-muted-foreground">{NEXT_COMPANY_HINT}</p>
    </div>
  );
}

function SecondaryReset({ onReset, label }: { onReset: () => void; label: string }) {
  return (
    <Button variant="ghost" size="sm" onClick={onReset} className="text-muted-foreground">
      {label}
    </Button>
  );
}

// ── Automatic enrichment info (AGENT2-ROUTING-WIRE-1) ─────────────────────────
//
// Replaces the former ProviderSelector. The user no longer chooses a provider:
// this is a neutral notice describing that routing (primary + optional fallback)
// happens automatically. Deliberately names no provider as a user decision.

function AutomaticEnrichmentInfoCard() {
  return (
    <SurfaceCard className="space-y-2 p-4">
      <div className="flex items-center gap-2">
        <div className="flex h-7 w-7 items-center justify-center rounded-xl bg-primary/10">
          <Sparkles className="h-3.5 w-3.5 text-primary" aria-hidden />
        </div>
        <p className="text-sm font-semibold text-foreground">Búsqueda automática de contactos</p>
      </div>
      <p className="text-xs text-muted-foreground">
        SellUp buscará contactos automáticamente usando el proveedor configurado.
      </p>
      <p className="text-xs text-muted-foreground">
        Si el proveedor principal no encuentra resultados suficientes, SellUp podrá intentar un
        proveedor alternativo según configuración.
      </p>
      <p className="border-t border-border/50 pt-2 text-xs text-muted-foreground">
        Los candidatos quedan en revisión humana; no se crean contactos finales ni se escribe en
        HubSpot sin tu aprobación. El teléfono personal queda fuera de alcance.
      </p>
    </SurfaceCard>
  );
}

function ExtraDataCard({
  prefill,
  onConfirm,
  onReset,
}: {
  prefill: ExtraDataPrefill;
  onConfirm: (data: ExtraCompanyData) => void;
  onReset: () => void;
}) {
  const [name, setName] = React.useState(prefill.name);
  const [countryCode, setCountryCode] = React.useState<string | null>(null);
  const [domain, setDomain] = React.useState(prefill.domain);
  const hasEnough = name.trim().length > 0 || domain.trim().length > 0;
  const cardRef = React.useRef<HTMLDivElement>(null);

  // El formulario aparece debajo de la conversación: se lleva a la vista al montarse
  // (antes quedaba fuera, abajo, y sólo se veía «Completa el dato adicional abajo»).
  React.useEffect(() => {
    const id = requestAnimationFrame(() => cardRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }));
    return () => cancelAnimationFrame(id);
  }, []);

  function submit() {
    if (!hasEnough) return;
    onConfirm({
      name: name.trim(),
      domain: domain.trim(),
      countryCode,
      countryName: LATAM_COUNTRIES.find((c) => c.code === countryCode)?.name ?? null,
    });
  }

  return (
    <div ref={cardRef}>
      <SurfaceCard className="space-y-4 p-5">
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          <Field label="Nombre de la empresa">
            <Input
              id="extra-data-name"
              placeholder="Ej.: Acme S.A."
              value={name}
              onChange={(e) => setName(e.target.value)}
              autoFocus={!prefill.name}
            />
          </Field>
          <Field label="País">
            <Select
              value={countryCode}
              onValueChange={(next) => setCountryCode(next ? String(next) : null)}
              items={LATAM_COUNTRIES.map((c) => ({ value: c.code, label: c.name }))}
            >
              <SelectTrigger id="extra-data-country" className="w-full" aria-label="País de la empresa">
                <SelectValue placeholder="Elige el país" />
              </SelectTrigger>
              <SelectContent>
                {LATAM_COUNTRIES.map((c) => (
                  <SelectItem key={c.code} value={c.code}>
                    {c.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          <Field label="Dominio o sitio web">
            <Input
              id="extra-data-domain"
              placeholder="empresa.com"
              value={domain}
              onChange={(e) => setDomain(e.target.value)}
              autoFocus={Boolean(prefill.name) && !prefill.domain}
            />
          </Field>
          <p className="text-xs text-muted-foreground">
            Con el nombre o el dominio basta; el país ayuda a no confundirla con otra.
          </p>
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="ghost" size="sm" onClick={onReset} className="text-muted-foreground">
              Buscar otra empresa
            </Button>
            <Button type="submit" disabled={!hasEnough} className="flex-1">
              <Search className="h-4 w-4" aria-hidden />
              Buscar con estos datos
            </Button>
          </div>
        </form>
      </SurfaceCard>
    </div>
  );
}
