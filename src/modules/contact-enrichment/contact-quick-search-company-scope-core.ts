// Agente 2A — Empresa de la búsqueda puntual cuando cae en la empresa de OTRA persona. Núcleo puro.
// AGENT2A-QUICK-SEARCH-COMPANY-IN-SCOPE (dueña 02-12, caso British American Tobacco).
//
// Qué pasaba: una empresa puede estar duplicada por país (en HubSpot y en SellUp: «British
// American Tobacco» México y «BRITISH AMERICAN TOBACCO» Colombia). Si la empresa elegida por
// `resolveQuickSearchCompany` ya tiene cuenta en SellUp y esa cuenta es de otro equipo, crear la
// solicitud falla por alcance y el usuario sólo veía «no pudimos guardarla».
//
// Qué hace:
//   - la cuenta de SellUp que le tocaría (la misma que buscará la solicitud: por id de SellUp,
//     por id de HubSpot o por dominio) está en su alcance, o no hay cuenta ⇒ sin cambios;
//   - es de otra persona y el usuario tiene UNA sola empresa en su alcance con el mismo nombre
//     o dominio ⇒ esa (p. ej. su BAT Colombia);
//   - si no ⇒ «Sin empresa asociada», con el nombre y el país de la empresa bloqueada para
//     explicarlo; el usuario la elige con «Reasignar empresa».
//
// Nunca crea ni reasigna cuentas, ni toca HubSpot.

import { normalizeDomain } from '@/server/agents/contact-enrichment-toolkit/company-consistency-checker';
import type { SellUpAccountMatch } from '@/server/agents/contact-enrichment-toolkit/types';
import { normalizeCompanyNameKey } from './contact-quick-search-company-core';
import type { CompanyCandidate } from './types';

/** La cuenta de SellUp que tomaría la solicitud para la empresa elegida. */
export interface LinkedSellUpAccount {
  id: string;
  name: string;
  domain: string | null;
  country: string | null;
}

/** La empresa que no se usó porque es de otra persona. */
export interface OutOfScopeCompany {
  accountId: string;
  name: string;
  country: string | null;
}

export type QuickSearchCompanyScopeOutcome =
  | { status: 'kept'; company: CompanyCandidate | null }
  | { status: 'swapped'; company: CompanyCandidate; outOfScope: OutOfScopeCompany }
  | { status: 'unassigned'; outOfScope: OutOfScopeCompany; siblingsInScope: number };

export interface QuickSearchCompanyScopeDeps {
  findLinkedAccount: (company: CompanyCandidate) => Promise<LinkedSellUpAccount | null>;
  canActOnAccount: (accountId: string) => Promise<boolean>;
  /** Búsqueda parcial por nombre (ilike): aquí sólo cuenta la coincidencia exacta. */
  searchSellUpByName: (name: string) => Promise<SellUpAccountMatch[]>;
  toSellUpCandidate: (match: SellUpAccountMatch) => CompanyCandidate;
}

function sameCompany(
  match: SellUpAccountMatch,
  nameKeys: ReadonlySet<string>,
  domains: ReadonlySet<string>,
): boolean {
  const key = normalizeCompanyNameKey(match.name);
  if (key && nameKeys.has(key)) return true;
  const domain = normalizeDomain(match.domain);
  return Boolean(domain && domains.has(domain));
}

function collect(values: ReadonlyArray<string | null>): Set<string> {
  return new Set(values.filter((value): value is string => Boolean(value)));
}

export async function keepQuickSearchCompanyInScope(
  company: CompanyCandidate | null,
  deps: QuickSearchCompanyScopeDeps,
): Promise<QuickSearchCompanyScopeOutcome> {
  if (!company) return { status: 'kept', company };
  const linked = await deps.findLinkedAccount(company);
  if (!linked || (await deps.canActOnAccount(linked.id))) return { status: 'kept', company };

  const outOfScope: OutOfScopeCompany = {
    accountId: linked.id,
    name: linked.name || company.name,
    country: linked.country ?? company.country ?? null,
  };
  const nameKeys = collect([normalizeCompanyNameKey(company.name), normalizeCompanyNameKey(linked.name)]);
  const domains = collect([normalizeDomain(company.domain), normalizeDomain(linked.domain)]);
  const names = [...new Set([company.name, linked.name].map((name) => name?.trim()).filter(Boolean))] as string[];

  const seen = new Set<string>([linked.id]);
  const siblings: SellUpAccountMatch[] = [];
  for (const name of names) {
    const rows = await deps.searchSellUpByName(name).catch(() => [] as SellUpAccountMatch[]);
    for (const row of rows) {
      if (seen.has(row.id) || !sameCompany(row, nameKeys, domains)) continue;
      seen.add(row.id);
      if (await deps.canActOnAccount(row.id)) siblings.push(row);
    }
  }

  if (siblings.length === 1) {
    return { status: 'swapped', company: deps.toSellUpCandidate(siblings[0]), outOfScope };
  }
  return { status: 'unassigned', outOfScope, siblingsInScope: siblings.length };
}

/** Lo que se le dice al usuario en el chat (y queda en el candidato). */
export function describeQuickSearchCompanyScope(outcome: QuickSearchCompanyScopeOutcome): string | null {
  if (outcome.status === 'kept') return null;
  const where = outcome.outOfScope.country
    ? `${outcome.outOfScope.name} (${outcome.outOfScope.country})`
    : outcome.outOfScope.name;
  if (outcome.status === 'swapped') {
    const mine = outcome.company.country ? `${outcome.company.name} (${outcome.company.country})` : outcome.company.name;
    return `En HubSpot está en ${where}, que es de otra persona. Lo dejamos en tu empresa ${mine}: revisa que sea la correcta antes de aprobar.`;
  }
  return `En HubSpot está en ${where}, que es de otra persona. Quedó «Sin empresa asociada»: elige la tuya con «Reasignar empresa».`;
}
