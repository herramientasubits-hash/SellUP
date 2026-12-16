// ============================================================
// budgets — lo que se escribe al dar créditos (puro)
// ============================================================

export const MAX_CREDITS_PER_ACTION = 1_000_000;
const MAX_NOTE_LENGTH = 500;

/** Créditos válidos para una recarga, un aumento o una aprobación: entero positivo con tope sano. */
export function parseCreditAmount(value: number): number | null {
  if (!Number.isFinite(value)) return null;
  const rounded = Math.round(value);
  return rounded > 0 && rounded <= MAX_CREDITS_PER_ACTION ? rounded : null;
}

export function cleanCreditNote(note: string | null | undefined): string | null {
  const trimmed = (note ?? '').trim();
  return trimmed ? trimmed.slice(0, MAX_NOTE_LENGTH) : null;
}

export interface PersonCredits {
  userId: string;
  credits: number;
}

/** Una cantidad por persona, sin repetidos. `null` si algo no es válido. */
export function parsePersonCredits(entries: readonly PersonCredits[]): PersonCredits[] | null {
  if (!Array.isArray(entries) || entries.length === 0) return null;
  const seen = new Set<string>();
  const parsed: PersonCredits[] = [];
  for (const entry of entries) {
    const credits = parseCreditAmount(entry.credits);
    if (credits === null || typeof entry.userId !== 'string' || !entry.userId || seen.has(entry.userId)) return null;
    seen.add(entry.userId);
    parsed.push({ userId: entry.userId, credits });
  }
  return parsed;
}
