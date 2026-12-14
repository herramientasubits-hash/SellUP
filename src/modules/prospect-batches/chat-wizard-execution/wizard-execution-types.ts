import type { CorporateTreeGroupSignal } from '@/modules/prospect-batches/corporate-tree/corporate-tree-group-signal';
import type { TavilyFirstOutcome } from './wizard-tavily-first';
import type { ClaudeSearchLegOutcome } from './wizard-claude-search-leg';
import type { GenerateAIBatchInput } from '@/modules/prospect-batches/actions';
import type { WizardApolloSkipReason } from './wizard-apollo-availability';
import type { NoNewCandidatesBreakdown } from './wizard-no-new-candidates-copy';
import type { WizardShortfallReason } from './wizard-shortfall-reasons';
import type { WizardPersistenceOutcome } from './wizard-result-copy';
import type {
  ProviderResolutionReason,
  WizardDiscoveryProvider,
} from './wizard-run-provider-selection';
import type { DiscoveryTaxonomyCapability } from '@/modules/macro-industry-catalog/discovery-taxonomy-capability';
import type { AcceptedForTargetResult } from '@/modules/prospect-batches/accepted-for-target';

// ── Run-level provider outcome (A1-APOLLO-QA-CONTROL-SURFACE-1 § 10) ──────────

/**
 * Lo que el SERVIDOR decidió sobre el proveedor de esta corrida.
 *
 * Viaja de vuelta al cliente para que la UI pueda nombrar el proveedor real en
 * vez de su propia selección. Sólo códigos estáticos y nombres de proveedor: sin
 * nombres de variables de entorno, sin sus valores, sin roles.
 */
export type WizardRunProviderOutcome = {
  /** Lo que se pidió, si se pidió algo válido. */
  requested: WizardDiscoveryProvider | null;
  /** El que el servidor resolvió. La única fuente para el indicador de la UI. */
  resolved: WizardDiscoveryProvider;
  reason: ProviderResolutionReason;
  /** True cuando la corrida se apartó del predeterminado global. */
  isRunLevelOverride: boolean;
};

// ── Error codes ───────────────────────────────────────────────────────────────

export type WizardExecutionErrorCode =
  | 'UNAUTHENTICATED'
  | 'INACTIVE_USER'
  | 'INVALID_REQUEST'
  | 'CATALOG_VERSION_NOT_FOUND'
  | 'CATALOG_VERSION_NOT_PUBLISHED'
  | 'CATALOG_VERSION_CHANGED'
  | 'INDUSTRY_NOT_FOUND'
  | 'INDUSTRY_VERSION_MISMATCH'
  | 'SUBINDUSTRY_NOT_FOUND'
  | 'SUBINDUSTRY_INDUSTRY_MISMATCH'
  | 'SUBINDUSTRY_COUNTRY_MISMATCH'
  | 'TOO_MANY_SUBINDUSTRIES'
  | 'INVALID_CRITERIA';

/**
 * A1-APOLLO-PERSISTENCE-READINESS-4-FIX § 3 — catálogo ÚNICO de códigos con los
 * que una corrida puede terminar en fallo.
 *
 * Antes vivía como una unión escrita a mano dentro del tipo del resultado, así
 * que era invisible para cualquier consumidor: el mapa de copy de la UI mantenía
 * su propia lista y la prueba de cobertura mantenía una TERCERA, hardcodeada.
 * Con tres listas independientes, añadir un código en el servidor no rompía
 * nada — y eso es exactamente cómo `PERSISTENCE_NOT_READY` llegó a Producción
 * mostrando el mensaje genérico de fallback.
 *
 * Es una tupla `as const` a propósito: da el tipo (unión derivada, no duplicada)
 * y a la vez es enumerable, de modo que el mapa de la UI puede exigirse
 * exhaustivo en tiempo de compilación y la prueba puede recorrerla en vez de
 * copiarla.
 */
export const WIZARD_EXECUTION_FAILURE_CODES = [
  'EXECUTION_DISABLED',
  // Rol: la prospección masiva es de Growth (ENABLE_ROLE_CAPABILITIES, migración 158).
  'NOT_ALLOWED_FOR_ROLE',
  'UNAUTHENTICATED',
  'INACTIVE_USER',
  'INVALID_REQUEST',
  'CATALOG_CHANGED',
  'IDEMPOTENCY_CONFLICT',
  'PROVIDER_UNAVAILABLE',
  'GENERATION_FAILED',
  // Pilot budget guardrail codes (16AB.43.17)
  'PILOT_PAUSED',
  'NOT_IN_PILOT',
  'BUDGET_PERIOD_NOT_CONFIGURED',
  'BUDGET_PERIOD_CLOSED',
  'EXECUTION_CREDIT_LIMIT_EXCEEDED',
  'BUDGET_EXCEEDED',
  'CONCURRENT_EXECUTION_ACTIVE',
  'BUDGET_RESERVATION_FAILED',
  /**
   * A1-APOLLO-PERSISTENCE-READINESS-4 § 6 — el esquema no puede guardar
   * candidatos. Se decide ANTES de reservar presupuesto y ANTES de llamar al
   * proveedor: cero reserva, cero llamadas, cero créditos.
   */
  'PERSISTENCE_NOT_READY',
] as const;

export type WizardExecutionFailureCode = (typeof WIZARD_EXECUTION_FAILURE_CODES)[number];

export class WizardExecutionError extends Error {
  constructor(
    public readonly code: WizardExecutionErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'WizardExecutionError';
  }
}

// ── Request contract (client → server boundary) ───────────────────────────────
// Fields the browser may safely send.
// Absent: userId, targetCount, requestedCount, employeeThreshold, industry/country names.
// Server derives all labels and controls from the authenticated session and catalog.

export type WizardExecutionRequest = {
  countryCode: string;
  industryId: string;
  subindustryIds: string[];
  additionalCriteriaRaw: string | null;
  catalogVersion: string;
  clientRequestId: string;
  /** AGENT1-SUPPLIER-SEARCH-1 — ausente = «Empresas por criterios». */
  searchMode?: 'exploratory' | 'suppliers';
  /** Sólo con `searchMode: 'suppliers'`: la empresa de la que se buscan proveedores. */
  referenceCompanyName?: string;
  /** AGENT1-SUPPLIER-FREQUENT-PUBLIC-1 — «Proveedores» sin referencia: frecuentes del Estado. */
  supplierScope?: 'frequent_public';
};

// ── Resolved catalog entities ─────────────────────────────────────────────────

export type ResolvedCountry = {
  code: string;
  name: string;
};

export type ResolvedIndustry = {
  id: string;
  slug: string;
  name: string;
};

export type ResolvedSubindustry = {
  id: string;
  slug: string;
  name: string;
  applicableCountries: string[] | null;
};

export type ResolvedCatalog = {
  version: string;
};

export type SystemControls = {
  targetCount: number;
  minimumEmployees: number;
  employeeThresholdMode: 'hard_filter';
};

// ── Resolved execution (server internal) ─────────────────────────────────────
// All labels and IDs are canonical — resolved server-side from the catalog.
// userId is always obtained from the active session, never from the client payload.

export type ResolvedWizardExecution = {
  userId: string;
  clientRequestId: string;
  mode: 'exploratory';
  country: ResolvedCountry;
  catalog: ResolvedCatalog;
  industry: ResolvedIndustry;
  subindustries: ResolvedSubindustry[];
  additionalCriteria: string | null;
  systemControls: SystemControls;
};

// ── Wizard context preserved beyond GenerateAIBatchInput ─────────────────────
// GenerateAIBatchInput has no fields for subindustries, additional criteria,
// or catalog metadata. These are preserved here for traceability and future use.

/**
 * MACRO-INDUSTRY-CATALOG-DISCOVERY-1 § 8 — bajo qué taxonomía se creó la
 * solicitud, declarado y persistido.
 *
 * Extiende la capacidad resuelta con la identidad de la macro industria pedida.
 * `macroIndustryKey` es `null` en toda corrida legacy y también cuando la
 * industria publicada no corresponde a ninguna de las 12 —ese `null` es un dato,
 * no un error: dice que el catálogo publicado y el módulo de código no
 * coincidían en el momento de la corrida—.
 */
export type WizardTaxonomyContext = DiscoveryTaxonomyCapability & {
  macroIndustryKey: string | null;
  macroIndustryDisplayName: string;
};

export type WizardContext = {
  catalogVersion: string;
  industryId: string;
  subindustries: ResolvedSubindustry[];
  additionalCriteria: string | null;
  clientRequestId: string;
  taxonomy: WizardTaxonomyContext;
  employeeSizeCriteria: {
    minEmployeeCountExclusive: number;
    enforcement: 'hard_filter';
    scope: 'local_legal_entity';
  };
};

// ── Adapter output ────────────────────────────────────────────────────────────
// Wraps GenerateAIBatchInput with preserved wizard context.
// generationInput is ready to be passed to generateAIProspectBatch.
// wizardContext carries fields with no counterpart in the current pipeline.

export type WizardGenerationCommand = {
  generationInput: GenerateAIBatchInput;
  wizardContext: WizardContext;
};

// ── Action result (server action return type) ─────────────────────────────────

/**
 * Estados con los que una ejecución del wizard puede terminar bien.
 *
 * A1-APOLLO-PERSISTENCE-READINESS-4 § 7 — exportado y reutilizado a propósito:
 * antes esta unión estaba escrita a mano en tres archivos (la acción, el estado
 * de la UI y el panel), y añadir un estado en uno solo compilaba igual dejando a
 * los otros dos sin él.
 */
export type WizardExecutionStatus =
  | 'created'
  | 'already_started'
  | 'no_new_candidates'
  | 'success_partial'
  | 'success_target_reached'
  | 'completed_with_errors';

/**
 * AGENT1-LOCAL-CUT6B-PARTIAL-UI-PROPAGATION § 2 — el aporte gratuito DURABLE, con
 * un nombre propio para que servidor y UI compartan la MISMA forma.
 *
 * Antes de CUT-6B esta forma vivía anónima dentro del miembro `ok:false` de
 * `WizardExecutionActionResult`. Nombrarla no cambia nada de lo que el servidor
 * produce —es el mismo objeto, campo por campo— y evita el defecto que CUT-6B
 * cierra: una segunda forma escrita a mano en la capa de UI podría quedarse atrás
 * de ésta sin que el compilador dijera nada, y entonces el mago volvería a
 * describir mal lo que la corrida dejó guardado.
 *
 * 🔴 No se acuña un tipo «de frontend» del mismo concepto. Un hecho con dos
 * formas es cómo dos capas empiezan a discrepar sin que nadie lo note.
 */
export type WizardFreeContribution = {
  batchId: string;
  persistedCandidates: number;
  redirectPath: string;
};

export type WizardExecutionActionResult =
  | {
      ok: true;
      /**
       * A1-APOLLO-PERSISTENCE-READINESS-4 § 7 — `completed_with_errors` es el
       * estado de una corrida que SÍ encontró empresas elegibles y no pudo
       * guardar ninguna. No es `no_new_candidates`: la búsqueda ya se ejecutó y
       * pudo cobrarse, así que anunciarla como un vacío normal invita al usuario
       * a repetirla y pagarla otra vez.
       *
       * Es un miembro de esta unión de TypeScript, no un enum nuevo de base de
       * datos: el lote usa `failed`, que ya existe en el CHECK de
       * `prospect_batches.status`.
       */
      status: WizardExecutionStatus;
      batchId: string;
      batchStatus: string;
      /**
       * AGENT1-LOCAL-CUT6-PARTIAL-ACTIVATION § 14 — candidatos durables de la
       * ejecución COMPLETA: el aporte gratuito más el pagado, ya deduplicados por
       * CUT-3. No es el conteo de un solo contribuyente.
       */
      candidateCount?: number;
      redirectPath: string;
      /**
       * AGENT1-CORPORATE-TREE-3 — sólo el árbol: lo que no entró a «Por revisar» y
       * por qué (sin web, esperando el rescate; o sólo con la web del grupo).
       */
      /**
       * A1-NAME-SEARCH-2 — sólo «Empresas por nombre»: las que no se buscaron porque ya
       * estaban en SellUp o HubSpot, y las que Rumbo no encontró en la web.
       */
      nameSearch?: { alreadyKnown: string[]; notFound: string[] };
      corporateTree?: {
        waitingWebsite: number;
        groupReferences: number;
        alreadyKnown?: number;
        possibleKnown?: number;
        reusedSavedTree?: boolean;
        groupSignal?: CorporateTreeGroupSignal | null;
      };
      /** Present when budget reconciliation failed after a successful generation. */
      reconciliationWarning?: 'BUDGET_RECONCILIATION_FAILED';
      /**
       * A1-APOLLO-BUDGET-RECONCILIATION-1: outcome of the spend reconciliation.
       *
       * `pending_reconciliation` means recorded spend exceeded the reservation —
       * the exact 4-against-3 case of the QA batch — and needs administrative
       * review. `billing_unknown` means part of the spend is indeterminate.
       * Never turns a successful generation into a failure: the candidates were
       * produced and the credits were really spent either way.
       */
      reconciliationState?: 'confirmed' | 'pending_reconciliation' | 'billing_unknown';
      /** Structured anomaly codes raised during reconciliation, if any. */
      budgetAnomalies?: readonly string[];
      /** True when novelty pre-check confirms no new candidates would survive the writer filter. */
      noveltyExhausted?: boolean;
      /** The configured target count of persistible candidates. */
      targetPersistibleCandidates?: number;
      /**
       * AGENT1-LOCAL-CUT7-ACCEPTED-FOR-TARGET §§ 1, 9 — `true` sólo cuando los
       * candidatos ACEPTADOS hacia el objetivo —gratuitos más pagados— alcanzan
       * `requestedTarget`.
       *
       * 🔴 Ya NO son filas. Hasta CUT-6 este booleano comparaba candidatos
       * DURABLES contra el objetivo, y una fila persistida sólo para revisión
       * contaba igual que una empresa completa. Ahora lo decide
       * `resolveAcceptedForTarget`, y su desglose viaja en `acceptedForTarget`.
       */
      targetReached?: boolean;
      /**
       * CUT-7 §§ 5, 7, 11 — el subconjunto ACEPTADO de la corrida, con su
       * desglose libre/pago y el hueco que quedó abierto.
       *
       * 🔴 Es el tipo canónico reutilizado, no una proyección escrita a mano: un
       * mismo hecho con dos formas es cómo dos capas empiezan a discrepar. Y no
       * sustituye a `candidateCount`, que sigue siendo el UNIVERSO DURABLE: las
       * dos familias de cifras conviven porque son distintas (§ 10).
       */
      acceptedForTarget?: AcceptedForTargetResult;
      /**
       * AGENT1-TAVILY-FIRST-1 — qué pasó con el tramo de Tavily que corre antes
       * de Apollo. Ausente con la bandera apagada (estado por defecto).
       */
      tavilyFirst?: TavilyFirstOutcome;
      /** AGENT1-CLAUDE-COMPANY-SEARCH-AUTO-1 — el paso de Claude: qué aportó o por qué no corrió. */
      claudeSearchLeg?: ClaudeSearchLegOutcome;
      /**
       * AGENT1-APOLLO-LUSHA-WATERFALL · CORTE 4 — qué pasó con la pierna Lusha.
       *
       * OBSERVACIONAL y opcional. Ausente en toda corrida previa al hito y en
       * toda corrida con la bandera apagada, que es su estado por defecto. La UI
       * no lo consume: existe para que una corrida pueda contar, después, por
       * qué NO continuó con Lusha —o con qué identidad lo hizo— sin tener que
       * inferirlo de los efectos.
       */
      lushaWaterfallLeg?: {
        executed: boolean;
        /** Vocabulario cerrado de `LushaWaterfallSkipReason`, o `leg_failed`. */
        skipReason: string | null;
        /** Hueco con el que corrió la pierna. `null` cuando no corrió. */
        gap: number | null;
        /** Identidad DERIVADA de la pierna. `null` cuando no corrió. */
        clientRequestId: string | null;
        /**
         * AGENT1-HARDENING-CUT-2 — lo que la pierna dejó DURABLE en el lote.
         * `null` cuando no corrió.
         */
        persistedCandidates?: number | null;
        /**
         * AGENT1-HARDENING-CUT-2 — cuántas de esas filas CUENTAN hacia el
         * objetivo, según el writer de la pierna
         * (`multiBranch.acceptedForTargetTotal`, ya reconciliado contra las
         * filas). `null` = la pierna no corrió, o corrió y no lo midió — y sin
         * medición aporta cero, nunca sus filas.
         */
        acceptedForTarget?: number | null;
        /**
         * AGENT1-WATERFALL-LEG-FAILURE-REASON-1 — POR QUÉ falló una pierna que
         * SÍ corrió. Vocabulario CERRADO de `LushaWaterfallLegFailureCode`:
         * `budget`, `canonical_batch_unresolved`, `provider_error` y
         * `unclassified_leg_failure`.
         *
         * 🔴 `null` significa «no hubo fallo» —la pierna no corrió, o corrió
         * bien—, NUNCA «falló y no se sabe»: eso último se dice con
         * `unclassified_leg_failure`.
         *
         * 🔴 Es OBSERVACIÓN pura y NO sustituye a `skipReason`: los dos campos
         * conviven porque «no corrió» y «corrió y falló» son hechos distintos.
         * No mueve conteos, ni aceptación, ni liquidación, ni `targetReached`.
         */
        failureCode?: string | null;
        /**
         * La cadena `error` que el resultado de Lusha ya traía, acotada a 200
         * caracteres. Se transcribe tal cual —no se reinterpreta— y es lo único
         * que puede decir algo que el código no dice, sobre todo dentro de
         * `unclassified_leg_failure`. `null` cuando no había ninguna.
         */
        failureReason?: string | null;
      };
      /**
       * A1-APOLLO-QA-CONTROL-SURFACE-1 § 10 — proveedor REAL de esta corrida.
       *
       * Presente en cuanto la selección por corrida se resolvió. La UI debe
       * pintar esto y no su propia selección: si el usuario pidió Apollo y el
       * servidor resolvió Tavily, aquí llega Tavily.
       */
      runProvider?: WizardRunProviderOutcome;
      /**
       * § 11 — cifras reales de la modalidad de dos rondas, cuando corrió.
       *
       * Cada campo admite `null` = «no se sabe», distinto de `0`. Ausente cuando
       * la modalidad no corrió.
       */
      twoRoundOutcome?: {
        roundsExecuted: number | null;
        eligibleCompaniesFound: number | null;
      };
      /**
       * A1-APOLLO-TWO-ROUND-QUERY-QUALITY-2 § 8 — distribución REAL de descartes.
       *
       * Sólo se envía cuando la corrida terminó sin empresas nuevas: es lo que
       * permite decirle al usuario la causa que ocurrió en vez de una disyunción
       * genérica entre las dos posibles.
       */
      noNewCandidatesBreakdown?: NoNewCandidatesBreakdown;
      /**
       * AGENT1-CRITERIA-QUICK-WINS-1 § 2 — por qué la corrida NO llegó a la meta
       * (sin tiempo, una capa que falló…). Ausente con la meta cumplida.
       */
      shortfallReasons?: WizardShortfallReason[];
      /** FEEDBACK 14-12 — aviso de datos pobres (Apollo sin cupo), también con la meta cumplida. */
      dataQualityNotice?: string;
      /**
       * A1-APOLLO-PERSISTENCE-READINESS-4 § 7/§ 8 — cifras REALES de la
       * persistencia.
       *
       * Se envía siempre que el pipeline las produjo, no sólo cuando fallan: es
       * lo que permite a la UI resolver la causa de mayor prioridad —fallo de
       * almacenamiento por encima de historial y calidad— sin adivinarla desde
       * un conteo de candidatos.
       */
      persistenceOutcome?: WizardPersistenceOutcome;
      /**
       * AGENT1-APOLLO-CONTINUATION-WIZARD-WIRING § 4 — la corrida quedó EN
       * PAUSA con trabajo encolado.
       *
       * ── Por qué sube hasta aquí ──────────────────────────────────────────
       *
       * El runner ya distinguía la pausa (`assessmentDeadlineReached` con
       * organizaciones pendientes) y encolaba la continuación, pero el hecho
       * moría en el servidor: el resultado llegaba con cero candidatos y la
       * pantalla lo anunciaba como «no encontramos empresas nuevas». Es la
       * misma corrida descrita como un vacío.
       *
       * Ausente en toda corrida que no pausó —Tavily incluido—, de modo que su
       * presencia significa exactamente una cosa: hay trabajo guardado que
       * alguien tiene que retomar.
       */
      apolloContinuation?: {
        /**
         * `true` ⇒ el trabajo quedó en la cola durable.
         *
         * 🔴 AGENT1-AUDIT-WS2 § 5 — desde este corte el bloque SÓLO viaja con
         * `enqueued: true` (también cuando ya había una continuación viva): una
         * pausa que no se pudo encolar no es «en pausa», nadie la va a retomar.
         * Ésa viaja en `apolloContinuationFailure`.
         */
        enqueued: boolean;
        /** Organizaciones YA PAGADAS que quedaron sin evaluar. */
        pendingOrganizationCount: number;
      };
      /**
       * AGENT1-AUDIT-WS2 § 5 — Apollo se quedó sin tiempo y la continuación NO se
       * pudo encolar. La corrida escribió lo evaluado; las pendientes no se
       * retomarán solas. Requiere atención, no espera.
       */
      apolloContinuationFailure?: {
        pendingOrganizationCount: number;
        reason: string;
      };
      /**
       * AGENT1-AUDIT-WS2 §§ 2, D — Apollo NO arrancó en esta corrida: sin cuota del
       * proveedor (`quota_exhausted`) o sin tiempo en los 300 s (`no_time`). Lo
       * demás (Tavily, Lusha, Claude) sí pudo correr. Ausente ⇒ Apollo corrió o no
       * le tocaba.
       */
      apolloNotStarted?: { reason: 'quota_exhausted' | 'no_time' };
      /**
       * AGENT1-AUDIT-WS2 § F — filas del lote que el vendedor puede revisar (ni
       * `duplicate` ni `discarded`), contadas al final. `candidateCount` es el
       * universo DURABLE y las incluye. Ausente ⇒ no se pudo contar.
       */
      reviewableCandidateCount?: number;
      /**
       * «Competidores de una empresa» — de las revisables, cuántas esperan aún la
       * revisión de tamaño de Claude (corre al terminar y puede descartarlas).
       * Ausente ⇒ ninguna o no se pudo contar.
       */
      competitorSizePendingCount?: number;
    }
  | {
      ok: false;
      /**
       * Derivado de `WIZARD_EXECUTION_FAILURE_CODES` — no se vuelve a escribir la
       * unión aquí. Añadir un código allí lo hace obligatorio en el mapa de copy
       * de la UI en tiempo de compilación (§ 3).
       */
      code: WizardExecutionFailureCode;
      message: string;
      retryable: boolean;
      /**
       * A1-APOLLO-WIZARD-1 — resultado estructurado de proveedor omitido / no
       * disponible. Presente sólo con code='PROVIDER_UNAVAILABLE'.
       *
       * No lleva lote, candidatos ni coste a propósito: un proveedor omitido no
       * produjo nada y no gastó nada, y la UI no debe poder confundirlo con una
       * ejecución que sí corrió y volvió vacía.
       */
      providerSkipped?: {
        provider: 'apollo_organizations';
        skipReason: WizardApolloSkipReason;
      };
      /**
       * A1-APOLLO-TWO-ROUND-QUALITY-1-FINAL-FIX § 10 — detalle explicativo del
       * bloqueo de presupuesto.
       *
       * La AUTORIDAD sigue siendo la reserva atómica: es la RPC la que decide, y
       * este campo no puede desbloquear nada. Existe porque un
       * `EXECUTION_CREDIT_LIMIT_EXCEEDED` con la modalidad de dos rondas activa
       * significa algo concreto —el techo de 12 créditos del peor caso de esa
       * modalidad no cabía— y sin decirlo el operador no puede distinguirlo del
       * guardrail legacy, que describe una corrida de otra forma.
       *
       * Código estático. Nunca lleva valores de entorno ni cifras de otro usuario.
       */
      blockDetail?: string;
      /**
       * A1-APOLLO-QA-CONTROL-SURFACE-1 § 10 — proveedor resuelto, también en el
       * fallo.
       *
       * Presente sólo cuando la selección llegó a resolverse (un fallo de flag,
       * sesión, schema o catálogo ocurre antes y no tiene proveedor que reportar).
       * Existe porque un rechazo tiene que poder decir con qué proveedor se
       * rechazó: sin esto, un admin que pidió Apollo y recibió un error no puede
       * distinguir «Apollo falló» de «nunca se intentó Apollo».
       */
      runProvider?: WizardRunProviderOutcome;
      /**
       * § 6 — motivo estructurado de un `PERSISTENCE_NOT_READY`.
       *
       * `errorCode` es el código propio del repo, nunca el de Postgres/PostgREST.
       * `reason` distingue «la columna no está» de «no se pudo comprobar», que es
       * lo que decide si hay que aplicar una migración o mirar la conexión.
       */
      persistenceNotReady?: {
        errorCode: string;
        reason: 'identity_key_missing' | 'probe_failed';
        stage: 'schema_preflight';
      };
      /**
       * AGENT1-MACRO-V2-SUMMARY-BUDGET-UX-1 — motivo estructurado de un
       * `BUDGET_EXCEEDED`.
       *
       * La reserva atómica sigue siendo la ÚNICA autoridad que decide el
       * bloqueo; este campo no puede desbloquear nada, sólo explicarlo.
       * `reason` distingue «no queda nada» (`exhausted`) de «queda presupuesto
       * pero no alcanza para ESTA corrida» (`insufficient_for_run`), que es lo
       * que decide si el copy dice «se agotó» o «no alcanza». Ausente cuando la
       * lectura de diagnóstico (de sólo lectura, best-effort) no pudo leer el
       * período — la UI cae entonces al copy genérico en vez de adivinar un
       * número.
       */
      budgetExceeded?: {
        reason: 'exhausted' | 'insufficient_for_run';
        availableCredits: number;
        requiredCredits: number;
      };
      /**
       * AGENT1-LOCAL-CUT6-PARTIAL-ACTIVATION §§ 5, 14 — empresas que la capa
       * GRATUITA ya dejó guardadas antes de que la parte pagada fallara.
       *
       * Existe porque desde CUT-6 un aporte gratuito parcial SOBREVIVE: se
       * persiste en el lote canónico de la ejecución y sigue ahí aunque después el
       * presupuesto bloquee, el proveedor caiga o el pipeline muera. Sin este
       * campo, esos caminos devolvían un fallo desnudo y el usuario no tenía forma
       * de enterarse de que su búsqueda sí le dejó empresas que revisar — que es
       * la misma pérdida que el todo-o-nada causaba, sólo que por omisión.
       *
       * 🔴 No convierte el fallo en éxito. `code`, `message` y `retryable` no se
       * tocan, y este bloque NO afirma que el objetivo se alcanzara: dice cuántas
       * empresas quedaron y dónde verlas. Ausente cuando la capa gratuita no
       * aportó nada durable, que es el caso de todos los fallos anteriores a la
       * capa gratuita.
       */
      freeContribution?: WizardFreeContribution;
    };
