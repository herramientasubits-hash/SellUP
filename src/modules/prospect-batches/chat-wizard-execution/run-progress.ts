/**
 * run-progress.ts — en qué paso va una corrida del Agente 1, para que el chat lo
 * diga EN VIVO (AGENT1-RUN-LIVE-PROGRESS-1, migración 143).
 *
 * La corrida es un único viaje al servidor: el chat no recibe nada hasta que
 * termina. Para contar lo que pasa mientras tanto, el servidor anota la etapa en
 * `agent1_run_progress` y el chat la lee cada poco.
 *
 * Reglas:
 *   * Una etapa se anota cuando EMPIEZA de verdad: al llamar a la dependencia que
 *     la ejecuta (`withRunProgress`), nunca por tiempo ni por una barra que avance
 *     sola. Si Apollo no corre, el chat nunca dice «Buscando con Apollo».
 *   * Informativo: un fallo al anotar no cambia la corrida ni su resultado.
 *   * No se toca el orquestador: se envuelven sus dependencias. Así el orden de
 *     las etapas es el orden REAL en que el orquestador las llama.
 *
 * Puro salvo lo que inyecta quien llama (la escritura).
 */

export const RUN_PROGRESS_STAGES = [
  'starting',
  'free_sources',
  'tavily',
  'claude_review',
  'apollo',
  'lusha',
  'claude_search',
  // AGENT1-CORPORATE-TREE-1 — búsqueda en árbol de una empresa.
  'tree_free',
  'tree_searching',
  'tree_branch_1',
  'tree_branch_2',
  'tree_checking',
  'tree_saving',
  // «Competidores de una empresa»: lo gratuito filtrado y Claude por rondas.
  'competitor_free',
  'competitor_round_1',
  'competitor_round_2',
  'competitor_apollo',
  // AGENT1-SUPPLIER-AUDIT-NOW-1 — «Proveedores»: compras públicas de la entidad.
  'supplier_public',
  // A1-NAME-SEARCH-2 — «Empresas por nombre».
  'name_search_web',
  'name_search_checking',
  'reviewing',
] as const;

export type RunProgressStage = (typeof RUN_PROGRESS_STAGES)[number];

/** Lo que el chat muestra en cada etapa: qué está haciendo el agente, en presente. */
export const RUN_PROGRESS_LABELS: Readonly<Record<RunProgressStage, string>> = {
  starting: 'Preparando la búsqueda',
  free_sources: 'Revisando el banco de empresas y los registros gratuitos del país',
  tavily: 'Buscando empresas en la web',
  claude_review: 'Rumbo está revisando las empresas encontradas',
  apollo: 'Buscando empresas en la fuente principal y completando sus datos',
  lusha: 'Completando la búsqueda con la fuente de respaldo',
  claude_search: 'Rumbo está buscando más empresas en la web',
  tree_searching: 'Rumbo busca lo que falta: la matriz, las filiales con otro nombre y otros países',
  tree_free: 'Buscando gratis en el banco de empresas y en los registros oficiales de cada país',
  tree_branch_1: 'Rumbo terminó una rama del árbol y sigue con las demás',
  tree_branch_2: 'Rumbo terminó dos ramas del árbol; falta la última',
  tree_checking: 'Revisando HubSpot, duplicados, número fiscal y tamaño de lo encontrado',
  tree_saving: 'Guardando el árbol: cada empresa con su rama y sus asociaciones',
  competitor_free: 'Revisando los registros gratuitos del país y el banco: Rumbo elige las que compiten',
  competitor_round_1: 'Rumbo busca en la web empresas que compiten con la referencia',
  competitor_round_2: 'Las primeras ya estaban en HubSpot: Rumbo busca competidoras menos conocidas',
  competitor_apollo: 'Faltan competidoras: buscando en la fuente principal y Rumbo elige las que compiten',
  supplier_public: 'Revisando las compras públicas: quién le vende a la entidad',
  name_search_web: 'Rumbo busca cada empresa en la web: su sitio, su país y su industria',
  name_search_checking: 'Revisando HubSpot, duplicados y número fiscal de cada empresa',
  reviewing: 'Revisando lo encontrado',
};

/**
 * Cuánto de la corrida se ha recorrido al EMPEZAR cada etapa, en el orden en
 * que el orquestador las llama. La barra del chat avanza por etapas REALES (las
 * que anota el servidor), nunca por tiempo: si una etapa tarda, la barra espera
 * con ella. `reviewing` no tiene valor propio: es el respiro entre etapas y la
 * barra no retrocede.
 */
export const RUN_PROGRESS_PERCENT: Readonly<Record<Exclude<RunProgressStage, 'reviewing'>, number>> = {
  starting: 5,
  free_sources: 15,
  tavily: 30,
  claude_review: 45,
  apollo: 55,
  lusha: 75,
  claude_search: 88,
  // Las ramas van en paralelo: la barra avanza cuando cada una TERMINA.
  tree_free: 10,
  tree_searching: 25,
  tree_branch_1: 40,
  tree_branch_2: 55,
  tree_checking: 70,
  tree_saving: 88,
  competitor_free: 10,
  competitor_round_1: 25,
  competitor_round_2: 65,
  competitor_apollo: 85,
  supplier_public: 15,
  name_search_web: 20,
  name_search_checking: 70,
};

/** El avance tras ver `stage`: nunca retrocede (una etapa saltada no resta). */
export function nextRunProgressPercent(previous: number, stage: RunProgressStage | null): number {
  if (!stage || stage === 'reviewing') return previous;
  return Math.max(previous, RUN_PROGRESS_PERCENT[stage]);
}

/** Texto cuando todavía no hay etapa anotada (o no se pudo leer). */
export const RUN_PROGRESS_FALLBACK_LABEL = RUN_PROGRESS_LABELS.starting;

export type RunProgressReporter = (stage: RunProgressStage) => void;

/** Las dependencias del orquestador que abren una etapa, y cuál. */
const STAGE_BY_DEP = {
  runPrePaidNoveltyDiscovery: 'free_sources',
  runTavilyPipeline: 'tavily',
  rescueBatchInline: 'claude_review',
  runApolloPipeline: 'apollo',
  runLushaWaterfallLeg: 'lusha',
  runClaudeCompanySearchLeg: 'claude_search',
  // AGENT1-SUPPLIER-SEARCH-1 — «Proveedores»: Claude es el único paso.
  runClaudeSupplierSearch: 'claude_search',
  // AGENT1-SUPPLIER-AUDIT-NOW-1 — antes el chat decía «Preparando» mientras leía SECOP.
  runPublicBuyerSuppliers: 'supplier_public',
} as const satisfies Record<string, RunProgressStage>;

type StageDepName = keyof typeof STAGE_BY_DEP;

type AsyncFn<A extends unknown[], R> = (...args: A) => Promise<R>;

function wrapStage<A extends unknown[], R>(
  fn: AsyncFn<A, R>,
  stage: RunProgressStage,
  report: RunProgressReporter,
): AsyncFn<A, R> {
  return async (...args: A) => {
    report(stage);
    try {
      return await fn(...args);
    } finally {
      // Lo que venga después (otra etapa o el cierre) lo sobrescribe; si no viene
      // nada, el chat no se queda diciendo que sigue buscando.
      report('reviewing');
    }
  };
}

/**
 * Devuelve las mismas dependencias, con las que abren una etapa envueltas para
 * anotarla al empezar. Las que no están (opcionales ausentes) siguen ausentes.
 */
export function withRunProgress<D extends Partial<Record<StageDepName, unknown>>>(
  deps: D,
  report: RunProgressReporter,
): D {
  const wrapped: Record<string, unknown> = { ...deps };
  for (const name of Object.keys(STAGE_BY_DEP) as StageDepName[]) {
    const fn = deps[name];
    if (typeof fn === 'function') {
      wrapped[name] = wrapStage(fn as AsyncFn<unknown[], unknown>, STAGE_BY_DEP[name], report);
    }
  }
  return wrapped as D;
}

export type RunProgressStore = {
  /** Anota (o reemplaza) la etapa de la corrida. */
  write: (row: { stage: RunProgressStage; label: string }) => Promise<void>;
  /** Borra la fila al terminar: el chat ya tiene el resultado. */
  clear: () => Promise<void>;
};

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** El `clientRequestId` de la solicitud cruda, sólo si tiene forma de uuid. */
export function readClientRequestId(request: unknown): string | null {
  if (typeof request !== 'object' || request === null) return null;
  const value = (request as { clientRequestId?: unknown }).clientRequestId;
  return typeof value === 'string' && UUID_RE.test(value) ? value : null;
}

/**
 * Un anotador que escribe en orden (cada escritura espera a la anterior) y que
 * nunca lanza: un fallo se registra y la corrida sigue. Repetir la misma etapa
 * seguida no vuelve a escribir.
 */
export function createRunProgressReporter(
  store: RunProgressStore,
  onError: (error: unknown) => void = () => {},
): { report: RunProgressReporter; finish: () => Promise<void> } {
  let queue: Promise<void> = Promise.resolve();
  let last: RunProgressStage | null = null;

  const enqueue = (task: () => Promise<void>) => {
    queue = queue.then(task).catch(onError);
    return queue;
  };

  const report: RunProgressReporter = (stage) => {
    if (stage === last) return;
    last = stage;
    void enqueue(() => store.write({ stage, label: RUN_PROGRESS_LABELS[stage] }));
  };

  const finish = () => enqueue(() => store.clear());

  return { report, finish };
}
