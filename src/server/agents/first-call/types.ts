/**
 * Agente 3 · Primera llamada — tipos compartidos (puro, apto para cliente y servidor).
 *
 * El agente investiga una empresa (ficha) y con eso prepara al vendedor para la
 * primera llamada (paquete). Cada dato de la ficha guarda su fuente; cada dato
 * del paquete apunta a un hecho de la ficha o a la biblioteca de UBITS.
 */

import type { FirstContactApproach, FirstContactOutcome } from './approaches';

/** Versión del agente: se guarda en cada ficha y paquete para comparar resultados. */
export const AGENT3_VERSION = 'agent3-first-contact-v2';

/** Clave del agente en `provider_usage_logs.agent_key` (Uso de IA). */
export const AGENT3_USAGE_AGENT_KEY = 'agent3';

/** Una ficha vale 30 días: otro decisor o canal no paga otra investigación. */
export const RESEARCH_BRIEF_TTL_DAYS = 30;

/** Las seis preguntas que la investigación intenta responder. */
export type ResearchTopic =
  | 'business'
  | 'size_presence'
  | 'recent_signal'
  | 'talent'
  | 'ubits_relation'
  | 'decision_maker';

export const RESEARCH_TOPICS: readonly ResearchTopic[] = [
  'business',
  'size_presence',
  'recent_signal',
  'talent',
  'ubits_relation',
  'decision_maker',
];

export const RESEARCH_TOPIC_LABELS: Readonly<Record<ResearchTopic, string>> = {
  business: 'Qué hace',
  size_presence: 'Tamaño y presencia',
  recent_signal: 'Qué le está pasando ahora',
  talent: 'Talento y formación',
  ubits_relation: 'Relación con UBITS',
  decision_maker: 'Decisor',
};

/**
 * De dónde sale un hecho:
 *  - `sellup`: un dato que SellUp ya tenía (tamaño oficial, catálogo, árbol, HubSpot, contacto).
 *  - `official_site`: el sitio oficial de la empresa, que descargamos nosotros.
 *  - `news`: una noticia (Tavily, modo noticias, último año).
 *  - `web_search`: una fuente que devolvió la búsqueda web de Claude.
 *  - `curated_list`: una lista curada (Merco, Great Place to Work, reguladores…).
 *  - `seller`: lo agregó el vendedor a mano sobre algo que la investigación no encontró.
 */
export type FactSourceKind = 'sellup' | 'official_site' | 'news' | 'web_search' | 'curated_list' | 'seller';

export interface ResearchFact {
  /** «F1», «F2»…: estable dentro de la ficha; el paquete cita estos IDs. */
  id: string;
  topic: ResearchTopic;
  /** El dato, en una frase corta en español. */
  statement: string;
  /** Frase literal de la fuente (idioma original). `null` en datos internos de SellUp. */
  quote: string | null;
  sourceKind: FactSourceKind;
  /** URL de la fuente, o `null` en datos internos. */
  sourceUrl: string | null;
  /** Nombre legible de la fuente («Sitio oficial», «Merco Talento 2025»…). */
  sourceLabel: string;
  /** Fecha de publicación (AAAA-MM-DD) si la fuente la da. */
  publishedOn: string | null;
  /** Sólo en datos del decisor: qué tipo de dato es (ver `CONTACT_FACT_CATEGORY_LABELS`). */
  category?: ContactFactCategory;
  /** Dato del vendedor sobre UN decisor: sólo lo usan las preparaciones de esa persona. */
  contactId?: string | null;
}

/**
 * Qué tipo de dato del decisor (dueña 18-10, con lo que recomiendan los estudios de
 * prospección: llegó hace poco al cargo pesa más que todo, luego su voz pública).
 */
export type ContactFactCategory = 'new_in_role' | 'previous_company' | 'public_voice' | 'scope' | 'team_hiring' | 'award';

export const CONTACT_FACT_CATEGORIES: readonly ContactFactCategory[] = [
  'new_in_role',
  'public_voice',
  'scope',
  'previous_company',
  'team_hiring',
  'award',
];

export const CONTACT_FACT_CATEGORY_LABELS: Readonly<Record<ContactFactCategory, string>> = {
  new_in_role: 'Nuevo en el cargo',
  public_voice: 'Lo que dice en público',
  scope: 'De qué es responsable',
  previous_company: 'Dónde trabajó antes',
  team_hiring: 'Contrata en su equipo',
  award: 'Reconocimiento',
};

/** Lo que la investigación del decisor deja para el vendedor (además de los datos). */
export interface ContactInsight {
  /** El mejor gancho para abrir, en una frase (o `null` si no hay uno bueno). */
  hook: string | null;
  /** Prioridades probables del cargo: HIPÓTESIS, no hechos. */
  priorities: string[];
  /** Lo que no se pudo confirmar (si lleva el presupuesto, a quién reporta…). */
  unknowns: string[];
  /** ¿Las fuentes muestran que lleva la formación o el talento? */
  leadsTraining: 'yes' | 'no' | 'unknown';
}

export interface ResearchHypothesis {
  /** Qué dolor o necesidad podría tener, escrito como hipótesis. */
  text: string;
  /** Producto UBITS que conecta (clave de la biblioteca), o `null`. */
  productKey: string | null;
  /** Hechos que la sostienen. */
  factRefs: string[];
}

export type ResearchBriefStatus = 'running' | 'sufficient' | 'partial' | 'failed';

/** Etapas visibles mientras investiga (avance en vivo). */
export type ResearchProgressStage =
  | 'reading_sellup'
  | 'reading_site'
  | 'reading_news'
  | 'extracting'
  | 'writing'
  | 'done';

export const RESEARCH_PROGRESS_LABELS: Readonly<Record<ResearchProgressStage, string>> = {
  reading_sellup: 'Revisando lo que SellUp y HubSpot ya saben',
  reading_site: 'Leyendo el sitio oficial',
  reading_news: 'Buscando noticias del último año',
  extracting: 'Verificando cada dato contra su fuente',
  writing: 'Escribiendo la preparación de la llamada',
  done: 'Listo',
};

export interface ResearchSource {
  url: string;
  label: string;
  kind: FactSourceKind;
}

export interface ResearchBrief {
  id: string;
  accountId: string;
  status: ResearchBriefStatus;
  progressStage: ResearchProgressStage | null;
  summary: string | null;
  facts: ResearchFact[];
  hypotheses: ResearchHypothesis[];
  gaps: string[];
  sources: ResearchSource[];
  rejectedFacts: number;
  costUsd: number;
  model: string | null;
  createdAt: string;
  completedAt: string | null;
  expiresAt: string | null;
  errorCode: string | null;
}

// ── Paquete de primera llamada ───────────────────────────────────────────────

export type FirstCallChannel = 'call' | 'whatsapp' | 'email' | 'linkedin';

export const FIRST_CALL_CHANNELS: readonly FirstCallChannel[] = ['call', 'whatsapp', 'email', 'linkedin'];

export const FIRST_CALL_CHANNEL_LABELS: Readonly<Record<FirstCallChannel, string>> = {
  call: 'Llamada',
  whatsapp: 'WhatsApp',
  email: 'Correo',
  linkedin: 'LinkedIn',
};

export type FirstCallGoal = 'book_meeting' | 'open_conversation' | 'validate_owner';

export const FIRST_CALL_GOALS: readonly FirstCallGoal[] = ['book_meeting', 'open_conversation', 'validate_owner'];

export const FIRST_CALL_GOAL_LABELS: Readonly<Record<FirstCallGoal, string>> = {
  book_meeting: 'Conseguir una reunión',
  open_conversation: 'Abrir la conversación',
  validate_owner: 'Saber quién decide',
};

/** Los objetivos en el orden de la conversación (reunión, conversación, quién decide), sin repetir. */
export function orderGoals(goals: readonly FirstCallGoal[]): FirstCallGoal[] {
  const chosen = new Set(goals);
  const ordered = FIRST_CALL_GOALS.filter((g) => chosen.has(g));
  return ordered.length > 0 ? ordered : ['book_meeting'];
}

/** «Conseguir una reunión · Saber quién decide». */
export function goalsLabel(goals: readonly FirstCallGoal[]): string {
  return orderGoals(goals).map((g) => FIRST_CALL_GOAL_LABELS[g]).join(' · ');
}

export interface PackTextWithRefs {
  text: string;
  factRefs: string[];
}

export interface PackObjection {
  objection: string;
  response: string;
  /** Clave de la objeción en la biblioteca, si la respuesta sale de ahí. */
  libraryKey: string | null;
}

/**
 * Otra versión con otro enfoque: el mensaje del canal o, en la llamada, el guion
 * completo (`text`) y el mensaje de voz si no contesta (`voicemail`).
 */
export interface ApproachVariant {
  approach: FirstContactApproach;
  text: string;
  factRefs: string[];
  voicemail?: string;
}

/** Idiomas del país distintos del español (Brasil y Estados Unidos). */
export type LocalLanguage = 'pt-BR' | 'en-US';

/** La preparación en el idioma del país: sólo lo que se dice o se envía al cliente. */
export interface LocalPackVersion {
  language: LocalLanguage;
  callScript: string;
  shortMessage: string;
  variants: Array<{ approach: FirstContactApproach; text: string; voicemail?: string }>;
  meetingAsk?: string;
  ifNo?: string;
  confirmation?: string;
  /** En el mismo orden que en español; un texto vacío se muestra en español. */
  questions: string[];
  objections: Array<{ objection: string; response: string }>;
}

export interface FirstCallPackContent {
  /** Producto de UBITS que el redactor eligió para este decisor (clave de la biblioteca). */
  productKey?: string | null;
  /** Enfoque de la versión principal y por qué se eligió. */
  approach?: FirstContactApproach | null;
  approachReason?: string | null;
  /** Versiones con los otros enfoques pedidos (el vendedor elige cuál usar). */
  variants?: ApproachVariant[];
  /** Cómo pedir la reunión: dos horarios concretos y lo que se lleva. */
  meetingAsk?: string;
  /** Si dice que no: el próximo paso con fecha, la referencia o el permiso. */
  ifNo?: string;
  /** El mensaje para confirmar la reunión apenas se agenda. */
  confirmation?: string;
  /** La investigación del decisor: gancho, prioridades probables y lo que no se confirmó. */
  contactInsight?: ContactInsight;
  /**
   * Lo verificado del decisor en SU investigación, con la fecha en que se investigó: es lo
   * único que se reutiliza los días siguientes (nunca los datos de la ficha de la empresa).
   */
  contactResearch?: { facts: ResearchFact[]; researchedAt: string };
  /** Brasil y EE. UU.: lo mismo adaptado al portugués o al inglés (la versión en español es la principal). */
  localVersion?: LocalPackVersion;
  reasonToCall: PackTextWithRefs;
  angle: string;
  callScript: PackTextWithRefs;
  shortMessage: PackTextWithRefs;
  questions: string[];
  objections: PackObjection[];
  nextStep: string;
  cautions: string[];
}

export type FirstCallPackStatus = 'draft' | 'needs_review' | 'used' | 'discarded' | 'failed';

export interface FirstCallPack {
  id: string;
  accountId: string;
  briefId: string | null;
  contactId: string | null;
  targetName: string | null;
  targetTitle: string | null;
  channel: FirstCallChannel;
  /** El primero de `goals` (lo que se buscaba ante todo). */
  goal: FirstCallGoal;
  /** Todos los objetivos pedidos, en orden. */
  goals: FirstCallGoal[];
  productFocus: string | null;
  content: FirstCallPackContent | null;
  /** Los hechos con los que se escribió: sus IDs son los que cita el texto. */
  facts: ResearchFact[];
  status: FirstCallPackStatus;
  verifierIssues: string[];
  editedScript: string | null;
  regenerationReason: string | null;
  costUsd: number;
  model: string | null;
  createdAt: string;
  /** Quién la preparó (LLAMATON-2: «De X» si era del responsable anterior). */
  createdBy?: string | null;
  usedAt: string | null;
  discardedAt: string | null;
  /** Qué pasó al usarla (lo marca el vendedor). */
  outcome: { result: FirstContactOutcome; at: string; /** La versión (enfoque) que usó. */ approach?: FirstContactApproach | null } | null;
}

/** Topes de una corrida: cada decisor es una llamada al redactor. */
export const MAX_CONTACTS_PER_RUN = 5;

/**
 * Lo que pide el vendedor al preparar el primer contacto. Cascada:
 *  1. una investigación por empresa (se reutiliza 30 días);
 *  2. un ángulo por decisor (una llamada al redactor por decisor);
 *  3. dentro de esa llamada, un mensaje por canal elegido.
 * Cada decisor × canal queda como una preparación propia.
 */
export interface FirstCallRequest {
  accountId: string;
  /** Decisores elegidos; vacío = sin decisor (el guion pide averiguar quién decide). */
  contactIds: string[];
  /** Canales elegidos (al menos uno). */
  channels: FirstCallChannel[];
  /** Objetivos (uno o varios), en el orden de la conversación. */
  goals: FirstCallGoal[];
  /** Productos de UBITS en los que enfocarse; vacío = el que mejor conecte. */
  productKeys: string[];
  /** Enfoques para abrir (hasta 3); vacío = el que recomiende el agente. */
  approaches: FirstContactApproach[];
  /** Quién refirió el contacto, tal como lo escribe el vendedor (sólo con el enfoque «Por referencia»). */
  referralNote: string | null;
  /** true = investigar de nuevo aunque haya una ficha vigente. */
  refreshResearch: boolean;
  /** Paquete que se regenera, y por qué. */
  regenerateFromPackId: string | null;
  regenerationReason: string | null;
}
