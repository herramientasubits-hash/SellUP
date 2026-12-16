// LLAMATON-1 — Textos de las corridas (puro, para la tabla de la pantalla Llamatón).

import { ENRICHMENT_FIELD_LABELS, type EnrichmentField } from '@/modules/accounts/hubspot-enrichment-request';
import type { LlamatonApplyResult } from './llamaton-apply';

/** Lo que le falta para quedar «Completa»: los 7 datos y un contacto con correo o teléfono. */
export function describeMissing(missing: readonly string[], contactsWithReach: number): string {
  const parts = missing.map((field) => ENRICHMENT_FIELD_LABELS[field as EnrichmentField] ?? field);
  if (contactsWithReach <= 0) parts.push('contacto con correo o teléfono');
  return parts.length === 0 ? 'Completa' : parts.join(', ');
}

export function describeApplyStatusTone(result: LlamatonApplyResult): LlamatonApplyResult['status'] {
  return result.status;
}

export function describeApplyStatus(result: LlamatonApplyResult): string {
  if (result.status === 'error') return `Falló: ${result.error ?? 'error'}`;
  if (result.status === 'gave_up') return `No se reintenta más: ${result.error ?? 'falló varios días'} · revisar a mano`;
  if (result.status === 'recent') return 'Ya la tomó otro llamatón';
  if (result.status === 'held') return result.accountId ? 'Enriquecida, en espera' : 'En espera (sin ficha)';
  const parts = [result.created ? 'Ficha creada' : 'Ficha existente'];
  if (result.restored) parts.push('volvió a la lista');
  if (result.hubspotStatus === 'written') parts.push('estado escrito en HubSpot');
  if (result.hubspotStatus === 'failed') parts.push('no se pudo escribir el estado en HubSpot');
  return parts.join(' · ');
}

export function describeApplyOwner(result: LlamatonApplyResult): string {
  const owner = result.owner;
  if (owner.action === 'assign') return `Asignada a ${owner.toName}`;
  if (owner.action === 'keep') return `Sigue con ${owner.name}`;
  if (owner.action === 'reassign') return `De ${owner.fromName ?? 'otra persona'} a ${owner.toName}`;
  return 'Sin responsable';
}

export function describeApplyContact(result: LlamatonApplyResult): string {
  switch (result.contactSearch) {
    case 'not_needed':
      return 'Ya tenía contacto';
    case 'pending_owner':
      return 'Espera responsable';
    case 'off':
      return 'Búsqueda apagada';
    case 'searched':
      return `${result.candidates} por revisar`;
    case 'no_results':
      return 'Apollo no encontró';
    default:
      return 'Falló la búsqueda';
  }
}
