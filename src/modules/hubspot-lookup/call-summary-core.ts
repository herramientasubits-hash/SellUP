/**
 * «Resumir con IA» una llamada de HubSpot (pedido de la dueña 04-12: «hacer un resumen de la
 * reunión … aquí en SellUp»). Lógica pura: arma el pedido a Claude y lee su respuesta.
 * Se genera sólo cuando alguien lo pide (decisión de la dueña 04-12) y se guarda.
 */

import type { AnthropicContentBlock, AnthropicRequestBody } from '@/server/agents/prospecting-toolkit/claude-classifier/anthropic-messages-client';

export const CALL_SUMMARY_OPERATION_KEY = 'call_summary';
export const CALL_SUMMARY_AGENT_KEY = 'accounts';
export const CALL_SUMMARY_AGENT_STEP = 'resumir_llamada';
export const CALL_SUMMARY_TOOL = 'guardar_resumen';

/** Lo más que se manda de la transcripción (≈ 1 h de llamada); el resto se corta. */
export const CALL_SUMMARY_MAX_TRANSCRIPT_CHARS = 60_000;
const CALL_SUMMARY_MAX_TOKENS = 1_500;
const MAX_ITEMS = 6;
const MAX_ITEM_CHARS = 300;
const MAX_OVERVIEW_CHARS = 1_200;

export interface CallSummary {
  /** De qué se habló, en 2–4 frases. */
  overview: string;
  keyPoints: string[];
  nextSteps: string[];
  objections: string[];
}

export interface StoredCallSummary {
  summary: CallSummary;
  model: string | null;
  generatedAt: string;
}

export type CallSummaryResult =
  | { status: 'ok'; stored: StoredCallSummary; cached: boolean }
  /** Todavía nadie la resumió (sólo al leer). */
  | { status: 'not_generated' }
  /** Sin transcripción no hay qué resumir. */
  | { status: 'no_transcript' }
  | { status: 'missing_scope' }
  | { status: 'no_budget' }
  | { status: 'unavailable' };

const SYSTEM_PROMPT = `Eres analista comercial de UBITS (plataforma de formación corporativa). Recibes la transcripción de una llamada o reunión de un vendedor con una empresa.
Resume en español, claro y breve, sólo con lo que se dijo en la transcripción (no inventes):
- overview: de qué se habló y cómo quedó, en 2 a 4 frases.
- keyPoints: lo importante que dijo el cliente (necesidades, contexto, tamaño, herramientas actuales, decisores).
- nextSteps: compromisos y próximos pasos acordados, con quién y cuándo si se dijo.
- objections: dudas, objeciones o frenos del cliente.
Cada lista con a lo sumo ${MAX_ITEMS} elementos cortos; una lista vacía si no hubo nada. Llama a la herramienta ${CALL_SUMMARY_TOOL}.`;

const SUMMARY_SCHEMA = {
  type: 'object',
  properties: {
    overview: { type: 'string' },
    keyPoints: { type: 'array', items: { type: 'string' } },
    nextSteps: { type: 'array', items: { type: 'string' } },
    objections: { type: 'array', items: { type: 'string' } },
  },
  required: ['overview', 'keyPoints', 'nextSteps', 'objections'],
};

/** El pedido a Claude: la transcripción («Nombre: texto») y la herramienta que devuelve el resumen. */
export function buildCallSummaryRequest(model: string, transcriptText: string): AnthropicRequestBody {
  const text =
    transcriptText.length > CALL_SUMMARY_MAX_TRANSCRIPT_CHARS
      ? `${transcriptText.slice(0, CALL_SUMMARY_MAX_TRANSCRIPT_CHARS)}\n[… transcripción recortada]`
      : transcriptText;
  return {
    model,
    max_tokens: CALL_SUMMARY_MAX_TOKENS,
    system: SYSTEM_PROMPT,
    tools: [{ name: CALL_SUMMARY_TOOL, description: 'Guarda el resumen de la llamada.', input_schema: SUMMARY_SCHEMA }],
    tool_choice: { type: 'tool', name: CALL_SUMMARY_TOOL },
    messages: [{ role: 'user', content: `Transcripción:\n${text}` }],
  };
}

function cleanText(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null;
  const v = value.replace(/\s+/g, ' ').trim();
  if (!v) return null;
  return v.length > max ? `${v.slice(0, max - 1)}…` : v;
}

function cleanList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((item) => cleanText(item, MAX_ITEM_CHARS))
    .filter((item): item is string => item !== null)
    .slice(0, MAX_ITEMS);
}

/** Lee el resumen de la respuesta de Claude (`null` si no vino o vino vacío). */
export function parseCallSummary(content: readonly AnthropicContentBlock[]): CallSummary | null {
  const block = content.find((b) => b.type === 'tool_use' && b.name === CALL_SUMMARY_TOOL);
  return normalizeCallSummary(block?.input);
}

/** Valida un resumen (de Claude o guardado); `null` si no tiene ni la frase general. */
export function normalizeCallSummary(raw: unknown): CallSummary | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const overview = cleanText(r.overview, MAX_OVERVIEW_CHARS);
  if (!overview) return null;
  return { overview, keyPoints: cleanList(r.keyPoints), nextSteps: cleanList(r.nextSteps), objections: cleanList(r.objections) };
}

/** Un resumen guardado en el registro de gasto (`metadata.call_summary`), o `null` si no sirve. */
export function storedSummaryFromLog(row: { metadata?: unknown; model?: unknown; created_at?: unknown } | null): StoredCallSummary | null {
  if (!row) return null;
  const metadata = row.metadata && typeof row.metadata === 'object' ? (row.metadata as Record<string, unknown>) : {};
  const summary = normalizeCallSummary(metadata.call_summary);
  if (!summary || typeof row.created_at !== 'string') return null;
  return { summary, model: typeof row.model === 'string' ? row.model : null, generatedAt: row.created_at };
}
