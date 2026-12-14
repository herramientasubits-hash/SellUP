'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { Pencil, RotateCcw, Sparkles } from "@/icons";
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { ChatAgentMessage, ChatQuestionCard, ChatThinking } from '@/components/chat';
import { LATAM_COUNTRIES } from '@/modules/prospect-batches/types';
import { getFlagEmoji } from '@/components/accounts/account-form-helpers';
import type {
  ProspectWizardState,
  ProspectWizardAction,
  EditableWizardStep,
} from '@/modules/prospect-batches/chat-wizard';
import type { ActiveIndustryCatalog } from '@/modules/industry-catalog/types';
import type { WizardLushaCriteriaDecision } from '@/modules/prospect-batches/wizard-lusha-criteria';
import { isLushaRouteHonored } from '@/modules/prospect-batches/prospect-discovery-provider';
import { isWizardLushaFinalRouteInEffect } from './wizard-lusha-final-route';
// AGENT1-MACRO-V2-SUMMARY-BUDGET-UX-1 — bajo el catálogo v2 (macro industria) la
// selección de subindustria no existe: el resumen no puede seguir preguntando
// por ella con la señal equivocada (`subindustryIds.length === 0`, que también es
// alcanzable en v1 cuando el usuario decide no acotar). El gate es la MISMA
// capacidad que ya decide si el paso del wizard se renderiza.
import { isSubindustrySelectionEnabled } from '@/modules/macro-industry-catalog/discovery-taxonomy-capability';
// AGENT1-MACRO-V2-BUDGET-GATE-PREFLIGHT-1 — bloqueo de presupuesto ANTES del
// primer clic. El núcleo es puro y la instantánea la resolvió el servidor: esta
// pantalla no lee la base, no estima nada y no puede autorizar una corrida.
import { resolveWizardPreExecutionBudgetBlock } from '@/modules/prospect-batches/chat-wizard-execution/wizard-budget-preflight';
import type { WizardBudgetPreflight } from '@/modules/prospect-batches/chat-wizard-execution/wizard-budget-preflight';
import { mapBudgetExceeded, presentFreeContribution } from './wizard-execution-error-map';
import type { WizardFreeContribution } from '@/modules/prospect-batches/chat-wizard-execution/wizard-execution-types';
// AGENT1-PROVIDER-AVAILABILITY-UNIVERSAL-1 — disponibilidad del discovery de Agente
// 1, y el catálogo de países del propio wizard como fuente de verdad.
import {
  resolveWizardDiscoveryAvailability,
  type WizardDiscoveryUnavailableReason,
} from '@/modules/prospect-batches/chat-wizard-execution/wizard-discovery-availability';
import { VALID_COUNTRY_CODES, getSearchCountryCodes } from '@/modules/prospect-batches/chat-wizard';
import {
  buildWizardFinalRecap,
  buildWizardSubindustrySelectionRecap,
  WIZARD_SUBINDUSTRY_RECAP_EMPTY_LABEL,
  WIZARD_SUBINDUSTRY_RECAP_LABEL,
} from '@/modules/prospect-batches/wizard-final-summary';
import { PROSPECTOS_TAB_ROUTE } from '@/config/navigation';
import { WizardLushaFinalSearch } from './wizard-lusha-final-search';
// A1-APOLLO-QA-CONTROL-SURFACE-1 — selector administrativo por corrida (§ 2–5) y
// etapas/cierre de la modalidad de dos rondas (§ 11).
import { WizardRunProviderSelector } from './wizard-run-provider-selector';
import { WizardAutoProviderNotice } from './wizard-auto-provider-notice';
import {
  BulkSearchLaunch,
  type BulkLaunchOutcome,
  type BulkSearchSurface,
} from '@/components/prospect-batches/bulk-search/bulk-search-launch';
// Paneles de la fase de ejecución (overlay, envío y éxito), extraídos a su propio
// archivo para mantener este por debajo del techo de tamaño del repo.
import { SuccessPanel } from './wizard-execution-panels';
import type { NoNewCandidatesBreakdown } from '@/modules/prospect-batches/chat-wizard-execution/wizard-no-new-candidates-copy';
import type { WizardShortfallReason } from '@/modules/prospect-batches/chat-wizard-execution/wizard-shortfall-reasons';
import type { WizardPersistenceOutcome } from '@/modules/prospect-batches/chat-wizard-execution/wizard-result-copy';
import {
  type ApolloRunModeLimits,
  RUN_PROVIDER_AUTOMATIC_LUSHA_LABEL,
} from './wizard-run-provider-copy';
import {
  NO_PROVIDER_OVERRIDE_CAPABILITY,
  isProviderOptionEnabled,
  type WizardProviderOverrideCapability,
  type WizardRunSelectableProvider,
} from '@/modules/prospect-batches/chat-wizard-execution/wizard-run-provider-capability';

// ── Types ─────────────────────────────────────────────────────────────────────

/**
 * A1-APOLLO-QA-CONTROL-SURFACE-1 — superficie de proveedor por corrida.
 *
 * Todo opcional y fail-closed: omitir estas props equivale a «sin capacidad, sin
 * topes, sin etapas», que es el comportamiento previo al hito. Un llamador que se
 * olvide de pasarlas no expone el selector por accidente.
 */
type WizardRunProviderSurfaceProps = {
  providerOverrideCapability?: WizardProviderOverrideCapability;
  apolloRunModeLimits?: ApolloRunModeLimits | null;
  /** `undefined` = el administrador no tocó el selector (§ 3). */
  requestedProvider?: WizardRunSelectableProvider | undefined;
  onRequestedProviderChange?: (provider: WizardRunSelectableProvider) => void;
  /** § 11 — cifras reales devueltas por el backend. `null` = no corrió / no llegó. */
  twoRoundOutcome?: { roundsExecuted: number | null; eligibleCompaniesFound: number | null } | null;
  /** QUERY-QUALITY-2 § 8 — distribución real de descartes de la corrida. */
  noNewCandidatesBreakdown?: NoNewCandidatesBreakdown | null;
  /** AGENT1-CRITERIA-QUICK-WINS-1 § 2 — por qué no se llegó a la meta. */
  shortfallReasons?: WizardShortfallReason[] | null;
  dataQualityNotice?: string | null;
  /** PERSISTENCE-READINESS-4 § 8 — cifras reales de la escritura. `null` = no llegaron. */
  persistenceOutcome?: WizardPersistenceOutcome | null;
  /**
   * AGENT1-MACRO-V2-BUDGET-GATE-PREFLIGHT-1 — saldo del período y coste del peor
   * caso por proveedor, resueltos en el servidor. Ausente/`null` ⇒ sin
   * instantánea: no se bloquea por presupuesto y la reserva atómica decide.
   */
  budgetPreflight?: WizardBudgetPreflight | null;
  /**
   * Proveedor que el servidor resolvió como predeterminado. Sólo se usa para
   * saber a qué coste comparar cuando el administrador no eligió uno para esta
   * corrida; `null` ⇒ proveedor sin nombrar, y entonces no se bloquea.
   */
  defaultDiscoveryProvider?: WizardRunSelectableProvider | null;
  /**
   * AGENT1-AUTO-PROVIDER-CASCADE-1 — el proveedor lo decide el sistema (Apollo y,
   * si no alcanza, Lusha). Resuelto en el servidor; ausente ⇒ `false`, el
   * comportamiento previo.
   */
  autoProviderCascade?: boolean;
  /**
   * GROWTH-BULK-SEARCH-1 — «hasta N» empresas por rondas, sólo desde Prospección
   * masiva. Ausente ⇒ el resumen es exactamente el de siempre.
   */
  bulkSearch?: BulkSearchSurface | null;
  onBulkLaunch?: (targetCount: number, confirmedCreditCap: number) => Promise<BulkLaunchOutcome>;
};

type WizardConversationSummaryProps = WizardRunProviderSurfaceProps & {
  state: ProspectWizardState;
  catalog: ActiveIndustryCatalog;
  dispatch: React.Dispatch<ProspectWizardAction>;
  onClose: () => void;
  executionEnabled: boolean;
  onExecute: () => void;
  onEditSearch: () => void;
  /** Q3F-5BB.3E — hidden Lusha provider gate for the final search step. */
  lushaPreviewEnabled: boolean;
  /** Q3F-5BB.3E — resolved provider decision + read-only Lusha input. */
  lushaCriteria: WizardLushaCriteriaDecision;
};

// ── Main component ────────────────────────────────────────────────────────────

export function WizardConversationSummary({
  state,
  catalog,
  dispatch,
  onClose,
  executionEnabled,
  onExecute,
  onEditSearch,
  lushaPreviewEnabled,
  lushaCriteria,
  providerOverrideCapability = NO_PROVIDER_OVERRIDE_CAPABILITY,
  apolloRunModeLimits = null,
  requestedProvider,
  onRequestedProviderChange,
  twoRoundOutcome = null,
  noNewCandidatesBreakdown = null,
  shortfallReasons = null,
  dataQualityNotice = null,
  persistenceOutcome = null,
  budgetPreflight = null,
  defaultDiscoveryProvider = null,
  autoProviderCascade = false,
  bulkSearch = null,
  onBulkLaunch,
}: WizardConversationSummaryProps) {
  // «Editar búsqueda» (dueña 06-10): elegir QUÉ decisión cambiar.
  if (state.decisionsEditorOpen === true) {
    return <DecisionsEditor state={state} catalog={catalog} dispatch={dispatch} />;
  }

  if (state.currentStep === 'validating') {
    return <ValidatingPanel />;
  }

  // AGENT1-SUPPLIER-SEARCH-1 — «Proveedores» no usa Apollo, Lusha ni Tavily: sólo
  // Claude, regido por la cuota de Proveedores. Panel propio, sin selector de
  // proveedor ni preflight del presupuesto del piloto (que no aplican).
  if (state.currentStep === 'validated' && state.searchMode === 'suppliers') {
    return (
      <SupplierValidatedPanel
        state={state}
        executionEnabled={executionEnabled}
        onExecute={onExecute}
        executionError={state.executionError}
        onEditSearch={onEditSearch}
        dispatch={dispatch}
      />
    );
  }

  if (state.currentStep === 'validated') {
    return (
      <ValidatedPanel
        state={state}
        catalog={catalog}
        dispatch={dispatch}
        executionEnabled={executionEnabled}
        onExecute={onExecute}
        executionError={state.executionError}
        freeContribution={state.executionFreeContribution}
        onEditSearch={onEditSearch}
        onClose={onClose}
        lushaPreviewEnabled={lushaPreviewEnabled}
        lushaCriteria={lushaCriteria}
        providerOverrideCapability={providerOverrideCapability}
        apolloRunModeLimits={apolloRunModeLimits}
        requestedProvider={requestedProvider}
        onRequestedProviderChange={onRequestedProviderChange}
        budgetPreflight={budgetPreflight}
        defaultDiscoveryProvider={defaultDiscoveryProvider}
        autoProviderCascade={autoProviderCascade}
        bulkSearch={bulkSearch}
        onBulkLaunch={onBulkLaunch}
      />
    );
  }

  // AGENT1-RUN-LIVE-PROGRESS-1 — mientras corre, la espera vive al pie del panel
  // (`SubmittingPanel`, en el lugar de la caja de escribir), no en el hilo.
  if (state.currentStep === 'submitting') return null;

  if (state.currentStep === 'success') {
    return (
      /* 🔴 AGENT1-LOCAL-CUT8 § 3 — CADA número desde su propia autoridad.

         Hasta este corte el panel recibía
         `candidateCount={state.executionTargetPersistibleCandidates}`: el
         OBJETIVO entregado como si fuera el conteo de candidatos. Una corrida
         que pidió 10 y guardó 4 anunciaba «Se generaron 10 candidatos». Y como
         ese campo del estado no lo despachaba nadie, en la práctica llegaba
         `undefined` y el panel se quedaba mudo.

         Ahora `candidateCount` son las FILAS durables y nada más. El objetivo
         PEDIDO y el veredicto viajan dentro del resumen canónico de aceptación
         —donde CUT-7 los dejó— y el panel los pinta desde ahí. Ninguno de los
         dos se pasa suelto, para que no pueda volver a ocupar el sitio del otro. */
      <SuccessPanel
        status={state.executionStatus}
        /* § 4 — una corrida EN PAUSA no se cierra sola y no se anuncia como un
           vacío: el panel de continuación de arriba es quien cuenta cómo va. */
        continuationPending={state.executionContinuationPending}
        noveltyExhausted={state.executionNoveltyExhausted}
        candidateCount={state.executionCandidateCount}
        acceptedForTarget={state.executionAcceptedForTarget}
        onClose={onClose}
        onEditSearch={onEditSearch}
        twoRoundOutcome={twoRoundOutcome}
        noNewCandidatesBreakdown={noNewCandidatesBreakdown}
        shortfallReasons={shortfallReasons}
        dataQualityNotice={dataQualityNotice}
        persistenceOutcome={persistenceOutcome}
        targetEligibleCompanies={apolloRunModeLimits?.targetEligibleCompanies ?? null}
      />
    );
  }

  if (state.currentStep === 'blocked') {
    return (
      <BlockedPanel
        state={state}
        dispatch={dispatch}
      />
    );
  }

  // Default: summary step — auto-validation fires via useEffect in prospect-chat-wizard
  return (
    <SummaryPanel
      state={state}
      catalog={catalog}
      dispatch={dispatch}
      bulkSearchAvailable={Boolean(bulkSearch && onBulkLaunch)}
    />
  );
}

// ── Validating panel ──────────────────────────────────────────────────────────

function ValidatingPanel() {
  return <ChatThinking label="Verificando disponibilidad de generación…" />;
}

// ── Validated panel ───────────────────────────────────────────────────────────

type ValidatedPanelProps = {
  state: ProspectWizardState;
  catalog: ActiveIndustryCatalog;
  dispatch: React.Dispatch<ProspectWizardAction>;
  executionEnabled: boolean;
  onExecute: () => void;
  executionError: { code: string; message: string; retryable: boolean } | null;
  /**
   * CUT-6B § 3 — lo que la capa gratuita dejó guardado en la ejecución fallida.
   * `null` = no hay nada que declarar, y el bloque de error se pinta byte por
   * byte como antes de este corte.
   */
  freeContribution: WizardFreeContribution | null;
  onEditSearch: () => void;
  onClose: () => void;
  lushaPreviewEnabled: boolean;
  lushaCriteria: WizardLushaCriteriaDecision;
  providerOverrideCapability: WizardProviderOverrideCapability;
  apolloRunModeLimits: ApolloRunModeLimits | null;
  requestedProvider: WizardRunSelectableProvider | undefined;
  /**
   * Ausente ⇒ el selector no se renderiza. Un control cuyo cambio nadie escucha
   * es peor que no ofrecerlo: parece elegible y no elige nada.
   */
  onRequestedProviderChange?: (provider: WizardRunSelectableProvider) => void;
  budgetPreflight: WizardBudgetPreflight | null;
  defaultDiscoveryProvider: WizardRunSelectableProvider | null;
  autoProviderCascade: boolean;
  bulkSearch: BulkSearchSurface | null;
  onBulkLaunch?: (targetCount: number, confirmedCreditCap: number) => Promise<BulkLaunchOutcome>;
};

function ValidatedPanel({ state, catalog, dispatch, executionEnabled, onExecute, executionError, freeContribution, onEditSearch, onClose, lushaPreviewEnabled, lushaCriteria, providerOverrideCapability, apolloRunModeLimits, requestedProvider, onRequestedProviderChange, budgetPreflight, defaultDiscoveryProvider, autoProviderCascade, bulkSearch, onBulkLaunch }: ValidatedPanelProps) {
  const router = useRouter();
  // Q3F-5BB.3E — Final search step. When the collected criteria resolve to the
  // hidden Lusha provider, the final "Buscar con IA" search runs Lusha read-only
  // (explicit click only, no persistence). Otherwise the existing IA generation
  // (or the "not enabled yet" message) is preserved unchanged.
  // AGENT1-PROVIDER-AVAILABILITY-UNIVERSAL-1 — la ruta de Lusha se pregunta por su
  // predicado, no comparando literales: con el flag apagado `isLushaRouteHonored`
  // es false y Lusha no corre, que es la propiedad de seguridad de 10C3.
  //
  // A1-LUSHA-APOLLO-RUN-OVERRIDE — se separa "¿esta búsqueda es Lusha-elegible?"
  // de "¿corre Lusha en ESTA corrida?". `lushaRouteInEffect` es EXACTAMENTE la
  // regla de siempre. `overridingLushaWithApollo` es la única condición nueva, y
  // sólo puede ser true si el servidor ya autorizó a este usuario a pedir Apollo
  // (`isProviderOptionEnabled` lee la MISMA capacidad sanitizada que gobierna el
  // selector Tavily/Apollo) — nunca por el valor crudo de `requestedProvider`.
  // AGENT1-AUTO-PROVIDER-CASCADE-1 — en modo automático Lusha deja de ser una
  // ruta aparte: corre como respaldo DESPUÉS de Apollo, dentro de la misma
  // ejecución. Sin ruta Lusha, esta pantalla ofrece «Generar prospectos».
  // AGENT1-SEARCH-AUDIT-1 — la regla vive en un predicado puro que además
  // excluye «Competidores de una empresa» (nunca usa Lusha).
  const isCompetitorSearch = state.searchMode === 'competitors';
  const lushaRouteInEffect = isWizardLushaFinalRouteInEffect({
    searchMode: state.searchMode,
    autoProviderCascade,
    lushaPreviewEnabled,
    lushaRouteHonored: isLushaRouteHonored(lushaCriteria.provider),
    hasLushaInput: lushaCriteria.input !== null,
  });

  const overridingLushaWithApollo =
    requestedProvider === 'apollo_organizations' &&
    isProviderOptionEnabled(providerOverrideCapability, 'apollo_organizations');

  const useLushaFinalSearch = lushaRouteInEffect && !overridingLushaWithApollo;

  // AGENT1-PROVIDER-AVAILABILITY-UNIVERSAL-1 — disponibilidad del discovery de
  // Agente 1 (Tavily / Apollo), decidida por la FORMA de la búsqueda y por nada
  // más. No consulta la ruta de Lusha, ni la industria, ni las subindustrias, ni el
  // criterio adicional, ni el proveedor predeterminado.
  //
  // Antes esta pantalla derivaba la disponibilidad de la ruta del proveedor OCULTO
  // Lusha: con criterios Lusha-elegibles y el flag apagado retiraba el selector y
  // «Generar prospectos», así que Colombia + Salud + tres subindustrias no tenía
  // ninguna forma de ejecutarse aunque Apollo estuviera desplegado y con
  // presupuesto. Un proveedor oculto que el usuario nunca eligió no puede decidir
  // si la búsqueda que sí eligió es ofrecible.
  const discoveryAvailability = resolveWizardDiscoveryAvailability({
    searchMode: state.searchMode,
    countryCode: state.countryCode,
    industryId: state.industryId,
    supportedCountryCodes: VALID_COUNTRY_CODES,
  });

  // Q3F-5BB.3F — human labels (país/sector/subindustria/tamaño/criterio) resolved
  // from the wizard's own catalog for the final "Revisa tu búsqueda" recap.
  // Display only — never alters the Lusha request.
  const finalRecap = React.useMemo(
    () => buildWizardFinalRecap(state, catalog),
    [state, catalog],
  );

  // A1-APOLLO-PERSISTENCE-READINESS-4-FIX § 1 — el preflight de persistencia
  // bloqueó la corrida. El texto dice que hay que esperar a que se corrija el
  // almacenamiento; dejar «Generar prospectos» a un clic contradiría el mensaje y
  // sólo produciría el mismo bloqueo otra vez. Se retira también el selector de
  // proveedor, que comparte gate con el botón por diseño: si esta pantalla no
  // puede ejecutar, tampoco ofrece elegir con qué.
  // 🔴 CUT-6B § 4 — la decisión de mostrar y el texto salen de UNA función pura y
  // compartida (`presentFreeContribution`), no de una comparación escrita aquí.
  // Devuelve `null` con aporte ausente o en cero, así que este componente no
  // puede anunciar empresas que no existen.
  const freeContributionNotice = presentFreeContribution(freeContribution);
  const isPersistenceBlocked = executionError?.code === 'PERSISTENCE_NOT_READY';

  // AGENT1-MACRO-V2-SUMMARY-BUDGET-UX-1 § 4 — un intento anterior ya volvió con
  // `BUDGET_EXCEEDED`: reintentar sin cambiar nada fallaría exactamente igual, y
  // la reserva atómica del servidor sigue siendo quien decide de verdad (fail-
  // closed) — esto sólo evita ofrecer un botón que la UI ya sabe que va a
  // rechazarse. Comparte gate con el selector de proveedor por el mismo motivo
  // que `isPersistenceBlocked`: si esta pantalla no puede ejecutar, tampoco
  // ofrece elegir con qué.
  const isBudgetReactivelyBlocked = executionError?.code === 'BUDGET_EXCEEDED';

  // AGENT1-MACRO-V2-BUDGET-GATE-PREFLIGHT-1 — el bloqueo REACTIVO de arriba llega
  // tarde: exige que la usuaria gaste un clic para descubrir que la corrida no
  // cabía. Con la instantánea del período ya resuelta en el servidor, el mismo
  // bloqueo se conoce ANTES del primer intento.
  //
  // Tres propiedades que este bloque no puede romper:
  //   · No autoriza nada. Sólo puede retirar una oferta, nunca añadirla: la
  //     reserva atómica (`try_reserve_wizard_credits`) sigue siendo la única
  //     autoridad, y la carrera «la UI dice que cabe / otra corrida se lo gasta»
  //     la sigue resolviendo ella con el bloqueo reactivo.
  //   · Sin instantánea no bloquea. Una lectura fallida deja la pantalla como
  //     estaba; convertir «no pude leer» en «no puedes ejecutar» bloquearía a
  //     todo el mundo por un error de diagnóstico.
  //   · No nombra un proveedor que nadie eligió: sin selección explícita compara
  //     contra el predeterminado que resolvió el servidor, y si tampoco lo hay,
  //     no bloquea.
  //
  // AGENT1-LUSHA-PRECLICK-UX-CONSISTENCY-FIX-1 § P0 — este preflight es el de
  // Apollo/Tavily, y SÓLO de ellos.
  //
  // La ruta de Lusha tiene su propio aviso previo dentro de
  // `WizardLushaFinalSearch` (el resolutor plan-aware de esa ruta), que es el
  // único consciente de cuántas ramas ejecuta la macro industria. Mientras este
  // bloque se evaluaba también en esa ruta, la misma pantalla publicaba DOS
  // autoridades económicas incompatibles: la QA visual del 2026-08-19 (CO ·
  // health_pharma · 6 disponibles) vio a la vez «Requeridos: 20 créditos» —el
  // techo de Tavily, un proveedor que esa corrida no va a usar— y el panel
  // correcto de Lusha con 6/6 y su CTA habilitado. Un aviso que nombra el coste
  // de otro proveedor no es un aviso: es ruido que contradice al que sí manda.
  //
  // `!useLushaFinalSearch` no debilita ningún gate: la ruta Lusha conserva su
  // propio bloqueo previo, y la autoridad económica real sigue siendo la reserva
  // atómica del servidor (`try_reserve_wizard_credits`), que no depende de nada
  // de esta pantalla. Apollo/Tavily conservan su preflight intacto.
  // «Competidores de una empresa» busca con Claude y usa Apollo sólo como último
  // recurso, con su propia puerta (la cuota del proveedor); no pasa por la ruta
  // Apollo/Tavily del asistente, así que ni su preflight ni su selector aplican.
  const budgetProvider = isCompetitorSearch ? null : (requestedProvider ?? defaultDiscoveryProvider);
  const preExecutionBudgetBlock =
    !useLushaFinalSearch && budgetProvider
      ? resolveWizardPreExecutionBudgetBlock(budgetPreflight, budgetProvider)
      : null;

  const isBudgetBlocked = isBudgetReactivelyBlocked || preExecutionBudgetBlock !== null;

  // GROWTH-BULK-SEARCH-1 — «Muchas empresas por criterios» es su propia forma: con
  // ella elegida, el resumen ofrece la cantidad y el tope (con las MISMAS condiciones
  // que «Generar prospectos») en lugar de la búsqueda normal.
  const isBulkIntent = state.bulkIntent === true;
  const showBulkSearch =
    isBulkIntent &&
    bulkSearch !== null &&
    onBulkLaunch !== undefined &&
    !isCompetitorSearch &&
    !useLushaFinalSearch &&
    discoveryAvailability.available &&
    executionEnabled &&
    !isPersistenceBlocked &&
    !isBudgetBlocked;

  // El aviso previo usa el MISMO redactor que el reactivo, así que «no alcanza»
  // vs. «se agotó» y las dos cifras son idénticas antes y después de intentar.
  // Cuando ya hay un error de ejecución en pantalla no se duplica: ese banner ya
  // dice lo mismo con los números que devolvió el servidor.
  const preExecutionBudgetMessage =
    preExecutionBudgetBlock !== null && executionError === null
      ? mapBudgetExceeded(preExecutionBudgetBlock).message
      : null;

  // A1-LUSHA-APOLLO-RUN-OVERRIDE § HALLAZGO-B — ¿el administrador YA fijó el
  // proveedor de ESTA corrida?
  //
  // Dentro de la rama Lusha esta pregunta separa las dos mitades de la regla, y
  // no por convención: es una propiedad del propio código de arriba. Sin
  // selección, `useLushaFinalSearch` es `true`, y entonces (a) el preflight de
  // Apollo/Tavily ni se evalúa (`preExecutionBudgetBlock` queda en `null`) y (b)
  // «Generar prospectos» no existe, así que no hay forma de producir un
  // `executionError`. Es decir: en la rama Lusha, TODO bloqueo visible llegó
  // DESPUÉS de que la usuaria eligiera proveedor — nunca antes.
  //
  // No autoriza nada. La opción Apollo sigue saliendo de la MISMA capacidad
  // sanitizada por el servidor (`isProviderOptionEnabled`), y un
  // `requestedProvider` que un no-admin nunca pudo fijar no abre nada.
  const runProviderAlreadyChosen = requestedProvider !== undefined;

  // A1-LUSHA-APOLLO-RUN-OVERRIDE — escotilla de escape: el selector se ofrece
  // TAMBIÉN dentro de la rama Lusha, pero sólo si el servidor ya declaró que este
  // usuario puede pedir Apollo. Para cualquier otro usuario esta condición es
  // `false` y el árbol de render es IDÉNTICO al de antes de este hito: el
  // selector sigue sin existir, no sólo oculto por CSS.
  //
  // ANTES de elegir proveedor comparte `!isPersistenceBlocked && !isBudgetBlocked`
  // con la rama Agente 1, por el MISMO motivo que ya rige el botón «Generar
  // prospectos»: si esta pantalla no puede ejecutar, tampoco ofrece elegir con qué.
  //
  // DESPUÉS de elegirlo, no. 🔴 HALLAZGO-B: retirar el selector por un bloqueo que
  // sólo apareció PORQUE la usuaria eligió Apollo dejaba la corrida sin salida —
  // `requestedProvider` seguía en `apollo_organizations`, luego
  // `useLushaFinalSearch` seguía en `false`, luego no se ofrecía ni Apollo ni
  // Lusha y la única puerta era «Comenzar de nuevo», perdiendo los criterios. El
  // selector es justamente el control que deshace esa elección, así que es lo
  // último que puede desaparecer al fallar.
  //
  // Mantenerlo visible NO ejecuta nada y NO reescribe `requestedProvider`: sólo
  // la usuaria puede volver a «Automático (usa Lusha)». Y las ofertas de
  // ejecución siguen gateadas por el bloqueo, cada una por su lado («Generar
  // prospectos» por `!isPersistenceBlocked && !isBudgetBlocked`, la ruta Lusha por
  // `lushaExecutionOffered`).
  const canOverrideLushaWithApollo =
    lushaRouteInEffect &&
    isProviderOptionEnabled(providerOverrideCapability, 'apollo_organizations') &&
    (runProviderAlreadyChosen || (!isPersistenceBlocked && !isBudgetBlocked));

  // La rama Agente 1 (Tavily/Apollo) conserva EXACTAMENTE su gate previo; se le
  // añade una segunda vía de entrada para la escotilla de escape de Lusha.
  // AGENT1-AUTO-PROVIDER-CASCADE-1 — el servidor ya no declara la capacidad en
  // modo automático; el término explícito lo hace legible aquí también.
  const showRunProviderSelector =
    !autoProviderCascade &&
    !isCompetitorSearch &&
    ((!lushaRouteInEffect &&
      discoveryAvailability.available &&
      executionEnabled &&
      !isPersistenceBlocked &&
      !isBudgetBlocked) ||
      canOverrideLushaWithApollo);

  // 🔴 HALLAZGO-B § contención — la ruta Lusha se OFRECE sólo si el bloqueo de
  // persistencia no está en pantalla.
  //
  // `PERSISTENCE_NOT_READY` no es de un proveedor: dice que `prospect_candidates`
  // no puede guardar, y el escritor de Lusha inserta en ESA misma tabla. Como
  // ahora el selector sobrevive al bloqueo, volver a «Automático (usa Lusha)»
  // remontaría el panel de Lusha con su CTA — una ruta de gasto que el bloqueo
  // acababa de cerrar para Apollo. El término extra la cierra también para Lusha.
  //
  // Es un no-op para todo flujo anterior a la escotilla: sin override,
  // `executionError` no puede existir dentro de la rama Lusha (no hay botón que
  // lo produzca), así que `isPersistenceBlocked` es `false` y esta condición vale
  // exactamente `useLushaFinalSearch`.
  //
  // El presupuesto NO entra aquí a propósito: es POR PROVEEDOR. Que Apollo se
  // quedara sin créditos no dice nada de los de Lusha, y la ruta Lusha conserva
  // su propio aviso previo plan-aware dentro de `WizardLushaFinalSearch`.
  const lushaExecutionOffered = useLushaFinalSearch && !isPersistenceBlocked;

  // § 6 — «la configuración es válida» describe los CRITERIOS (país, industria,
  // proveedor…), no si la corrida puede ejecutarse ahora mismo. Con un bloqueo
  // conocido (presupuesto o persistencia) el cuerpo del banner verde deja de
  // prometer una ejecución que no va a ocurrir; el motivo concreto vive en el
  // banner rojo de abajo, nunca duplicado aquí.
  const validBody = lushaExecutionOffered
    ? 'Revisa los criterios y ejecuta la búsqueda. Nada se guarda todavía.'
    : isPersistenceBlocked || isBudgetBlocked
      ? 'Los criterios de la búsqueda son correctos, pero todavía no puede ejecutarse. Revisa el aviso debajo.'
      : executionEnabled
        ? 'La búsqueda puede tardar unos segundos. No cierres esta ventana mientras se generan los candidatos.'
        : 'La generación real todavía no está habilitada.';

  return (
    <div className="space-y-4 animate-su-fade-in" role="status">
      {/* Banner A — validation (positive). El contenedor ya es el `status` de
          esta pantalla, así que los avisos de dentro no repiten rol. */}
      <Alert variant="success" role={undefined}>
        <AlertTitle className="text-sm">La configuración es válida.</AlertTitle>
        <AlertDescription className="text-xs">{validBody}</AlertDescription>
      </Alert>

      {executionError && (
        <Alert variant="destructive" role={undefined}>
          {/* 🔴 CUT-6B § 4 — el bloque de error tiene DOS lecturas posibles y sólo
              una cambia. Sin aporte durable se pinta el MISMO árbol de antes de
              este corte —el `<p>` como hijo directo del flex, sin envoltorio— y no
              una versión equivalente: una rama aparte cuesta tres líneas y hace
              literal la afirmación de que ese caso no cambió. Con aporte se
              encabeza con el título y se añade la frase que declara lo guardado.

              El título NO se pone en el caso sin aporte a propósito: cada código
              ya trae su propia explicación (presupuesto, persistencia, proveedor
              omitido), y anteponerles un encabezado genérico las reencuadraría a
              todas por un cambio que sólo pretende dejar de callar un hecho. */}
          {freeContributionNotice === null ? (
            <p className="min-w-0 break-words text-xs leading-relaxed text-destructive">{executionError.message}</p>
          ) : (
            <div className="flex min-w-0 flex-col gap-1">
              <p className="text-sm font-semibold text-destructive">
                {freeContributionNotice.title}
              </p>
              <p className="break-words text-xs leading-relaxed text-destructive">{executionError.message}</p>
              <p className="text-xs leading-relaxed text-foreground" data-testid="wizard-free-contribution-notice">
                {freeContributionNotice.message}
              </p>
            </div>
          )}
        </Alert>
      )}

      {/* AGENT1-MACRO-V2-BUDGET-GATE-PREFLIGHT-1 — mismo tratamiento visual que el
          error de ejecución: el bloqueo es igual de real, sólo que se conoce
          antes. `role="alert"` porque aparece sin que la usuaria haya actuado. */}
      {preExecutionBudgetMessage !== null && (
        <Alert variant="destructive" data-testid="wizard-budget-preflight-notice">
          <p className="min-w-0 break-words text-xs leading-relaxed text-destructive">{preExecutionBudgetMessage}</p>
        </Alert>
      )}

      {/* La forma de la búsqueda no admite proveedor externo. Dice la causa real y
          no ofrece ningún control que pueda gastar. */}
      {!discoveryAvailability.available && (
        <DiscoveryUnavailableNotice reason={discoveryAvailability.reason} />
      )}

      {/* MULTI-SUBINDUSTRY-REQUEST-OBSERVABILITY-1 § A.4 — la selección completa,
          en la ÚLTIMA pantalla antes de gastar créditos.
          Hasta ahora la recapitulación de subindustrias sólo existía dentro del
          panel de Lusha: la ruta que de verdad gasta (Apollo / «Generar
          prospectos») no mostraba ninguna, así que perder una subindustria entre
          dos clics era indetectable hasta leer el lote ya creado. */}
      {!useLushaFinalSearch && isSubindustrySelectionEnabled(state.catalogVersion) && (
        <SubindustrySelectionRecap state={state} catalog={catalog} />
      )}

      {/* Hidden Lusha provider — final "Revisa tu búsqueda" surface. The recap
          (país/sector/subindustria/tamaño/criterio/proveedor/costo), the credit
          banner and the primary "Buscar con IA" CTA all live inside. On click it
          persists the results as pending-review prospects and shows a brief
          confirmation (NOT a results list) with "Ver prospectos". */}
      {lushaExecutionOffered && lushaCriteria.input && (
        <WizardLushaFinalSearch
          input={lushaCriteria.input}
          recap={finalRecap}
          // AGENT1-LUSHA-BUDGET-GATE-1 § 6 — la MISMA instantánea que ya usa el
          // bloqueo previo de Apollo/Tavily unos bloques más arriba. Un segundo
          // canal para Lusha podría desviarse y avisar sobre otro período.
          budgetPreflight={budgetPreflight}
          onViewProspects={() => {
            router.push(PROSPECTOS_TAB_ROUTE);
            router.refresh();
            onClose();
          }}
          onGenerateAnother={() => dispatch({ type: 'CONFIRM_RESTART' })}
        />
      )}

      {/* AGENT1-AUTO-PROVIDER-CASCADE-1 — cómo va a buscar, antes del clic. Mismo
          gate que «Generar prospectos»: si no se puede ejecutar, no se anuncia. */}
      {isCompetitorSearch &&
        discoveryAvailability.available &&
        executionEnabled &&
        !isPersistenceBlocked && (
          <Alert variant="info" role={undefined} data-testid="wizard-competitor-search-notice">
            <AlertDescription className="text-xs leading-relaxed">
              La IA buscará en la web empresas que compiten con la referencia y SellUp revisará cada una
              (sitio, duplicados y tamaño) antes de entregarla. Si las primeras ya están en HubSpot, hace una
              segunda ronda con empresas menos conocidas. La IA cuesta entre US$0,25 y US$0,50 por país. Si
              aun así faltan empresas, busca en la base de datos comercial empresas parecidas a la referencia: hasta 3
              créditos por país.
              {getSearchCountryCodes(state).length > 1
                ? ` Se lanzará una búsqueda por país (${getSearchCountryCodes(state).length}); las verás en el Centro de procesos.`
                : ''}
            </AlertDescription>
          </Alert>
        )}

      {autoProviderCascade &&
        !isCompetitorSearch &&
        discoveryAvailability.available &&
        executionEnabled &&
        !isPersistenceBlocked &&
        !isBudgetBlocked && (
          // El cálculo del respaldo Lusha vive DENTRO del aviso, con el mismo
          // resolutor que usa el panel de Lusha: este padre no lo reimplementa.
          <WizardAutoProviderNotice
            budgetPreflight={budgetPreflight}
            lushaMacroIndustryKey={lushaCriteria.input?.macroIndustryKey ?? null}
          />
        )}

      {/* Real IA generation — only when explicitly enabled, the search shape admits
          an external discovery provider, and Lusha is not backing this search. */}
      {/* A1-APOLLO-QA-CONTROL-SURFACE-1 § 2 — «Proveedor de esta corrida».
          Comparte exactamente el mismo gate que el botón de generación: si esta
          pantalla no puede ejecutar, tampoco ofrece elegir con qué. El propio
          selector se autocensura cuando la capacidad no lo permite, así que para
          un no-admin no se renderiza nada. */}
      {showRunProviderSelector && onRequestedProviderChange !== undefined && (
        <WizardRunProviderSelector
          capability={providerOverrideCapability}
          // § 3 — sin selección explícita el control muestra el proveedor
          // automático, y la solicitud sigue viajando SIN campo de proveedor.
          value={requestedProvider ?? 'tavily'}
          onChange={onRequestedProviderChange}
          apolloLimits={apolloRunModeLimits}
          // A1-LUSHA-APOLLO-RUN-OVERRIDE — dentro de la rama Lusha, "sin
          // override" no ejecuta Tavily: mantiene la ruta Lusha oculta que ya
          // iba a correr. Etiquetarla "Tavily" mentiría sobre qué va a pasar.
          automaticOptionLabel={
            lushaRouteInEffect ? RUN_PROVIDER_AUTOMATIC_LUSHA_LABEL : undefined
          }
        />
      )}

      {showBulkSearch && bulkSearch && onBulkLaunch && (
        <BulkSearchLaunch surface={bulkSearch} onLaunch={onBulkLaunch} />
      )}

      {/* La conjunción `!useLushaFinalSearch && discoveryAvailability.available &&
          executionEnabled && !isPersistenceBlocked` es la que fija el gate de
          generación, y está pinada literalmente por
          prospect-wizard-route-static.test.ts. `!useLushaFinalSearch` conserva el
          guardrail de Lusha: una corrida que va a Lusha no ofrece «Generar
          prospectos». */}
      {/* En «Muchas empresas por criterios» la búsqueda se lanza con su cantidad. */}
      {!isBulkIntent &&
        !useLushaFinalSearch &&
        discoveryAvailability.available &&
        executionEnabled &&
        !isPersistenceBlocked &&
        !isBudgetBlocked && (
          <Button
            type="button"
            size="sm"
            className="w-full"
            onClick={onExecute}
          >
            <Sparkles className="h-3.5 w-3.5" aria-hidden />
            Generar prospectos
          </Button>
        )}

      {/* Action hierarchy: primary = "Buscar con IA" (inside the panel above);
          secondary = "Editar búsqueda"; tertiary = "Comenzar de nuevo" (link).
          Close lives on the drawer's top X, not competing here. */}
      <div className="space-y-2 pt-1">
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="w-full"
          onClick={onEditSearch}
        >
          <Pencil className="h-3.5 w-3.5" aria-hidden />
          Editar búsqueda
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="xs"
          className="mx-auto flex text-muted-foreground"
          onClick={() => dispatch({ type: 'REQUEST_RESTART' })}
        >
          <RotateCcw aria-hidden />
          Comenzar de nuevo
        </Button>
      </div>
    </div>
  );
}

// ── «Proveedores de una empresa»: listo para buscar ──────────────────────────

type SupplierValidatedPanelProps = {
  state: ProspectWizardState;
  executionEnabled: boolean;
  onExecute: () => void;
  executionError: ProspectWizardState['executionError'];
  onEditSearch: () => void;
  dispatch: React.Dispatch<ProspectWizardAction>;
};

function SupplierValidatedPanel({
  state,
  executionEnabled,
  onExecute,
  executionError,
  onEditSearch,
  dispatch,
}: SupplierValidatedPanelProps) {
  const reference = state.referenceCompanyName ?? '';
  const frequent = state.supplierScope === 'frequent_public';
  return (
    <div className="space-y-4 animate-su-fade-in" role="status" data-testid="wizard-supplier-validated-panel">
      <Alert variant="success" role={undefined}>
        <AlertTitle className="text-sm">La configuración es válida.</AlertTitle>
        <AlertDescription className="text-xs">
          {executionEnabled
            ? frequent
              ? 'Buscaremos en las compras públicas empresas que le venden a 3 o más entidades del Estado, con el contrato como prueba. Leer las compras es gratis; si alguna no trae web, la IA la busca (unos centavos por empresa). Nada se aprueba solo.'
              : `La IA buscará en la web empresas con evidencia pública de que le venden a ${reference}. Puede tardar un par de minutos; nada se aprueba solo.`
            : 'La generación real todavía no está habilitada.'}
        </AlertDescription>
      </Alert>

      {executionError && (
        <Alert variant="destructive" role={undefined}>
          <p className="min-w-0 break-words text-xs leading-relaxed text-destructive">{executionError.message}</p>
        </Alert>
      )}

      {executionEnabled && (
        <Button type="button" size="sm" className="w-full" onClick={onExecute}>
          <Sparkles className="h-3.5 w-3.5" aria-hidden />
          Buscar proveedores
        </Button>
      )}

      <div className="space-y-2 pt-1">
        <Button type="button" variant="outline" size="sm" className="w-full" onClick={onEditSearch}>
          <Pencil className="h-3.5 w-3.5" aria-hidden />
          Editar búsqueda
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="xs"
          className="mx-auto flex text-muted-foreground"
          onClick={() => dispatch({ type: 'REQUEST_RESTART' })}
        >
          <RotateCcw aria-hidden />
          Comenzar de nuevo
        </Button>
      </div>
    </div>
  );
}

// ── Aviso de discovery no aplicable ───────────────────────────────────────────
// AGENT1-PROVIDER-AVAILABILITY-UNIVERSAL-1 — sustituye al aviso de «Lusha
// deshabilitado», que afirmaba «esta búsqueda utiliza un proveedor que todavía no
// está habilitado» para una búsqueda cuyo proveedor real —Tavily o Apollo— sí
// estaba habilitado. Cada motivo trae su propio texto y ninguno menciona un
// proveedor: la causa que se muestra es la que el código declara.

/** Texto por motivo. `Record` exhaustivo: un motivo nuevo no compila sin copy. */
const DISCOVERY_UNAVAILABLE_COPY: Readonly<
  Record<WizardDiscoveryUnavailableReason, { title: string; detail: string }>
> = {
  search_mode_not_provider_applicable: {
    title: 'Este tipo de búsqueda todavía no genera empresas automáticamente.',
    detail:
      'No se ejecutará ninguna generación ni se consumirán créditos. Elige «Empresas por criterios» para generar candidatos.',
  },
  country_not_selected: {
    title: 'Falta el país de la búsqueda.',
    detail: 'No se ejecutará ninguna generación ni se consumirán créditos. Vuelve a elegir el país.',
  },
  country_not_supported: {
    title: 'El país seleccionado no está disponible para generar empresas.',
    detail: 'No se ejecutará ninguna generación ni se consumirán créditos. Elige otro país.',
  },
  industry_not_selected: {
    title: 'Falta la industria de la búsqueda.',
    detail:
      'No se ejecutará ninguna generación ni se consumirán créditos. Vuelve a elegir la industria.',
  },
};

type DiscoveryUnavailableNoticeProps = {
  reason: WizardDiscoveryUnavailableReason;
};

function DiscoveryUnavailableNotice({ reason }: DiscoveryUnavailableNoticeProps) {
  const copy = DISCOVERY_UNAVAILABLE_COPY[reason];
  return (
    <Alert variant="warning" data-testid="wizard-discovery-unavailable-notice">
      <AlertTitle className="text-sm">{copy.title}</AlertTitle>
      <AlertDescription className="text-xs">{copy.detail}</AlertDescription>
    </Alert>
  );
}


// ── Blocked panel ─────────────────────────────────────────────────────────────

type BlockedPanelProps = {
  state: ProspectWizardState;
  dispatch: React.Dispatch<ProspectWizardAction>;
};

function BlockedPanel({ state, dispatch }: BlockedPanelProps) {
  return (
    <div className="space-y-3 animate-su-fade-in" role="alert">
      {/* El panel entero ya es el `alert`; el aviso de dentro no repite rol. */}
      <Alert variant="destructive" role={undefined}>
        <AlertTitle className="text-sm">La búsqueda tiene problemas que deben corregirse.</AlertTitle>
        <AlertDescription className="text-xs">Revisa los errores y edita los campos indicados.</AlertDescription>
      </Alert>

      {state.blockingIssues.map((issue) => (
        <div
          key={issue.code}
          className="flex items-center justify-between gap-3 rounded-lg border border-destructive/20 bg-destructive/5 px-3 py-2.5"
        >
          <p className="min-w-0 break-words text-xs leading-relaxed text-destructive">{issue.message}</p>
          {issue.recoverable && issue.step !== 'summary' && issue.step !== 'blocked' && (
            <Button
              type="button"
              variant="destructive"
              size="xs"
              className="shrink-0"
              onClick={() =>
                dispatch({
                  type: 'EDIT_STEP',
                  step: issue.step as EditableWizardStep,
                })
              }
            >
              Editar
            </Button>
          )}
        </div>
      ))}

      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="w-full text-muted-foreground"
        onClick={() => dispatch({ type: 'REQUEST_RESTART' })}
      >
        <RotateCcw className="h-3.5 w-3.5" aria-hidden />
        Comenzar de nuevo
      </Button>
    </div>
  );
}

// ── Multiselección de subindustrias (§ A.4) ──────────────────────────────────

/**
 * MULTI-SUBINDUSTRY-REQUEST-OBSERVABILITY-1 § A.4 — la selección COMPLETA, una
 * línea por subindustria, más el contador.
 *
 * Existe porque un resumen de una sola etiqueta no permite detectar que falta una
 * subindustria antes de gastar créditos: la corrida `7d92773b` pidió dos y el lote
 * se creó con una, y ninguna pantalla lo mostraba. El contador va aparte del
 * listado a propósito: si el catálogo no puede nombrar un id, la lista se acorta
 * pero la cuenta no miente.
 */
function SubindustrySelectionRecap({
  state,
  catalog,
}: {
  state: ProspectWizardState;
  catalog: ActiveIndustryCatalog;
}) {
  const recap = React.useMemo(
    () => buildWizardSubindustrySelectionRecap(state, catalog),
    [state, catalog],
  );

  return (
    <div className="space-y-1.5 rounded-xl border border-border/60 bg-card px-4 py-3">
      <div className="flex items-baseline justify-between gap-3">
        <span className="text-xs font-semibold text-foreground">
          {WIZARD_SUBINDUSTRY_RECAP_LABEL}
        </span>
        <span className="shrink-0 text-xs text-muted-foreground tabular-nums" aria-live="polite">
          {recap.countLabel}
        </span>
      </div>
      {recap.count === 0 ? (
        <p className="text-xs text-foreground">{WIZARD_SUBINDUSTRY_RECAP_EMPTY_LABEL}</p>
      ) : (
        <ul className="space-y-1">
          {recap.names.map((name) => (
            <li key={name} className="flex gap-1.5 text-xs text-foreground">
              <span aria-hidden>•</span>
              <span className="min-w-0 break-words">{name}</span>
            </li>
          ))}
          {recap.unresolvedIds.map((id) => (
            <li key={id} className="flex gap-1.5 text-xs text-warning">
              <span aria-hidden>•</span>
              <span className="min-w-0 break-words">Subindustria no reconocida en el catálogo ({id})</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

// ── Summary panel ─────────────────────────────────────────────────────────────

type SummaryPanelProps = {
  /** GROWTH-BULK-SEARCH-1 — la cantidad se elige al final, en el paso de lanzar. */
  bulkSearchAvailable?: boolean;
  state: ProspectWizardState;
  catalog: ActiveIndustryCatalog;
  dispatch: React.Dispatch<ProspectWizardAction>;
};

/** Las decisiones de la búsqueda, con su valor y el paso donde se cambian. */
function useDecisionLabels(state: ProspectWizardState, catalog: ActiveIndustryCatalog) {
  const countryEntry = LATAM_COUNTRIES.find((c) => c.code === state.countryCode);
  const industryEntry = catalog.industries.find((i) => i.id === state.industryId);
  // AGENT1-MACRO-V2-SUMMARY-BUDGET-UX-1 — catálogo v2 (macro industria): la
  // selección de subindustria NO EXISTE, así que la fila y la recapitulación de
  // abajo deben desaparecer por completo, no mostrar «Toda la industria» /
  // «Sin subindustrias seleccionadas» como si el usuario hubiera decidido no
  // acotar. v1 legacy conserva el comportamiento exacto de siempre.
  const subindustrySelectionEnabled = isSubindustrySelectionEnabled(state.catalogVersion);
  // § A.4 — el mismo recapitulador puro que la pantalla previa al gasto: orden de
  // selección conservado y ningún id descartado en silencio.
  const subsRecap = buildWizardSubindustrySelectionRecap(state, catalog);

  // «Competidores» puede llevar varios países: se listan todos (una búsqueda por país).
  const countryLabel = countryEntry
    ? getSearchCountryCodes(state)
        .map((code) => LATAM_COUNTRIES.find((c) => c.code === code))
        .filter((entry): entry is (typeof LATAM_COUNTRIES)[number] => entry !== undefined)
        .map((entry) => `${getFlagEmoji(entry.code)} ${entry.name}`)
        .join(', ')
    : '—';
  const industryLabel = industryEntry?.name ?? '—';
  const subsLabel =
    subsRecap.count > 0
      ? `${subsRecap.names.join(', ')} · ${subsRecap.countLabel}`
      : WIZARD_SUBINDUSTRY_RECAP_EMPTY_LABEL;
  const criteriaLabel = state.additionalCriteriaRaw ?? 'Ninguno';
  const reference = state.searchMode === 'competitors' ? (state.referenceCompany ?? null) : null;
  const referenceLabel = reference
    ? reference.domain
      ? `${reference.name} (${reference.domain})`
      : reference.name
    : null;
  return { countryLabel, industryLabel, subsLabel, criteriaLabel, subindustrySelectionEnabled, referenceLabel };
}

/**
 * Filas de las decisiones. `onChange` lleva al paso; al responder, el chat vuelve
 * directo al resumen (`returnToSummary`), sin repetir los pasos siguientes.
 */
function DecisionRows({
  state,
  catalog,
  dispatch,
  actionLabel,
}: SummaryPanelProps & { actionLabel: string }) {
  const { countryLabel, industryLabel, subsLabel, criteriaLabel, subindustrySelectionEnabled, referenceLabel } =
    useDecisionLabels(state, catalog);
  const change = (step: EditableWizardStep) => () => dispatch({ type: 'EDIT_STEP', step, returnToSummary: true });
  return (
    <dl className="divide-y divide-border/50 rounded-xl border border-border/60 bg-card">
      {state.searchMode === 'suppliers' ? (
        <>
          <SummaryRow label="Tipo de búsqueda" value="Proveedores de una empresa" />
          <SummaryRow
            label="Empresa de referencia"
            value={
              state.supplierScope === 'frequent_public'
                ? 'Ninguna: proveedores frecuentes del Estado'
                : (state.referenceCompanyName ?? '—')
            }
            onEdit={change('reference_company')}
            actionLabel={actionLabel}
            wrap
          />
        </>
      ) : referenceLabel !== null ? (
        <>
          <SummaryRow label="Tipo de búsqueda" value="Competidores de una empresa" />
          <SummaryRow
            label="Empresa de referencia"
            value={referenceLabel}
            onEdit={change('reference_company')}
            actionLabel={actionLabel}
            wrap
          />
        </>
      ) : (
        <SummaryRow
          label="Tipo de búsqueda"
          value={state.bulkIntent === true ? 'Muchas empresas por criterios' : 'Empresas por criterios'}
        />
      )}
      <SummaryRow label="País" value={countryLabel} onEdit={change('country')} actionLabel={actionLabel} />
      <SummaryRow
        label={subindustrySelectionEnabled ? 'Industria' : 'Macro Industria'}
        value={industryLabel}
        onEdit={change('industry')}
        actionLabel={actionLabel}
      />
      {subindustrySelectionEnabled && (
        <SummaryRow
          label={WIZARD_SUBINDUSTRY_RECAP_LABEL}
          value={subsLabel}
          onEdit={change('subindustries')}
          actionLabel={actionLabel}
          wrap
        />
      )}
      <SummaryRow
        label="Criterio adicional"
        value={criteriaLabel}
        onEdit={change('additional_criteria')}
        actionLabel={actionLabel}
        wrap
      />
      <SummaryRow label="Tamaño mínimo" value=">200 empleados" />
    </dl>
  );
}

// ── «Editar búsqueda»: qué decisión cambiar ──────────────────────────────────

/**
 * Dueña 06-10: «Editar búsqueda» sólo devolvía al paso anterior. Ahora muestra cada
 * decisión tomada en el chat con su valor; se cambia una y se vuelve al resumen.
 */
function DecisionsEditor({ state, catalog, dispatch }: SummaryPanelProps) {
  return (
    <div className="space-y-4 animate-su-fade-in" data-testid="wizard-decisions-editor">
      <div className="space-y-1">
        <h3 className="text-base font-semibold tracking-tight text-foreground">¿Qué quieres cambiar?</h3>
        <p className="text-xs text-muted-foreground">
          Elige una decisión. Al cambiarla vuelves al resumen sin repetir las demás.
        </p>
      </div>
      <DecisionRows state={state} catalog={catalog} dispatch={dispatch} actionLabel="Cambiar" />
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="w-full text-muted-foreground"
        onClick={() => dispatch({ type: 'CLOSE_DECISIONS_EDITOR' })}
      >
        Volver sin cambiar nada
      </Button>
    </div>
  );
}

function SummaryPanel({ state, catalog, dispatch, bulkSearchAvailable = false }: SummaryPanelProps) {
  const { subindustrySelectionEnabled } = useDecisionLabels(state, catalog);
  const serverWarnings = state.warnings.filter((w) => w.step === 'summary');

  return (
    <div className="space-y-4 animate-su-fade-in">
      <h3 className="text-base font-semibold tracking-tight text-foreground">
        Resumen de la búsqueda
      </h3>

      <DecisionRows state={state} catalog={catalog} dispatch={dispatch} actionLabel="Editar" />

      {/* § A.4 — la multiselección completa, explícita y contada. Ausente por
          completo en macro mode: no hay selección de subindustria que recapitular. */}
      {subindustrySelectionEnabled && (
        <SubindustrySelectionRecap state={state} catalog={catalog} />
      )}

      <div className="rounded-xl bg-surface-subtle px-4 py-3">
        <p className="text-xs text-muted-foreground leading-relaxed">
          <span className="font-medium text-foreground">Cantidad:</span>{' '}
          {bulkSearchAvailable && state.bulkIntent === true
            ? 'la eliges al final: hasta 25, 50, 100 o 200 empresas, con su tope de créditos.'
            : 'SellUp determinará cuántas empresas entregar según calidad, disponibilidad y criterios de búsqueda.'}
        </p>
      </div>

      {serverWarnings.map((w) => (
        <Alert key={w.code} variant="warning" role="status">
          <AlertDescription className="min-w-0 break-words text-xs">{w.message}</AlertDescription>
        </Alert>
      ))}

      <div className="flex flex-col gap-2">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="w-full text-muted-foreground"
          onClick={() => dispatch({ type: 'REQUEST_RESTART' })}
        >
          <RotateCcw className="h-3.5 w-3.5" aria-hidden />
          Comenzar de nuevo
        </Button>
      </div>
    </div>
  );
}

// ── Summary row ───────────────────────────────────────────────────────────────

type SummaryRowProps = {
  label: string;
  value: string;
  onEdit?: () => void;
  /** Texto del botón («Editar» en el resumen, «Cambiar» en «¿Qué quieres cambiar?»). */
  actionLabel?: string;
  wrap?: boolean;
};

function SummaryRow({ label, value, onEdit, actionLabel = 'Editar', wrap = false }: SummaryRowProps) {
  return (
    <div className="flex items-start justify-between gap-3 px-4 py-3">
      <div className="min-w-0 flex-1">
        <dt className="text-xs text-muted-foreground">{label}</dt>
        <dd
          className={[
            'mt-0.5 text-sm font-medium text-foreground',
            wrap ? 'break-words' : 'truncate',
          ].join(' ')}
          title={wrap ? undefined : value}
        >
          {value}
        </dd>
      </div>
      {onEdit && (
        <Button
          type="button"
          variant="ghost"
          size="xs"
          onClick={onEdit}
          aria-label={`${actionLabel} ${label}`}
          className="shrink-0 self-center text-muted-foreground"
        >
          <Pencil aria-hidden />
          {actionLabel}
        </Button>
      )}
    </div>
  );
}

// ── Restart confirmation dialog ───────────────────────────────────────────────

type RestartConfirmationProps = {
  dispatch: React.Dispatch<ProspectWizardAction>;
};

const RESTART_CANCEL = 'Cancelar';
const RESTART_CONFIRM = 'Comenzar de nuevo';
const RESTART_OPTIONS: readonly string[] = [RESTART_CANCEL, RESTART_CONFIRM];

/**
 * La confirmación de reinicio, como una pregunta más del agente: el mensaje
 * dice qué se pierde y `ChatQuestionCard` ofrece las dos salidas. Nada se borra
 * hasta que se elige «Comenzar de nuevo».
 */
export function RestartConfirmation({ dispatch }: RestartConfirmationProps) {
  return (
    <div className="space-y-3" data-testid="wizard-restart-confirmation">
      <ChatAgentMessage
        isLast={false}
        message={{
          id: 'restart-confirmation',
          role: 'agent',
          text: '**¿Quieres comenzar de nuevo?**\nSe eliminarán las selecciones actuales.',
          createdAt: 0,
          status: 'done',
        }}
      />
      <ChatQuestionCard
        aria-label="Confirmar reinicio"
        question={{ options: RESTART_OPTIONS }}
        active
        onAnswer={(answer) =>
          dispatch({ type: answer === RESTART_CONFIRM ? 'CONFIRM_RESTART' : 'CANCEL_RESTART' })
        }
      />
    </div>
  );
}
