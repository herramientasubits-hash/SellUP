'use client';

import { useProgressiveReveal } from './use-progressive-reveal';
import * as React from 'react';
import { resolveCompetitorReferenceAction } from '@/modules/prospect-batches/competitor-search/actions';
import type { AgentChatBulkPrefill, AgentChatReferencePrefill } from '@/modules/prospect-batches/agent-runs/agent-chat-events';
import { LATAM_COUNTRIES } from '@/modules/prospect-batches/types';
import { validateExploratorySearch } from '@/modules/industry-catalog/action';
import { detectIncompatibleSubindustries } from '@/modules/industry-catalog/catalog-utils';
import {
  prospectWizardReducer,
  createInitialProspectWizardState,
  deriveWizardMessages,
  getWizardProgress,
  canValidateWizard,
  buildExploratoryFormInput,
  buildSearchModePayload,
  getSearchCountryCodes,
} from '@/modules/prospect-batches/chat-wizard';
import type {
  EditableWizardStep,
  WizardBlockingIssue,
  WizardWarning,
  WizardMessageContext,
  CriteriaGuardResult,
} from '@/modules/prospect-batches/chat-wizard';
import type { ActiveIndustryCatalog } from '@/modules/industry-catalog/types';
import type { SearchableSelectOption } from '@/components/forms/searchable-select';
import type { MultiSelectOption } from '@/components/forms/multi-select';
import { EXPLORATORY_SEARCH_LIMITS } from '@/modules/industry-catalog/schema';
import { detectPromptInjection, normalizeCriteria } from '@/modules/industry-catalog/schema';
import { executeWizardRunViaRoute, getAgentRunsStore } from '@/modules/prospect-batches/agent-runs/agent-runs-client';
import {
  BULK_SEARCH_STARTED_EVENT,
  createBulkSearchViaRoute,
  listBulkSearchesViaRoute,
} from '@/modules/prospect-batches/bulk-search/bulk-search-client';
import { BULK_WIZARD_POLL_MS, bulkWizardSuccessAction } from '@/modules/prospect-batches/bulk-search/bulk-search-display';
import type { BulkLaunchOutcome, BulkSearchSurface } from '@/components/prospect-batches/bulk-search/bulk-search-launch';
import { resolveWizardLushaCriteria } from '@/modules/prospect-batches/wizard-lusha-criteria';
import { ChatComposer } from '@/components/chat';
import { Stepper, type StepperStep } from '@/components/navigation/stepper';
import { getWizardProgressSteps } from '@/modules/prospect-batches/chat-wizard/wizard-selectors';
import { WizardMessageList } from './wizard-message-list';
import { CorporateTreeFlow } from '@/components/prospect-batches/corporate-tree/corporate-tree-flow';
import { NameSearchFlow } from '@/components/prospect-batches/name-search/name-search-flow';
import { WizardActiveStep, WIZARD_QUESTION_STEPS } from './wizard-active-step';
import { SubmittingPanel } from './wizard-execution-panels';
import {
  WizardConversationSummary,
  RestartConfirmation,
} from './wizard-conversation-summary';
import { getComposerMode, getComposerPlaceholder } from './wizard-composer-utils';
import { useWizardMessageSound } from './use-wizard-message-sound';
// AGENT1-APOLLO-CONTINUATION-WIZARD-WIRING § 2 — la continuación, conectada.
import type { WizardDiscoveryProviderKey } from '@/modules/prospect-batches/chat-wizard-execution/wizard-provider-resolver';
import type { NoNewCandidatesBreakdown } from '@/modules/prospect-batches/chat-wizard-execution/wizard-no-new-candidates-copy';
import type { WizardShortfallReason } from '@/modules/prospect-batches/chat-wizard-execution/wizard-shortfall-reasons';
import type { WizardPersistenceOutcome } from '@/modules/prospect-batches/chat-wizard-execution/wizard-result-copy';
// A1-APOLLO-QA-CONTROL-SURFACE-1 — superficie administrativa de proveedor por
// corrida. La capacidad la resuelve el servidor; aquí sólo se guarda la elección
// del administrador y se envía como PETICIÓN.
import {
  NO_PROVIDER_OVERRIDE_CAPABILITY,
  type WizardProviderOverrideCapability,
  type WizardRunSelectableProvider,
} from '@/modules/prospect-batches/chat-wizard-execution/wizard-run-provider-capability';
import type { ApolloRunModeLimits } from './wizard-run-provider-copy';
// AGENT1-MACRO-V2-BUDGET-GATE-PREFLIGHT-1 — instantánea de presupuesto resuelta
// en el servidor; aquí sólo se transporta hasta el panel que decide qué ofrecer.
import type { WizardBudgetPreflight } from '@/modules/prospect-batches/chat-wizard-execution/wizard-budget-preflight';
import { toAcceptedForTargetSummary } from '@/modules/prospect-batches/accepted-for-target';

// ── Error code → user-facing message mapping ──────────────────────────────────
// Extracted to a separate module so tests can import without a DOM environment.

import {
  mapExecutionError,
  mapPersistenceNotReady,
  mapProviderSkip,
  mapBudgetExceeded,
} from './wizard-execution-error-map';

// ── Constants ─────────────────────────────────────────────────────────────────

const SUMMARY_STEPS = new Set([
  'summary',
  'validating',
  'validated',
  'submitting',
  'success',
  'blocked',
  'error',
]);

/** Cómo se llama cada paso en el indicador de progreso. Cortos: caben seis en el panel. */
const STEP_LABELS: Record<string, string> = {
  search_type: 'Tipo',
  reference_company: 'Empresa',
  country: 'País',
  industry: 'Industria',
  subindustries: 'Enfoque',
  additional_criteria: 'Criterios',
  // Prod 06-10: el indicador decía «summary» (la clave sin traducir).
  summary: 'Resumen',
};

/** Pasos a los que se puede volver tocando el indicador. */
const STEPPER_EDITABLE_STEPS = new Set<string>([
  'search_type',
  'reference_company',
  'country',
  'industry',
  'subindustries',
  'additional_criteria',
]);

// ── Main component ────────────────────────────────────────────────────────────

/**
 * Lo que el contenedor del asistente (la cabecera del panel del agente) puede
 * pedirle: empezar de nuevo. Pasa por la misma confirmación que el botón
 * «Comenzar de nuevo» de dentro; no reinicia nada por su cuenta.
 */
export type ProspectChatWizardHandle = {
  requestRestart: () => void;
};

type ProspectChatWizardProps = {
  ref?: React.Ref<ProspectChatWizardHandle>;
  /**
   * Avisa de si «empezar de nuevo» tiene sentido ahora mismo: no mientras la
   * generación está en vuelo, que tampoco ofrecía ese botón.
   */
  onRestartAvailabilityChange?: (available: boolean) => void;
  /**
   * Avisa de la corrida que este chat tiene en vuelo (su id) o `null`. Con una en
   * vuelo, el «+» del panel no la cancela: la deja en el Centro de procesos y
   * empieza una conversación nueva.
   */
  onRunningChange?: (clientRequestId: string | null) => void;
  /**
   * «Buscar competidores» desde una cuenta: la conversación arranca en
   * «Competidores de una empresa» con esta cuenta como referencia (una vez).
   */
  /** Competidores o proveedores con la referencia ya elegida (cuenta o nombre; feedback 04-12). */
  initialReferencePrefill?: AgentChatReferencePrefill | null;
  onReferencePrefillConsumed?: () => void;
  /** Propuesta 17-12 — empresas marcadas en la Lista de empresas → flujo por lotes sin tabla. */
  initialBulkPrefill?: AgentChatBulkPrefill | null;
  onBulkPrefillConsumed?: () => void;
  catalog: ActiveIndustryCatalog;
  onClose: () => void;
  executionEnabled?: boolean;
  /**
   * Q3F-5BB.3E — When true, the final search step uses Lusha as a HIDDEN
   * discovery provider (read-only) if the collected criteria are compatible.
   * The conversational flow is identical either way; Lusha only backs the final
   * "Buscar con IA" search. Gated by ENABLE_LUSHA_PREVIEW upstream. Default false.
   */
  lushaPreviewEnabled?: boolean;
  /**
   * AGENT1-AUTO-PROVIDER-CASCADE-1 — el proveedor lo decide el sistema (Apollo y,
   * si no alcanza, Lusha). Resuelto en el servidor; ausente ⇒ `false`, el
   * comportamiento previo.
   */
  autoProviderCascade?: boolean;
  /**
   * A1-APOLLO-WIZARD-1 — proveedor de descubrimiento resuelto EN EL SERVIDOR por
   * `resolveWizardDiscoveryProvider()`, la misma función que enruta la ejecución.
   * `null`/ausente = sin resolución conocida; el indicador lo dice en lugar de
   * asumir un default. El cliente nunca lo deduce de flags ni de env.
   */
  discoveryProvider?: WizardDiscoveryProviderKey | null;
  /**
   * A1-APOLLO-QA-CONTROL-SURFACE-1 § 2 — capacidad SANITIZADA resuelta en el
   * servidor (sesión + rol admin + `ENABLE_WIZARD_RUN_PROVIDER_OVERRIDE`).
   *
   * Ausente ⇒ sin capacidad, que es el default de todo el sistema y el estado
   * actual de Producción. Este objeto NO es una autorización: la ejecución vuelve
   * a derivar autoridad y flags server-side, así que un cliente que lo manipule no
   * consigue Apollo.
   */
  providerOverrideCapability?: WizardProviderOverrideCapability;
  /**
   * § 5 — topes efectivos de la modalidad de dos rondas, resueltos server-side por
   * las mismas funciones que gobiernan la reserva. `null` ⇒ no se anuncia ninguna
   * cifra, en vez de repetir los defaults del código a mano.
   */
  apolloRunModeLimits?: ApolloRunModeLimits | null;
  /**
   * AGENT1-MACRO-V2-BUDGET-GATE-PREFLIGHT-1 — saldo del período vigente y coste
   * del peor caso de cada proveedor seleccionable, resueltos server-side por las
   * MISMAS funciones que calculan la reserva.
   *
   * No es una autorización ni una reserva: la RPC atómica sigue siendo la única
   * autoridad. Sólo permite que la pantalla avise antes de ofrecer un botón cuyo
   * rechazo ya se conoce. Ausente/`null` ⇒ sin instantánea, no se bloquea nada.
   */
  budgetPreflight?: WizardBudgetPreflight | null;
  /**
   * AGENT1-SUPPLIER-SEARCH-1 — `ENABLE_AGENT1_SUPPLIER_SEARCH`, resuelto en el
   * servidor. Sólo enciende la opción «Proveedores de una empresa» en el chat; el
   * servidor vuelve a mirar la bandera al ejecutar. Ausente ⇒ `false`.
   */
  supplierSearchEnabled?: boolean;
  /**
   * GROWTH-BULK-SEARCH-1 — la búsqueda masiva de Growth: «hasta N» empresas por
   * rondas. Sólo llega desde Prospección masiva; ausente ⇒ el resumen es el de
   * siempre.
   */
  bulkSearch?: BulkSearchSurface | null;
};

export function ProspectChatWizard({
  catalog,
  onClose,
  executionEnabled = false,
  lushaPreviewEnabled = false,
  autoProviderCascade = false,
  discoveryProvider = null,
  providerOverrideCapability = NO_PROVIDER_OVERRIDE_CAPABILITY,
  apolloRunModeLimits = null,
  budgetPreflight = null,
  supplierSearchEnabled = false,
  bulkSearch = null,
  ref,
  onRestartAvailabilityChange,
  onRunningChange,
  initialReferencePrefill = null,
  onReferencePrefillConsumed,
  initialBulkPrefill = null,
  onBulkPrefillConsumed,
}: ProspectChatWizardProps) {
  const [state, dispatch] = React.useReducer(
    prospectWizardReducer,
    undefined,
    () =>
      createInitialProspectWizardState({
        catalogVersion: catalog.version,
        defaultRequestedCount: EXPLORATORY_SEARCH_LIMITS.requestedCount.default,
        supplierSearchEnabled,
        // La quinta forma sólo existe si el servidor ofreció la búsqueda masiva.
        bulkSearchEnabled: bulkSearch !== null,
      }),
  );

  React.useImperativeHandle(ref, () => ({
    requestRestart: () => dispatch({ type: 'REQUEST_RESTART' }),
  }));

  const canRestart = state.currentStep !== 'submitting' && state.currentStep !== 'welcome';
  React.useEffect(() => {
    onRestartAvailabilityChange?.(canRestart);
  }, [canRestart, onRestartAvailabilityChange]);

  // clientRequestId — generated once when entering validated state, reset on restart
  const clientRequestIdRef = React.useRef<string | null>(null);
  // «Competidores» con varios países: las corridas extra ya lanzadas, por corrida.
  const extraCountriesLaunchedRef = React.useRef<Set<string>>(new Set());
  // AGENT1-RUN-LIVE-PROGRESS-1 — el id de la corrida en vuelo, para que la espera
  // lea su etapa. Estado (no la ref) porque se pinta.
  const [runningRequestId, setRunningRequestId] = React.useState<string | null>(null);
  // Dueña 28-10 — una búsqueda masiva recién lanzada se queda en este panel con la
  // MISMA espera que una búsqueda normal: la etapa en vivo es la de su ronda en curso.
  const [bulkRun, setBulkRun] = React.useState<{ id: string; startedAtMs: number } | null>(null);
  const inFlightRequestId = state.currentStep === 'submitting' ? runningRequestId : null;
  React.useEffect(() => {
    onRunningChange?.(inFlightRequestId);
  }, [inFlightRequestId, onRunningChange]);

  // Criteria text draft for the composer — reset on submit or skip
  const [criteriaText, setCriteriaText] = React.useState('');


  // ── Derived context for messages ──────────────────────────────────────────

  const messageContext = React.useMemo<WizardMessageContext>(
    () => ({
      countries: LATAM_COUNTRIES,
      industries: catalog.industries.map((i) => ({ id: i.id, name: i.name })),
      subindustries: catalog.subindustries.map((s) => ({
        id: s.id,
        name: s.name,
      })),
    }),
    [catalog],
  );

  const messages = React.useMemo(
    () => deriveWizardMessages(state, messageContext),
    [state, messageContext],
  );

  // ── Sound: short mechanical keyboard click when AI message appears ──────────
  // Extraído a un hook propio; comportamiento idéntico.
  const playMessageSound = useWizardMessageSound();

  // ── Progressive reveal: show messages one-by-one with typing delay ──────────
  // Ver `useProgressiveReveal`: sobrevive a cualquier redibujo (antes se trababa
  // en «Escribiendo…» si el estado cambiaba sin agregar mensajes).
  const { visibleCount, isTyping } = useProgressiveReveal(messages.length, (index) => {
    if (messages[index]?.role === 'assistant') playMessageSound();
  });

  const progress = React.useMemo(() => getWizardProgress(state), [state]);

  // ── Hidden Lusha provider decision for the final search step ────────────────
  // Pure: classifies the collected criteria + builds the read-only Lusha input.
  // NEVER runs Lusha — the explicit "Buscar con IA" click is the only trigger.
  const lushaCriteria = React.useMemo(
    () =>
      resolveWizardLushaCriteria(
        {
          countryCode: state.countryCode,
          industryId: state.industryId,
          subindustryIds: state.subindustryIds,
          additionalCriteriaRaw: state.additionalCriteriaRaw,
        },
        catalog,
        lushaPreviewEnabled,
      ),
    [
      state.countryCode,
      state.industryId,
      state.subindustryIds,
      state.additionalCriteriaRaw,
      catalog,
      lushaPreviewEnabled,
    ],
  );

  // ── § 3 · proveedor pedido para ESTA corrida ────────────────────────────────
  // `undefined` = el administrador no tocó el selector. Ese es el valor inicial a
  // propósito: sin petición, la acción no consulta el rol y la corrida resuelve al
  // predeterminado global igual que antes del hito. La selección vive sólo en
  // estado de React — nunca en localStorage, cookies, perfil ni configuración
  // global — así que no puede sobrevivir a una corrida nueva ni contaminar a otro
  // usuario.
  const [requestedProvider, setRequestedProvider] = React.useState<
    WizardRunSelectableProvider | undefined
  >(undefined);

  // ── § 11 · cifras reales de la modalidad de dos rondas ──────────────────────
  const [twoRoundOutcome, setTwoRoundOutcome] = React.useState<{
    roundsExecuted: number | null;
    eligibleCompaniesFound: number | null;
  } | null>(null);

  // ── QUERY-QUALITY-2 § 8 · distribución REAL de descartes ────────────────────
  // El copy de «no encontramos empresas nuevas» se deriva de esto. Sin dato, la
  // UI no afirma ninguna causa concreta.
  const [noNewCandidatesBreakdown, setNoNewCandidatesBreakdown] =
    React.useState<NoNewCandidatesBreakdown | null>(null);

  // AGENT1-CRITERIA-QUICK-WINS-1 § 2 — por qué la corrida no llegó a la meta.
  const [shortfallReasons, setShortfallReasons] =
    React.useState<WizardShortfallReason[] | null>(null);
  // FEEDBACK 14-12 — Apollo sin cupo: aviso de datos pobres al terminar.
  const [dataQualityNotice, setDataQualityNotice] = React.useState<string | null>(null);

  // ── PERSISTENCE-READINESS-4 § 8 · resultado REAL de la escritura ────────────
  // Gana sobre historial y calidad al resolver el copy: un fallo de
  // almacenamiento no es una razón de historial y pedirle al usuario que repita
  // la búsqueda le costaría los créditos otra vez.
  const [persistenceOutcome, setPersistenceOutcome] =
    React.useState<WizardPersistenceOutcome | null>(null);



  // ── Catalog options derived for UI ────────────────────────────────────────

  const industryOptions = React.useMemo<SearchableSelectOption[]>(
    () =>
      catalog.industries.map((i) => ({
        value: i.id,
        label: i.name,
        description: i.description ?? undefined,
      })),
    [catalog.industries],
  );

  const subindustryOptions = React.useMemo<MultiSelectOption[]>(() => {
    if (!state.industryId) return [];
    return catalog.subindustries
      .filter((s) => {
        if (s.industryId !== state.industryId) return false;
        if (!state.countryCode) return true;
        return (
          s.applicableCountries === null ||
          s.applicableCountries.includes(state.countryCode)
        );
      })
      .map((s) => ({
        value: s.id,
        label: s.name,
        description: s.description ?? undefined,
      }));
  }, [state.industryId, state.countryCode, catalog.subindustries]);

  // ── Reset clientRequestId when wizard is restarted (step returns to welcome) ─

  React.useEffect(() => {
    if (state.currentStep === 'welcome') {
      clientRequestIdRef.current = null;
    }
  }, [state.currentStep]);

  // ── Auto-start conversation on mount ──────────────────────────────────────

  React.useEffect(() => {
    if (state.currentStep !== 'welcome') return;
    dispatch({ type: 'START' });
  }, [state.currentStep, dispatch]);

  // «Buscar competidores / proveedores» desde una ficha: elige el modo y arma la referencia.
  // Competidores: la ficha de la cuenta (si está en su alcance) o la del nombre (empresa de
  // HubSpot, aunque la lleve otra persona). Proveedores: la empresa de referencia por nombre.
  const referencePrefillRef = React.useRef(initialReferencePrefill);
  // Propuesta 17-12 — se toma una vez: la conversación se monta de nuevo con cada pedido.
  const [bulkPrefill, setBulkPrefill] = React.useState<AgentChatBulkPrefill | null>(initialBulkPrefill);
  React.useEffect(() => {
    const prefill = referencePrefillRef.current;
    if (!prefill || state.currentStep !== 'search_type') return;
    referencePrefillRef.current = null;
    onReferencePrefillConsumed?.();
    if (prefill.mode === 'suppliers') {
      if (!supplierSearchEnabled || !prefill.name) return;
      dispatch({ type: 'SELECT_SEARCH_MODE', mode: 'suppliers' });
      dispatch({ type: 'SET_REFERENCE_COMPANY', value: prefill.name, ...(prefill.countryCode ? { suggestedCountryCode: prefill.countryCode } : {}) });
      return;
    }
    dispatch({ type: 'SELECT_SEARCH_MODE', mode: 'competitors' });
    const request = prefill.accountId ? { accountId: prefill.accountId } : { query: prefill.name ?? '' };
    void resolveCompetitorReferenceAction(request)
      .then(async (result) => {
        if (result.ok) return dispatch({ type: 'REFERENCE_RESOLVED', reference: result.reference });
        // La cuenta es de otra persona: se busca igual por su nombre (no se toma esa empresa).
        if (prefill.accountId && prefill.name) {
          const byName = await resolveCompetitorReferenceAction({ query: prefill.name });
          if (byName.ok) dispatch({ type: 'REFERENCE_RESOLVED', reference: byName.reference });
        }
      })
      .catch(() => undefined);
  }, [state.currentStep, dispatch, onReferencePrefillConsumed, supplierSearchEnabled]);

  // ── Autoscroll on step change ─────────────────────────────────────────────

  const activeStepRef = React.useRef<HTMLDivElement>(null);
  const stepTitleRef = React.useRef<HTMLHeadingElement>(null);
  const prevStepRef = React.useRef(state.currentStep);
  const scrollContainerRef = React.useRef<HTMLDivElement>(null);

  React.useEffect(() => {
    if (state.currentStep === prevStepRef.current) return;
    prevStepRef.current = state.currentStep;

    const prefersReduced =
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    const behavior = prefersReduced ? 'auto' : 'smooth';

    // For summary/validating/validated/blocked: scroll to very bottom of the scroll container
    if (SUMMARY_STEPS.has(state.currentStep) || state.currentStep === 'validated') {
      requestAnimationFrame(() => {
        // The DrawerShell puts overflow-y-auto on a parent div — find it
        const scrollEl = scrollContainerRef.current?.closest('.overflow-y-auto') as HTMLElement | null
          ?? scrollContainerRef.current?.parentElement as HTMLElement | null;
        if (scrollEl) {
          scrollEl.scrollTo({ top: scrollEl.scrollHeight, behavior });
        }
        activeStepRef.current?.scrollIntoView({ behavior, block: 'end' });
      });
    } else {
      activeStepRef.current?.scrollIntoView({ behavior, block: 'nearest' });
    }

    const focusId = setTimeout(() => {
      stepTitleRef.current?.focus({ preventScroll: true });
    }, 80);

    return () => clearTimeout(focusId);
  }, [state.currentStep]);

  // ── Autoscroll when new messages are revealed progressively ─────────────────
  React.useEffect(() => {
    if (visibleCount === 0) return;
    requestAnimationFrame(() => {
      const scrollEl = scrollContainerRef.current?.closest('.overflow-y-auto') as HTMLElement | null
        ?? scrollContainerRef.current?.parentElement as HTMLElement | null;
      if (scrollEl) {
        scrollEl.scrollTo({ top: scrollEl.scrollHeight, behavior: 'smooth' });
      }
    });
  }, [visibleCount]);

  // ── Scroll to active step once typing finishes (step UI appears) ─────────────
  const prevTypingRef = React.useRef(isTyping);
  React.useEffect(() => {
    if (prevTypingRef.current && !isTyping) {
      requestAnimationFrame(() => {
        activeStepRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
      });
    }
    prevTypingRef.current = isTyping;
  }, [isTyping]);

  // ── Country change with geographic reconciliation ─────────────────────────

  function handleCountryChange(code: string) {
    const incompatibleIds = detectIncompatibleSubindustries(
      state.subindustryIds,
      catalog.subindustries,
      code,
    );
    const compatibleIds = state.subindustryIds.filter(
      (id) => !incompatibleIds.includes(id),
    );
    dispatch({ type: 'SELECT_COUNTRY', countryCode: code });
    if (incompatibleIds.length > 0) {
      dispatch({
        type: 'RECONCILE_COUNTRY_SUBINDUSTRIES',
        compatibleSubindustryIds: compatibleIds,
      });
    }
  }

  // ── Edit step ─────────────────────────────────────────────────────────────

  function handleEditStep(step: EditableWizardStep) {
    dispatch({ type: 'EDIT_STEP', step });
  }

  // ── Summary dispatch wrapper — resets criteria gate when going back ────────
  // GO_BACK from summary and EDIT_STEP to additional_criteria both return the
  // user to that step; reset the intention so the YES/NO gate re-appears.

  function summaryDispatch(action: Parameters<typeof dispatch>[0]) {
    if (
      action.type === 'GO_BACK' ||
      (action.type === 'EDIT_STEP' && action.step === 'additional_criteria')
    ) {
      setCriteriaText('');
    }
    dispatch(action);
  }

  // ── Edit search from validated panel ─────────────────────────────────────
  // Goes directly to additional_criteria (last data step) instead of summary,
  // so auto-validation on summary is not immediately re-triggered in a loop.

  // Dueña 06-10: «Editar búsqueda» ya no vuelve sólo al paso anterior: abre
  // «¿Qué quieres cambiar?» con cada decisión del chat. Se cambia una y se vuelve
  // al resumen (misma corrida, mismo clientRequestId: § 9) — mientras no se haya
  // ejecutado; tras una respuesta del servidor el id ya se rotó (handleExecute).
  function handleEditSearch() {
    setCriteriaText('');
    dispatch({ type: 'OPEN_DECISIONS_EDITOR' });
  }

  // ── Composer submission (additional criteria) ─────────────────────────────

  function handleComposerSubmit() {
    submitCriteria(criteriaText);
  }

  /** El criterio adicional, venga de la caja de escribir o de «Otro» en la pregunta. */
  function submitCriteria(text: string) {
    if (state.currentStep !== 'additional_criteria') return;
    const trimmed = text.trim();
    if (!trimmed) return;

    const maxChars = EXPLORATORY_SEARCH_LIMITS.additionalCriteria.maxChars;
    if (trimmed.length > maxChars) return;

    const normalized = normalizeCriteria(trimmed);
    const hasInjection = normalized ? detectPromptInjection(normalized) : false;
    const warnings: WizardWarning[] = hasInjection
      ? [
          {
            code: 'CRITERIA_OUTSIDE_CATALOG',
            step: 'additional_criteria',
            message: 'El criterio contiene instrucciones que no se procesarán.',
          },
        ]
      : [];
    const result: CriteriaGuardResult = {
      status: hasInjection ? 'warning' : 'allowed',
      normalizedValue: normalized,
      warnings,
      blockingIssues: [],
    };

    dispatch({ type: 'APPLY_CRITERIA_GUARD_RESULT', rawValue: trimmed, result });
    setCriteriaText('');
  }

  // ── Validation ────────────────────────────────────────────────────────────

  async function handleValidate() {
    if (!canValidateWizard(state)) return;
    const payload = buildExploratoryFormInput(state);
    if (!payload) return;

    dispatch({ type: 'BEGIN_VALIDATION' });

    try {
      const result = await validateExploratorySearch(payload);

      if (result.valid) {
        if (!clientRequestIdRef.current) {
          clientRequestIdRef.current = crypto.randomUUID();
          // § 3 — una corrida NUEVA vuelve a Tavily. El punto de reinicio es el
          // momento en que se acuña un clientRequestId, porque la elección de
          // proveedor pertenece a esa corrida y a ninguna otra: recordar Apollo
          // aquí convertiría una prueba puntual en el default silencioso del
          // wizard. «Editar búsqueda» conserva la elección (§ 9); tras ejecutar,
          // handleExecute ya rotó el id a uno nuevo y no nulo, así que este
          // bloque no corre y la elección se mantiene.
          setRequestedProvider(undefined);
          setTwoRoundOutcome(null);
        }
        dispatch({ type: 'VALIDATION_SUCCEEDED' });
        return;
      }

      const blockingIssues: WizardBlockingIssue[] = [];
      for (const [field, errors] of Object.entries(result.fieldErrors)) {
        for (const msg of errors) {
          blockingIssues.push({
            code: 'SERVER_VALIDATION_FAILED',
            step: 'summary',
            message:
              field !== '_root' && field !== 'catalogVersion'
                ? `${field}: ${msg}`
                : msg,
            recoverable: true,
          });
        }
      }

      const warnings: WizardWarning[] = result.warnings.map((msg) => ({
        code: 'CRITERIA_OUTSIDE_CATALOG',
        step: 'summary' as const,
        message: msg,
      }));

      dispatch({ type: 'VALIDATION_FAILED', warnings, blockingIssues });
    } catch (err) {
      dispatch({
        type: 'VALIDATION_FAILED',
        warnings: [],
        blockingIssues: [
          {
            code: 'SERVER_VALIDATION_FAILED',
            step: 'summary',
            message:
              err instanceof Error
                ? err.message
                : 'Error al validar la búsqueda.',
            recoverable: true,
          },
        ],
      });
    }
  }

  // ── Auto-validation when configuration is complete ────────────────────────
  // Fires when the wizard reaches 'summary' with a valid config and message
  // animations have finished. Replaces the removed manual "Validar" button.
  //
  // The ref is updated in a layout effect (runs after render, before effects)
  // so the auto-validation effect always calls the latest handleValidate closure
  // without adding it as a dep (which would cause the effect to re-run every render).

  const handleValidateRef = React.useRef(handleValidate);
  React.useLayoutEffect(() => {
    handleValidateRef.current = handleValidate;
  });

  React.useEffect(() => {
    if (state.currentStep !== 'summary') return;
    if (isTyping) return;
    if (!canValidateWizard(state)) return;
    handleValidateRef.current();
    // Re-runs only when currentStep or isTyping changes. Data-field changes
    // always transition the step away from 'summary' first, so canValidateWizard
    // is guaranteed to be re-evaluated on the next summary entry.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.currentStep, isTyping]);

  // ── Búsqueda masiva de Growth ─────────────────────────────────────────────
  //
  // Con los MISMOS criterios ya validados, pero no corre aquí: el servidor crea la
  // búsqueda masiva y el Centro de procesos conduce sus rondas. Esta pantalla
  // sólo la lanza y se cierra.

  async function handleBulkLaunch(targetCount: number, confirmedCreditCap: number): Promise<BulkLaunchOutcome> {
    if (state.currentStep !== 'validated' || !state.countryCode || !state.industryId) {
      return { ok: false, message: 'Completa la búsqueda antes de lanzarla.' };
    }
    const countryName =
      LATAM_COUNTRIES.find((country) => country.code === state.countryCode)?.name ?? state.countryCode;
    const industryName = catalog.industries.find((industry) => industry.id === state.industryId)?.name ?? '';
    const result = await createBulkSearchViaRoute({
      criteria: {
        countryCode: state.countryCode,
        industryId: state.industryId,
        subindustryIds: state.subindustryIds,
        additionalCriteriaRaw: state.additionalCriteriaRaw,
        catalogVersion: state.catalogVersion,
      },
      targetCount,
      confirmedCreditCap,
      clientRequestId: crypto.randomUUID(),
      label: [countryName, industryName].filter(Boolean).join(' · ') || 'Búsqueda masiva',
    });
    if (result.ok) {
      window.dispatchEvent(new CustomEvent(BULK_SEARCH_STARTED_EVENT, { detail: { id: result.search.id } }));
      // Como cualquier búsqueda: el panel se queda con la espera y, al minimizarlo,
      // sigue en el Centro de procesos.
      setRunningRequestId(result.search.currentRoundRequestId);
      setBulkRun({ id: result.search.id, startedAtMs: Date.parse(result.search.createdAt) || Date.now() });
      dispatch({ type: 'BEGIN_EXECUTION' });
      return { ok: true };
    }
    if (result.code === 'ESTIMATE_CHANGED') return { ok: false, message: result.message, estimate: result.estimate };
    return { ok: false, message: result.message };
  }

  // La búsqueda masiva en curso: la espera lee la etapa de su ronda y, al terminar,
  // cierra con el mismo panel final de una búsqueda normal.
  React.useEffect(() => {
    if (!bulkRun || state.currentStep !== 'submitting') return undefined;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = async () => {
      const listed = await listBulkSearchesViaRoute().catch(() => null);
      if (cancelled) return;
      const view = listed && listed.ok ? listed.searches.find((search) => search.id === bulkRun.id) : undefined;
      if (view) {
        if (view.currentRoundRequestId) setRunningRequestId(view.currentRoundRequestId);
        const finished = bulkWizardSuccessAction(view);
        if (finished) {
          dispatch(finished);
          setBulkRun(null);
          return;
        }
      }
      timer = setTimeout(poll, BULK_WIZARD_POLL_MS);
    };
    void poll();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [bulkRun, state.currentStep]);

  // ── Execution ─────────────────────────────────────────────────────────────

  async function handleExecute() {
    if (state.currentStep !== 'validated') return;
    if (!clientRequestIdRef.current) return;

    setRunningRequestId(clientRequestIdRef.current);
    dispatch({ type: 'BEGIN_EXECUTION' });

    // AGENT1-PARALLEL-RUNS-TRAY-1 — la corrida la lleva el almacén del shell (por
    // ruta, no server action): sobrevive si se cierra el chat, aparece en el
    // Centro de procesos y no deja en cola el resto del navegador.
    const runsStore = getAgentRunsStore();
    const countryName =
      LATAM_COUNTRIES.find((country) => country.code === state.countryCode)?.name ?? state.countryCode ?? '';
    const industryName = catalog.industries.find((industry) => industry.id === state.industryId)?.name ?? '';
    // AGENT1-SUPPLIER-SEARCH-1 — en «Proveedores» la empresa de referencia encabeza el
    // título y la clave de concurrencia (los proveedores de Ecopetrol no son los de
    // Bancolombia aunque compartan país e industria). Igual en «Competidores».
    const supplierReference =
      state.searchMode === 'suppliers' ? (state.referenceCompanyName ?? '').trim() : '';
    // AGENT1-SUPPLIER-FREQUENT-PUBLIC-1 — «Proveedores» sin referencia.
    const supplierFrequent = state.searchMode === 'suppliers' && state.supplierScope === 'frequent_public';
    const searchModePayload = buildSearchModePayload(state);
    const competitorReference = 'referenceCompany' in searchModePayload ? searchModePayload.referenceCompany : null;
    const runTitle = [
      supplierFrequent ? 'Proveedores frecuentes del Estado' : supplierReference ? `Proveedores de ${supplierReference}` : '',
      competitorReference ? `Competidores de ${competitorReference.name}` : '',
      countryName,
      competitorReference ? '' : industryName,
    ]
      .filter(Boolean)
      .join(' · ');
    const execute = (payload: Parameters<typeof executeWizardRunViaRoute>[0]) =>
      runsStore
        ? runsStore.startRun({
            title: runTitle,
            // Mismo país × industria = mismas empresas: nunca corren juntas. Proveedores y
            // competidores de una empresa son otra búsqueda: su clave es la referencia.
            concurrencyKey: supplierFrequent
              ? `suppliers:frequent_public:${state.countryCode ?? ''}:${state.industryId ?? ''}`
              : supplierReference
              ? `suppliers:${supplierReference.toLowerCase()}:${state.countryCode ?? ''}:${state.industryId ?? ''}`
              : competitorReference
              ? `competitors:${competitorReference.domain ?? competitorReference.name}:${state.countryCode ?? ''}`
              : `${state.countryCode ?? ''}:${state.industryId ?? ''}`,
            payload,
          })
        : executeWizardRunViaRoute(payload);

    // «Competidores» con varios países: el primero corre aquí, como siempre; los
    // demás se lanzan como corridas propias (su lote, su id) en el Centro de
    // procesos. Una sola vez por corrida: un reintento no los duplica.
    const extraCountries = competitorReference ? getSearchCountryCodes(state).slice(1) : [];
    if (extraCountries.length > 0 && !extraCountriesLaunchedRef.current.has(clientRequestIdRef.current)) {
      extraCountriesLaunchedRef.current.add(clientRequestIdRef.current);
      for (const extraCountry of extraCountries) {
        const extraName = LATAM_COUNTRIES.find((country) => country.code === extraCountry)?.name ?? extraCountry;
        const extraPayload = {
          countryCode: extraCountry,
          industryId: state.industryId!,
          subindustryIds: state.subindustryIds,
          additionalCriteriaRaw: state.additionalCriteriaRaw,
          catalogVersion: state.catalogVersion,
          clientRequestId: crypto.randomUUID(),
          ...searchModePayload,
        };
        const extraRun = runsStore
          ? runsStore.startRun({
              title: [`Competidores de ${competitorReference!.name}`, extraName].join(' · '),
              concurrencyKey: `competitors:${competitorReference!.domain ?? competitorReference!.name}:${extraCountry}`,
              payload: extraPayload,
            })
          : executeWizardRunViaRoute(extraPayload);
        // Cada país termina por su cuenta; su resultado vive en el Centro de procesos.
        void extraRun.catch(() => undefined);
      }
    }

    try {
      const result = await execute({
        countryCode: state.countryCode!,
        industryId: state.industryId!,
        subindustryIds: state.subindustryIds,
        additionalCriteriaRaw: state.additionalCriteriaRaw,
        catalogVersion: state.catalogVersion,
        clientRequestId: clientRequestIdRef.current,
        // AGENT1-SUPPLIER-SEARCH-1 — sólo en «Proveedores»: una búsqueda por criterios
        // produce exactamente la misma solicitud que antes.
        ...(supplierFrequent
          ? { searchMode: 'suppliers' as const, supplierScope: 'frequent_public' as const }
          : supplierReference
            ? { searchMode: 'suppliers' as const, referenceCompanyName: supplierReference }
            : {}),
        // «Competidores de una empresa»: modo + ficha. Vacío en las demás búsquedas.
        ...searchModePayload,
        // § 6 — lo ÚNICO que el cliente puede enviar sobre el proveedor: una
        // petición. Nunca `resolvedDiscoveryProvider`, `providerResolutionReason`,
        // `isAdmin`, `providerAuthorized`, `authority` ni `overrideAllowed`; el
        // schema es `.strict()` y rechazaría la solicitud entera.
        //
        // Ausente cuando el administrador no tocó el selector, de modo que un
        // wizard sin tocar produce exactamente la misma solicitud que antes del
        // hito.
        ...(requestedProvider !== undefined
          ? { requestedDiscoveryProvider: requestedProvider }
          : {}),
      });

      // AGENT1-SEARCH-AUDIT-1 — el servidor ya respondió: esa corrida terminó (o
      // quedó registrada con su lote). El próximo «Generar prospectos» —tras
      // «Editar búsqueda», un reintento o un cambio de proveedor— es una corrida
      // NUEVA. Con el mismo id el servidor volvía a correr la capa gratuita contra
      // el lote viejo y contestaba «ya había sido iniciada» sin buscar. Sólo se
      // rota con respuesta: si la red falla (catch) la corrida puede seguir viva y
      // reusar el id es lo que evita duplicarla.
      clientRequestIdRef.current = crypto.randomUUID();

      if (result.ok && result.twoRoundOutcome) {
        setTwoRoundOutcome(result.twoRoundOutcome);
      }
      if (result.ok && result.noNewCandidatesBreakdown) {
        setNoNewCandidatesBreakdown(result.noNewCandidatesBreakdown);
      }
      setShortfallReasons(result.ok ? (result.shortfallReasons ?? null) : null);
      setDataQualityNotice(result.ok ? (result.dataQualityNotice ?? null) : null);
      if (result.ok && result.persistenceOutcome) {
        setPersistenceOutcome(result.persistenceOutcome);
      }

      if (result.ok) {
        // 🔴 AGENT1-LOCAL-CUT8 § 3 — el éxito transporta lo que el SERVIDOR
        // derivó, no lo que el cliente pueda deducir.
        //
        // Antes de este corte este despacho sólo llevaba id, ruta y estado, y el
        // panel de éxito se quedaba sin cifras: acababa pintando el OBJETIVO
        // como si fuera el número de candidatos generados. Una corrida que pidió
        // 10, guardó 4 y aceptó 3 anunciaba «Se generaron 10».
        //
        // 🔴 `toAcceptedForTargetSummary` es una SELECCIÓN de campos ya
        // resueltos por `resolveAcceptedForTarget` en el servidor. El cliente no
        // suma, no compara y no decide si el objetivo se alcanzó.
        //
        // `already_started` no ejecutó nada y por tanto no declara aceptación:
        // llega `null`, y el panel se calla en vez de inventar ceros.
        dispatch({
          type: 'EXECUTION_SUCCEEDED',
          batchId: result.batchId,
          redirectPath: result.redirectPath,
          status: result.status,
          candidateCount: result.candidateCount,
          acceptedForTarget: result.acceptedForTarget
            ? toAcceptedForTargetSummary(result.acceptedForTarget)
            : null,
          noveltyExhausted: result.noveltyExhausted,
          // AGENT1-APOLLO-CONTINUATION-WIZARD-WIRING § 4 — la pausa se propaga
          // TAL CUAL. El cliente no la deduce de un conteo en cero: eso volvería
          // a confundir «no había empresas» con «todavía no las hemos mirado».
          continuationPending: result.apolloContinuation !== undefined,
        });
      } else {
        // A1-APOLLO-WIZARD-1: un proveedor omitido trae su propio motivo, con
        // mensaje y reintentabilidad precisos; el resto sigue por el mapa de
        // códigos de siempre.
        //
        // A1-APOLLO-PERSISTENCE-READINESS-4-FIX § 1 y § 2: el preflight de
        // persistencia se resuelve igual, desde su resultado estructurado. Pasar
        // por `mapExecutionError` a secas descartaría `persistenceNotReady.reason`
        // —la diferencia entre «falta la migración» y «no se pudo comprobar»— y
        // sustituiría el `retryable` que decidió el servidor por el de una tabla.
        // AGENT1-SUPPLIER-SEARCH-1 — el camino de «Proveedores» devuelve su propio
        // texto (cuota de Claude agotada, modelo sin configurar…): se muestra tal cual.
        // Su lote fallido ya quedó sellado; el reintento es una corrida nueva (el id
        // ya se rotó arriba, para todos los modos).
        const mapped = (supplierReference || supplierFrequent) && result.code === 'GENERATION_FAILED'
          ? { message: result.message, retryable: result.retryable }
          : result.code === 'PROVIDER_UNAVAILABLE'
            ? mapProviderSkip(result.providerSkipped?.skipReason)
            : result.code === 'PERSISTENCE_NOT_READY'
              ? mapPersistenceNotReady(result.persistenceNotReady, result.retryable)
              : result.code === 'BUDGET_EXCEEDED'
                ? mapBudgetExceeded(result.budgetExceeded)
                : mapExecutionError(result.code);
        // 🔴 AGENT1-LOCAL-CUT6B-PARTIAL-UI-PROPAGATION §§ 1, 3 — el fallo se
        // despacha igual que siempre y ADEMÁS lleva el aporte durable que el
        // servidor declaró. Antes de este corte esta rama descartaba
        // `result.freeContribution` en silencio: la corrida dejaba 4 empresas
        // guardadas y el mago decía «falló» a secas, que es la misma pérdida del
        // todo-o-nada trasladada al último salto.
        //
        // Se propaga TAL CUAL, sin releerlo ni recalcularlo: el servidor es la
        // única autoridad sobre cuántas filas sobrevivieron y en qué lote. En
        // particular el `batchId` viaja desde aquí y nunca se busca «el último
        // lote», que sería una heurística capaz de señalar a otra corrida.
        dispatch({
          type: 'EXECUTION_FAILED',
          errorCode: result.code,
          message: mapped.message,
          retryable: mapped.retryable,
          ...(result.freeContribution ? { freeContribution: result.freeContribution } : {}),
        });
      }
    } catch {
      dispatch({
        type: 'EXECUTION_FAILED',
        errorCode: 'GENERATION_FAILED',
        message: 'No fue posible completar la generación de prospectos.',
        retryable: false,
      });
    }
  }

  // ── Indicador de pasos ────────────────────────────────────────────────────
  // Los pasos dependen entre sí (el país condiciona las subindustrias, todo
  // condiciona la revisión), así que el progreso es un `Stepper` y no una barra:
  // dice dónde estás, qué falta, y deja volver a un paso ya contestado.

  const progressSteps = React.useMemo(
    () => getWizardProgressSteps(state.catalogVersion, state.searchMode),
    [state.catalogVersion, state.searchMode],
  );
  const inReviewPhase = SUMMARY_STEPS.has(state.currentStep);
  const stepperSteps = React.useMemo<StepperStep[]>(
    () => [
      ...progressSteps.map((step) => ({ id: step, label: STEP_LABELS[step] ?? step })),
      {
        id: 'review',
        label: 'Revisión',
        ...(state.currentStep === 'blocked' || state.currentStep === 'error'
          ? { status: 'error' as const }
          : {}),
      },
    ],
    [progressSteps, state.currentStep],
  );
  const stepperCurrent =
    state.currentStep === 'success'
      ? stepperSteps.length
      : inReviewPhase
        ? progressSteps.length
        : progress.currentStepIndex;
  const showProgress = state.currentStep !== 'welcome';
  // Mismo criterio que el «Editar» de cada respuesta: en la revisión se edita
  // desde el resumen, no saltando de paso.
  const stepperEditable = !inReviewPhase && !isTyping;

  function handleStepperClick(index: number) {
    const step = progressSteps[index];
    if (!step || !STEPPER_EDITABLE_STEPS.has(step) || step === state.currentStep) return;
    handleEditStep(step as EditableWizardStep);
  }

  const isSummaryPhase = SUMMARY_STEPS.has(state.currentStep);

  const composerMode = getComposerMode(state.currentStep);
  const composerPlaceholder = getComposerPlaceholder(state.currentStep);
  // Lo que el agente pregunta se contesta en la tarjeta de la pregunta, acoplada
  // en el sitio de la caja de escribir (`ChatQuestionPanel`).
  const questionDocked =
    WIZARD_QUESTION_STEPS.has(state.currentStep) &&
    !state.restartConfirmationRequired &&
    !isTyping &&
    !isSummaryPhase;
  const maxCriteriaChars = EXPLORATORY_SEARCH_LIMITS.additionalCriteria.maxChars;

  // Q3F-5BB.3F — At the final review step the actions live in the panel footer
  // ("Buscar con IA" / "Editar búsqueda" / "Comenzar de nuevo"). A disabled
  // "La configuración ya fue validada" input would only read as a dead field,
  // so we hide the composer once the configuration is validated (or done).
  const hideComposer =
    state.currentStep === 'validated' ||
    state.currentStep === 'success' ||
    state.currentStep === 'submitting';

  // La caja se enfoca sola en cuanto se puede escribir en ella.
  const composerInputRef = React.useRef<HTMLTextAreaElement>(null);
  const composerUnlocked = composerMode === 'text_input';
  React.useEffect(() => {
    if (!composerUnlocked) return;
    const id = setTimeout(() => composerInputRef.current?.focus(), 60);
    return () => clearTimeout(id);
  }, [composerUnlocked]);

  const activeStepView = (
    <WizardActiveStep
      state={state}
      dispatch={dispatch}
      industryOptions={industryOptions}
      subindustryOptions={subindustryOptions}
      onCountryChange={handleCountryChange}
      stepTitleRef={stepTitleRef}
      onSubmitCriteria={submitCriteria}
      bulkPrefill={bulkPrefill}
      onBulkPrefillUsed={() => {
        setBulkPrefill(null);
        onBulkPrefillConsumed?.();
      }}
      onBulkPrefillExit={onClose}
    />
  );

  // AGENT1-CORPORATE-TREE-1 — el árbol de una empresa tiene su propia
  // conversación; «Elegir otro tipo de búsqueda» vuelve a la primera pregunta.
  if (state.currentStep === 'corporate_tree') {
    return (
      <CorporateTreeFlow
        onBack={() => dispatch({ type: 'GO_BACK' })}
        onOpenBatch={onClose}
        onClose={onClose}
        onRunningChange={onRunningChange}
      />
    );
  }

  // A1-NAME-SEARCH-2 — «Empresas por nombre», con su conversación como el árbol.
  if (state.currentStep === 'name_search') {
    return (
      <NameSearchFlow
        onBack={() => dispatch({ type: 'GO_BACK' })}
        onOpenBatch={onClose}
        onClose={onClose}
        onRunningChange={onRunningChange}
      />
    );
  }

  // ── Render ────────────────────────────────────────────────────────────────
  // Es el cuerpo del panel del agente: el hilo desplaza arriba y la caja de
  // escribir se queda abajo, como en el `ChatPanel` de Thema.

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col">
      {/* Scrollable conversation body */}
      <div className="relative min-h-0 flex-1 overflow-y-auto px-4 py-5">
        <div ref={scrollContainerRef} className="flex min-h-full flex-col gap-4">
          {/* Encabezado del contenido: pasos + proveedor de búsqueda. El indicador
              de proveedor se mantiene visible en todos los pasos: al validar es
              justo cuando saber el proveedor importa. */}
          <div className="flex flex-col gap-3">
            {showProgress && (
              <Stepper
                size="sm"
                steps={stepperSteps}
                current={stepperCurrent}
                onStepClick={stepperEditable ? handleStepperClick : undefined}
                aria-label="Pasos de la búsqueda"
                data-testid="wizard-stepper"
              />
            )}
          </div>

          {/* AGENT1-PARALLEL-RUNS-PHASE2-1 — la corrida a medias ya NO vive aquí: la
              conduce el Centro de procesos del shell (`AgentRunsProcessCenter`), que no se
              desmonta al cerrar el chat. Ocupaba la cabecera del asistente y sólo
              avanzaba con el chat abierto. */}

          {/* AGENT1-RUN-LIVE-PROGRESS-1 — mientras corre, la espera ocupa el cuerpo
              del panel (el bloque grande de «la IA está trabajando») y su titular
              dice en vivo qué está haciendo el agente. */}
          {state.currentStep === 'submitting' && (
            <SubmittingPanel clientRequestId={runningRequestId} startedAtMs={bulkRun?.startedAtMs} />
          )}

          {/* Conversation history */}
          {messages.length > 0 && (
            <WizardMessageList
              messages={messages}
              visibleCount={visibleCount}
              isTyping={isTyping}
              currentStep={state.currentStep}
              onEditStep={handleEditStep}
            />
          )}

          {/* Restart confirmation */}
          {state.restartConfirmationRequired && (
            <RestartConfirmation dispatch={dispatch} />
          )}

          {/* Active step input or summary — hidden while messages are still being revealed */}
          {!state.restartConfirmationRequired && !isTyping && (
            <div ref={activeStepRef}>
              {isSummaryPhase ? (
                <WizardConversationSummary
                  state={state}
                  catalog={catalog}
                  dispatch={summaryDispatch}
                  onClose={onClose}
                  executionEnabled={executionEnabled}
                  onExecute={handleExecute}
                  onEditSearch={handleEditSearch}
                  lushaPreviewEnabled={lushaPreviewEnabled}
                  autoProviderCascade={autoProviderCascade}
                  lushaCriteria={lushaCriteria}
                  providerOverrideCapability={providerOverrideCapability}
                  apolloRunModeLimits={apolloRunModeLimits}
                  budgetPreflight={budgetPreflight}
                  // El coste contra el que se compara es el del proveedor que de
                  // verdad correría: la selección de esta corrida si el
                  // administrador la hizo, y si no, el predeterminado que resolvió
                  // el servidor. Nunca se adivina uno en el cliente.
                  defaultDiscoveryProvider={discoveryProvider}
                  requestedProvider={requestedProvider}
                  onRequestedProviderChange={setRequestedProvider}
                  twoRoundOutcome={twoRoundOutcome}
                  noNewCandidatesBreakdown={noNewCandidatesBreakdown}
                  shortfallReasons={shortfallReasons}
                  dataQualityNotice={dataQualityNotice}
                  persistenceOutcome={persistenceOutcome}
                  bulkSearch={bulkSearch}
                  onBulkLaunch={handleBulkLaunch}
                />
              ) : WIZARD_QUESTION_STEPS.has(state.currentStep) ? null : (
                activeStepView
              )}
            </div>
          )}
        </div>
      </div>

      {/* La caja de escribir de Thema, al pie del panel. Mientras el paso se
          contesta eligiendo, queda apagada con la pista de qué hacer; se enciende
          para el criterio adicional. Oculta en la revisión final: ahí las
          acciones viven en el propio panel. */}
      {/* La pregunta del agente, acoplada en el sitio de la caja de escribir. */}
      {questionDocked && <div className="shrink-0 px-4 pb-4 pt-2">{activeStepView}</div>}

      {!hideComposer && !questionDocked && (
        <div className="shrink-0 px-4 pb-4 pt-2">
          <ChatComposer
            compact
            value={composerUnlocked ? criteriaText : ''}
            onChange={setCriteriaText}
            onSend={handleComposerSubmit}
            placeholder={composerPlaceholder}
            disabled={!composerUnlocked}
            maxLength={maxCriteriaChars}
            inputRef={composerInputRef}
          />
        </div>
      )}
    </div>
  );
}
