// ============================================================
// Anuncio por Slack — núcleo puro (sin red ni base de datos).
// Un admin escribe dos textos: el del canal y el personal (con {nombre}).
// SellUp (el bot) los manda; esto arma y valida lo que se envía.
// ============================================================

/** Marcador del texto personal que se cambia por el primer nombre de cada persona. */
export const NAME_PLACEHOLDER = '{nombre}';

/** Slack acepta más, pero un anuncio más largo no se lee. */
export const ANNOUNCEMENT_MAX_CHARS = 3000;

/** Personas por llamada al servidor: cada una son 3 llamadas a Slack (~1 s). */
export const ANNOUNCEMENT_BATCH_SIZE = 8;

/** Canal #sell-up de UBITS, el que la dueña pidió para el anuncio (03-12). */
export const DEFAULT_ANNOUNCEMENT_CHANNEL_ID = 'C0BRL8VRLMC';

const CHANNEL_ID_PATTERN = /^[CG][A-Z0-9]{8,}$/;

export function isValidChannelId(value: string): boolean {
  return CHANNEL_ID_PATTERN.test(value.trim());
}

/** Primer nombre de la persona; si no hay nombre, un saludo neutro. */
export function firstNameOf(fullName: string | null | undefined): string {
  const first = (fullName ?? '').trim().split(/\s+/)[0] ?? '';
  return first.length > 0 ? first : 'equipo';
}

/** El texto personal con el nombre de la persona en cada {nombre}. */
export function personalize(template: string, fullName: string | null | undefined): string {
  return template.split(NAME_PLACEHOLDER).join(firstNameOf(fullName));
}

export type AnnouncementTextError = 'empty' | 'too_long';

export function validateAnnouncementText(text: string): AnnouncementTextError | null {
  const trimmed = text.trim();
  if (trimmed.length === 0) return 'empty';
  if (trimmed.length > ANNOUNCEMENT_MAX_CHARS) return 'too_long';
  return null;
}

/**
 * Huella del texto (FNV-1a de 32 bits). Con ella se sabe si a una persona ya le
 * llegó ESTE anuncio: el mismo texto no se manda dos veces a la misma persona;
 * si el admin lo cambia, es otro anuncio.
 */
export function announcementKey(text: string): string {
  let hash = 0x811c9dc5;
  const normalized = text.trim();
  for (let i = 0; i < normalized.length; i += 1) {
    hash ^= normalized.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return `anuncio-${(hash >>> 0).toString(16).padStart(8, '0')}`;
}

/** Parte la lista en lotes del tamaño indicado, sin tocar la original. */
export function chunk<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

export type AnnouncementDeliveryStatus = 'sent' | 'already_sent' | 'not_in_slack' | 'failed';

export const DELIVERY_STATUS_LABEL: Record<AnnouncementDeliveryStatus, string> = {
  sent: 'Enviado',
  already_sent: 'Ya lo tenía',
  not_in_slack: 'No está en Slack',
  failed: 'No se pudo enviar',
};

// ── Textos sugeridos (sólo texto, formato de Slack) ─────────────────────────

export const DEFAULT_CHANNEL_TEXT = [
  ':rocket: *Novedades de SellUp*',
  '',
  '*1. Búsqueda extendida de correos y teléfonos*',
  'Cuando Apollo y Lusha no encuentran el correo o el teléfono de un contacto, ahora SellUp puede buscarlo en fuentes adicionales de Apollo.',
  '• Se activa una vez: menú de SellUp (arriba a la izquierda) → «Búsqueda extendida» → «Activar».',
  '• En la ficha del contacto aparece «Búsqueda extendida de correo» o «de teléfono» debajo del dato que falta. Sólo busca cuando tú lo pides.',
  '• Tarda unos minutos; te avisamos en SellUp y por Slack. El dato llega como «Por revisar»: tú decides «Guardar» o «Descartar».',
  '• Usa créditos de Apollo de tu presupuesto: correo de 1 a 5 (normalmente 1), teléfono de 8 a 14.',
  '',
  '*2. Mis créditos*',
  'En el mismo menú de SellUp ves cuántos créditos llevas usados este mes en Apollo, Lusha y Claude, y cuándo se renuevan. Si se te acaban y tu regla lo permite, desde ahí mismo pides más.',
  '',
  '¿Dudas? Escríbele a SellUp aquí en Slack y te explica paso a paso. :raised_hands:',
].join('\n');

export const DEFAULT_PERSONAL_TEXT = [
  `Hola ${NAME_PLACEHOLDER} :wave:`,
  '',
  'Te cuento dos cosas nuevas en SellUp:',
  '',
  '*Búsqueda extendida* — si Apollo y Lusha no encontraron el correo o el teléfono de un contacto, ahora puedes buscarlo en fuentes adicionales de Apollo. Actívala una vez en el menú de SellUp (arriba a la izquierda) → «Búsqueda extendida» → «Activar», y luego úsala desde la ficha del contacto, debajo del dato que falta. Usa créditos de Apollo de tu presupuesto (correo de 1 a 5, teléfono de 8 a 14).',
  '',
  '*Mis créditos* — en ese mismo menú ves cuántos créditos llevas usados este mes y cuándo se renuevan.',
  '',
  'Si tienes dudas, respóndeme aquí y te ayudo. :raised_hands:',
].join('\n');
