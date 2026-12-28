// Agente 2A — Orden de las personas de Apollo antes de recortar a 10 y completar.
// AGENT2A-APOLLO-PEOPLE-PRIORITY-1 (feedback 30-11, Levi's México)
//
// Apollo devolvió 30 personas (país, cualquier país, dirección) y SellUp se quedaba con
// las 10 primeras en el orden de llegada: las del país llenaban el cupo y los directores
// regionales («Sr. Director Human Resources Latin America») nunca entraban.
//
// Orden (estable, nunca descarta):
//   1. revisables antes que no revisables (como siempre);
//   2. locales antes que de fuera: vienen del intento filtrado por país, su país es el
//      buscado o su cargo nombra la región/país (Latam, Latin America, México…);
//   3. más senior primero (mismo criterio que Lusha: contact-seniority-ranking).
//
// Puro: no llama a ningún proveedor ni cambia cuántas personas se usan.

import type { ApolloPerson } from '@/server/integrations/apollo-client';
import { seniorityRank } from './contact-seniority-ranking';

export interface ApolloPersonEntry {
  person: ApolloPerson;
  /** La persona llegó por un intento filtrado por país (`person_locations`). */
  fromLocationAttempt: boolean;
}

/** El país buscado, o varios (28-12); como los nombra Apollo. */
export type ApolloLocations = string | readonly string[] | null;

function normalize(value: string | null | undefined): string {
  return (value ?? '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .trim();
}

const REGION_PATTERN =
  /\b(latam|lac|latin ?america|latinoamerica|america latina|hispanoamerica|south america|sudamerica|suramerica|central america|centroamerica|centro america)\b/;

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** True si la persona pertenece al país buscado o a su región. */
export function isLocalToSearch(entry: ApolloPersonEntry, apolloLocation: ApolloLocations): boolean {
  if (entry.fromLocationAttempt) return true;
  return isLocalProfile(entry.person, apolloLocation);
}

export interface LocalityProfile {
  country?: string | null;
  title?: string | null;
  headline?: string | null;
}

/** True si el país del perfil es el buscado o su cargo nombra la región/el país. */
export function isLocalProfile(profile: LocalityProfile, apolloLocation: ApolloLocations): boolean {
  const locations = (typeof apolloLocation === 'string' ? [apolloLocation] : apolloLocation ?? [])
    .map((location) => normalize(location))
    .filter(Boolean);
  if (locations.includes(normalize(profile.country))) return true;
  const roleText = normalize([profile.title, profile.headline].filter(Boolean).join(' '));
  if (!roleText) return false;
  if (REGION_PATTERN.test(roleText)) return true;
  return locations.some((location) => new RegExp(`\\b${escapeRegExp(location)}\\b`).test(roleText));
}

/** Copia ordenada: revisables → locales → más senior → orden original. */
export function prioritizeApolloPeople(
  entries: readonly ApolloPersonEntry[],
  apolloLocation: ApolloLocations,
  isReviewable: (person: ApolloPerson) => boolean,
): ApolloPerson[] {
  return entries
    .map((entry, index) => ({
      person: entry.person,
      index,
      reviewable: isReviewable(entry.person) ? 0 : 1,
      local: isLocalToSearch(entry, apolloLocation) ? 0 : 1,
      rank: seniorityRank(entry.person.seniority, entry.person.title),
    }))
    .sort(
      (a, b) => a.reviewable - b.reviewable || a.local - b.local || a.rank - b.rank || a.index - b.index,
    )
    .map((entry) => entry.person);
}
