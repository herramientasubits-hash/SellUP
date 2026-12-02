// Agente 2A — reparto de las personas que devuelve Lusha Prospecting
// (propuesta 01-12: todos los dominios, LinkedIn y «Posibles contactos con otros dominios»).
//
// Antes: se filtraba por dominio EXACTO (uno solo) y sólo sobre las que quedaban se miraba el
// perfil; las de otro dominio se perdían aunque la búsqueda ya se había pagado.
//
// Ahora el filtro de perfil (cargo, área y rango; sin red ni costo) corre sobre TODAS:
//
//   | Dominio                     | Perfil   | Dónde termina                                         |
//   |-----------------------------|----------|-------------------------------------------------------|
//   | Está en `domains`           | Cumple   | «Por revisar» (se ordena por país y se revela al tope) |
//   | No está (pedido A, dominios)| Cumple   | «Posibles contactos con otros dominios», sin revelar  |
//   | No está (pedido B, LinkedIn)| Cumple   | «Por revisar» con la señal `possible_related_domain`  |
//   | Cualquiera                  | No cumple| Se descarta; sólo se anota su dominio para medir      |
//
// Sin dominios (búsqueda por nombre) se conserva la regla de siempre: pasa quien trae dominio.
//
// Puro: sin red.

import { normalizeDomain } from './company-consistency-checker';

export const POSSIBLE_RELATED_DOMAIN_SIGNAL = 'possible_related_domain';

export interface LushaPartitionContact {
  fqdn: string | null;
}

export interface LushaProspectingPartition<T> {
  /** Van a revelarse y a «Por revisar». */
  forReview: Array<{ contact: T; possibleRelatedDomain: boolean }>;
  /** «Posibles contactos con otros dominios»: perfil válido, otro dominio, sin revelar. */
  otherDomain: T[];
  counts: {
    raw: number;
    domain_consistent: number;
    role_relevant: number;
    other_domain_role_relevant: number;
    discarded_by_role: number;
  };
  /** Dominios de TODAS las personas descartadas por dominio (con o sin perfil). Sin datos personales. */
  discardedDomains: string[];
}

export function prospectingDomainStatus(
  fqdn: string | null | undefined,
  domains: readonly string[],
): 'match' | 'mismatch' | 'unknown' {
  const domain = normalizeDomain(fqdn ?? null);
  if (!domain) return 'unknown';
  if (domains.length === 0) return 'unknown';
  return domains.includes(domain) ? 'match' : 'mismatch';
}

export function partitionLushaProspectingContacts<T extends LushaPartitionContact>(input: {
  contacts: readonly T[];
  domains: readonly string[];
  /** Personas del pedido B (por la página de LinkedIn de la empresa). */
  viaLinkedin: boolean;
  isRoleRelevant: (contact: T) => boolean;
}): LushaProspectingPartition<T> {
  const forReview: LushaProspectingPartition<T>['forReview'] = [];
  const otherDomain: T[] = [];
  const discardedDomains = new Set<string>();
  let domainConsistent = 0;
  let roleRelevant = 0;
  let discardedByRole = 0;

  for (const contact of input.contacts) {
    const fqdn = normalizeDomain(contact.fqdn ?? null);
    const hasDomains = input.domains.length > 0;
    // Sin dominios de empresa: regla de siempre (pasa quien trae dominio).
    const inDomain = hasDomains ? !!fqdn && input.domains.includes(fqdn) : !!fqdn;
    if (inDomain) domainConsistent += 1;
    else if (fqdn && hasDomains) discardedDomains.add(fqdn);

    const role = input.isRoleRelevant(contact);
    if (!role) {
      discardedByRole += 1;
      continue;
    }
    if (inDomain) {
      roleRelevant += 1;
      forReview.push({ contact, possibleRelatedDomain: false });
      continue;
    }
    if (input.viaLinkedin) {
      // Pedido B: dominio desconocido + perfil válido → revisión con la señal.
      roleRelevant += 1;
      forReview.push({ contact, possibleRelatedDomain: true });
      continue;
    }
    if (fqdn && hasDomains) otherDomain.push(contact);
  }

  return {
    forReview,
    otherDomain,
    counts: {
      raw: input.contacts.length,
      domain_consistent: domainConsistent,
      role_relevant: roleRelevant,
      other_domain_role_relevant: otherDomain.length,
      discarded_by_role: discardedByRole,
    },
    discardedDomains: [...discardedDomains].sort(),
  };
}

/** ¿El correo es de la empresa? Coincidencia EXACTA con alguno de sus dominios. */
export function emailDomainConsistency(
  emailDomain: string | null | undefined,
  domains: readonly string[],
): { status: 'match' | 'mismatch' | 'unknown'; signals: string[] } {
  const domain = normalizeDomain(emailDomain ?? null);
  if (!domain) return { status: 'unknown', signals: ['no_email_domain'] };
  if (domains.length === 0) return { status: 'unknown', signals: ['expected_domain_unknown'] };
  if (domains.includes(domain)) {
    return {
      status: 'match',
      signals: [domain === domains[0] ? 'email_domain_matches_company_domain' : 'email_domain_matches_company_secondary_domain'],
    };
  }
  return { status: 'mismatch', signals: ['email_domain_differs_from_company_domain'] };
}

/**
 * Pedido B (LinkedIn) — ¿el correo revelado es de OTRA empresa?
 *
 * La página de LinkedIn de la empresa también trae a gente que ya se fue (QA 02-12, Hunter
 * Douglas: «Judith Pacheco» con correo `@amarilo.com`). El dominio que Lusha asocia a la persona
 * (`fqdn`, p. ej. `hunterdoglas.com.co`) sí puede ser un dominio relacionado de la empresa; un
 * correo que no es ni de la empresa ni de ese dominio es de otra empresa: no va a «Por revisar»,
 * va a «Posibles contactos con otros dominios» con el correo ya revelado.
 *
 * Sin correo, o con correo de la empresa o del dominio de Lusha: `false` (sigue a revisión).
 */
export function isLinkedinFallbackEmailFromOtherCompany(input: {
  emailDomain: string | null | undefined;
  companyDomains: readonly string[];
  lushaPersonDomain: string | null | undefined;
}): boolean {
  const email = normalizeDomain(input.emailDomain ?? null);
  if (!email) return false;
  if (input.companyDomains.includes(email)) return false;
  const lusha = normalizeDomain(input.lushaPersonDomain ?? null);
  if (lusha && lusha === email) return false;
  return true;
}
