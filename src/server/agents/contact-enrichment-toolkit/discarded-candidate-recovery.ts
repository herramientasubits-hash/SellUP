// Agente 2A — descartado en una empresa que reaparece en otra: se recupera y se complementa
// (propuesta 01-12, sección 6.6; decisiones de Bryan del 02-12).
//
// Reglas:
//   - Un descarte vale SOLO para la empresa donde se hizo (6.5). En otra empresa la persona sale
//     normal y se crea un candidato NUEVO; el descartado queda intacto.
//   - Datos que chocan (cargo, área, rango, empresa, dominio, correo principal, LinkedIn): manda
//     el resultado de búsqueda MÁS RECIENTE.
//   - Datos que faltan en el nuevo y el descartado tiene: se añaden (LinkedIn, correo ya
//     revelado, IDs de proveedor).
//   - Varios valores (teléfonos, correos adicionales): se suman sin repetir.
//   - Correo anterior: queda como PRINCIPAL en la nueva empresa sólo si su dominio es EXACTAMENTE
//     uno de los de esa empresa (sin subdominios ni parecidos); si no, queda SECUNDARIO y no
//     cuenta como coincidencia.
//
// Puro: sin red.

import { normalizeDomain } from './company-consistency-checker';

export interface RecoverableCandidateData {
  id?: string | null;
  title?: string | null;
  department?: string | null;
  seniority?: string | null;
  linkedin_url?: string | null;
  email?: string | null;
  phone?: string | null;
  /** Teléfonos adicionales conocidos (además de `phone`). */
  phones?: readonly string[] | null;
  /** Correos adicionales conocidos (además de `email`). */
  secondary_emails?: readonly string[] | null;
  source_contact_id?: string | null;
  apollo_person_id?: string | null;
}

export interface PreviousDiscardedCandidate extends RecoverableCandidateData {
  id: string;
  account_id: string | null;
  account_name: string | null;
  discarded_at: string | null;
}

export type RecoveredField =
  | 'title'
  | 'department'
  | 'seniority'
  | 'linkedin_url'
  | 'email'
  | 'phone'
  | 'phones'
  | 'secondary_emails'
  | 'source_contact_id'
  | 'apollo_person_id';

export interface MergedRecoveredCandidate {
  title: string | null;
  department: string | null;
  seniority: string | null;
  linkedin_url: string | null;
  /** Correo principal: el de la búsqueda nueva, o el anterior SOLO si su dominio es de la empresa. */
  email: string | null;
  phone: string | null;
  phones: string[];
  secondary_emails: string[];
  source_contact_id: string | null;
  apollo_person_id: string | null;
  /** Qué datos salieron del registro anterior. */
  recovered_fields: RecoveredField[];
  /** El correo anterior quedó como secundario (dominio de otra empresa). */
  previous_email_secondary: string | null;
  /** Sin correo principal: se ofrece «Revelar correo». */
  needs_email_reveal: boolean;
}

function clean(value: string | null | undefined): string | null {
  if (typeof value !== 'string') return null;
  const t = value.trim();
  return t.length > 0 ? t : null;
}

function emailKey(value: string | null | undefined): string | null {
  const e = clean(value);
  return e ? e.toLowerCase() : null;
}

/**
 * Clave de perfil de LinkedIn: el `<nombre>` de `linkedin.com/in/<nombre>`, en minúsculas.
 * El mismo perfil llega como `http://www.`, `https://www.`, `https://` o sin esquema, con o sin
 * barra final o parámetros: todos dan la misma clave. Se compara EXACTO (nunca por prefijo:
 * `…/in/ana` no es `…/in/ana-maria`).
 */
export function linkedinProfileKey(value: string | null | undefined): string | null {
  const v = clean(value);
  if (!v) return null;
  const match = /linkedin\.com\/in\/([^/?#\s]+)/i.exec(v);
  if (!match) return null;
  let slug = match[1];
  try {
    slug = decodeURIComponent(slug);
  } catch {
    // Codificación rota: se usa tal cual.
  }
  slug = slug.trim().toLowerCase();
  return slug.length > 0 ? slug : null;
}

/**
 * Descartes cuyo motivo dice que el dato mismo es falso: no se recuperan en otra empresa.
 * Los motivos de la lista («Cargo no relevante», «No pertenece a la empresa», «Datos
 * insuficientes»…) son de ESA empresa y sí se recuperan; «Otro: Contacto no existe» no.
 */
const NON_RECOVERABLE_DISCARD_NOTE = /\bno\s+existe\b|\binexistente\b|\bperfil\s+falso\b|\bcontacto\s+falso\b/i;

export function isRecoverableDiscard(reviewNotes: string | null | undefined): boolean {
  const notes = clean(reviewNotes);
  if (!notes) return true;
  return !NON_RECOVERABLE_DISCARD_NOTE.test(notes.normalize('NFC'));
}

/** Clave de teléfono: sólo dígitos (con el `+` implícito), para no repetir el mismo número. */
export function phoneKey(value: string | null | undefined): string | null {
  const v = clean(value);
  if (!v) return null;
  const digits = v.replace(/\D+/g, '');
  return digits.length >= 6 ? digits : null;
}

export function emailDomainOf(email: string | null | undefined): string | null {
  const e = emailKey(email);
  if (!e || !e.includes('@')) return null;
  return normalizeDomain(e.split('@').pop() ?? null);
}

/** Coincidencia EXACTA del dominio del correo con uno de los dominios de la empresa. */
export function emailBelongsToCompany(email: string | null | undefined, domains: readonly string[]): boolean {
  const domain = emailDomainOf(email);
  return !!domain && domains.includes(domain);
}

function pick<K extends RecoveredField>(
  field: K,
  fresh: string | null | undefined,
  previous: string | null | undefined,
  recovered: RecoveredField[],
): string | null {
  const f = clean(fresh);
  if (f) return f;
  const p = clean(previous);
  if (p) recovered.push(field);
  return p;
}

export function mergeRecoveredCandidate(input: {
  fresh: RecoverableCandidateData;
  previous: RecoverableCandidateData;
  /** Dominios de la empresa NUEVA. */
  domains: readonly string[];
}): MergedRecoveredCandidate {
  const { fresh, previous, domains } = input;
  const recovered: RecoveredField[] = [];

  const title = pick('title', fresh.title, previous.title, recovered);
  const department = pick('department', fresh.department, previous.department, recovered);
  const seniority = pick('seniority', fresh.seniority, previous.seniority, recovered);
  const linkedin_url = pick('linkedin_url', fresh.linkedin_url, previous.linkedin_url, recovered);
  const source_contact_id = pick('source_contact_id', fresh.source_contact_id, previous.source_contact_id, recovered);
  const apollo_person_id = pick('apollo_person_id', fresh.apollo_person_id, previous.apollo_person_id, recovered);

  // Correo: manda el de la búsqueda reciente. El anterior es principal sólo si es de la empresa.
  const freshEmail = clean(fresh.email);
  const previousEmail = clean(previous.email);
  let email: string | null = freshEmail;
  let previousEmailSecondary: string | null = null;
  if (!email && previousEmail) {
    if (emailBelongsToCompany(previousEmail, domains)) {
      email = previousEmail;
      recovered.push('email');
    } else {
      previousEmailSecondary = previousEmail;
    }
  } else if (email && previousEmail && emailKey(previousEmail) !== emailKey(email)) {
    previousEmailSecondary = previousEmail;
  }

  const secondarySeen = new Set<string>();
  const secondary_emails: string[] = [];
  const primaryKey = emailKey(email);
  for (const candidate of [
    ...(fresh.secondary_emails ?? []),
    previousEmailSecondary,
    ...(previous.secondary_emails ?? []),
  ]) {
    const key = emailKey(candidate);
    if (!key || key === primaryKey || secondarySeen.has(key)) continue;
    secondarySeen.add(key);
    secondary_emails.push(clean(candidate) as string);
  }
  if (secondary_emails.length > (fresh.secondary_emails?.length ?? 0)) recovered.push('secondary_emails');

  // Teléfonos: se suman sin repetir (normalizados). El principal es el nuevo si lo hay.
  const phoneSeen = new Set<string>();
  const phones: string[] = [];
  const pushPhone = (value: string | null | undefined) => {
    const key = phoneKey(value);
    if (!key || phoneSeen.has(key)) return;
    phoneSeen.add(key);
    phones.push(clean(value) as string);
  };
  pushPhone(fresh.phone);
  for (const p of fresh.phones ?? []) pushPhone(p);
  const freshPhoneCount = phones.length;
  pushPhone(previous.phone);
  for (const p of previous.phones ?? []) pushPhone(p);
  if (phones.length > freshPhoneCount) recovered.push(freshPhoneCount === 0 ? 'phone' : 'phones');
  const phone = phones[0] ?? null;

  return {
    title,
    department,
    seniority,
    linkedin_url,
    email,
    phone,
    phones,
    secondary_emails,
    source_contact_id,
    apollo_person_id,
    recovered_fields: recovered,
    previous_email_secondary: previousEmailSecondary,
    needs_email_reveal: !email,
  };
}

/** Lo que queda en `enrichment_metadata.recovered_from` para trazar y para el aviso de la ficha. */
export function recoveredFromMetadata(previous: PreviousDiscardedCandidate, merged: MergedRecoveredCandidate, nowIso: string) {
  return {
    candidate_id: previous.id,
    account_id: previous.account_id,
    account_name: previous.account_name,
    discarded_at: previous.discarded_at,
    recovered_at: nowIso,
    recovered_fields: merged.recovered_fields,
    previous_email_secondary: merged.previous_email_secondary,
    phones: merged.phones,
    secondary_emails: merged.secondary_emails,
    rule: 'discarded_elsewhere_recovered_v1',
  };
}

/**
 * Apollo (propuesta 01-12, 6.6 llevado a Apollo el 02-12) — antes de pagar `people/match`, si la
 * misma persona fue descartada en OTRA empresa:
 *   - su correo anterior es de ESTA empresa (dominio exacto) ⇒ se usa y NO se paga el match;
 *   - si no, el correo anterior queda como secundario y el match sigue como siempre.
 * Los teléfonos del descartado NO se copian (procedencia/privacidad de teléfonos: van por su RPC).
 * Puro: devuelve el contacto nuevo (sin mutar el de entrada) y la metadata a sumar.
 */
export interface ApolloRecoverableContact {
  title: string | null;
  department: string | null;
  seniority: string | null;
  linkedinUrl: string | null;
  email: string | null;
  sourceContactId: string | null;
}

export interface ApolloRecoveryOutcome {
  /** El correo anterior se usa como principal: no hace falta pagar `people/match`. */
  reuseEmail: boolean;
  email: string | null;
  linkedinUrl: string | null;
  /** Campos a sumar a `enrichmentMetadata` del candidato. */
  metadata: Record<string, unknown>;
  /** Campos que salieron del descartado (para `completed_fields`). */
  recoveredFields: RecoveredField[];
}

export function recoverApolloContactFromDiscarded(input: {
  contact: ApolloRecoverableContact;
  previous: PreviousDiscardedCandidate;
  domains: readonly string[];
  nowIso: string;
}): ApolloRecoveryOutcome {
  const { contact, previous, domains, nowIso } = input;
  const merged = mergeRecoveredCandidate({
    fresh: {
      title: contact.title,
      department: contact.department,
      seniority: contact.seniority,
      linkedin_url: contact.linkedinUrl,
      email: contact.email,
      apollo_person_id: contact.sourceContactId,
    },
    previous: { ...previous, phone: null, phones: [] },
    domains,
  });
  const reuseEmail = !clean(contact.email) && !!merged.email && emailBelongsToCompany(merged.email, domains);
  return {
    reuseEmail,
    email: merged.email,
    linkedinUrl: merged.linkedin_url,
    recoveredFields: merged.recovered_fields,
    metadata: {
      recovered_from: recoveredFromMetadata(previous, merged, nowIso),
      ...(merged.secondary_emails.length > 0 ? { secondary_emails: merged.secondary_emails } : {}),
      ...(reuseEmail ? { email_reused_from_previous: true } : {}),
    },
  };
}
