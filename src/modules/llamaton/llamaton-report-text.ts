// LLAMATON-1 — Textos del reporte del ensayo (puro, para la tabla de la pantalla Llamatón).

import { ENRICHMENT_FIELD_LABELS, type EnrichmentField } from '@/modules/accounts/hubspot-enrichment-request';
import type { LlamatonHubSpotFailure } from './llamaton-hubspot.server';
import type { LlamatonCompanyPlan } from './llamaton-plan';
import type { LlamatonApplyResult } from './llamaton-apply';

export function describeAccountAction(plan: LlamatonCompanyPlan): string {
  if (plan.account.action === 'create') return 'Se crea en SellUp';
  const how = plan.account.matchedBy === 'hubspot_id' ? 'vinculada a HubSpot' : 'encontrada por dominio';
  return plan.account.linkHubSpotId ? `Ya existe (${how}, se vincula)` : `Ya existe (${how})`;
}

export function describeOwnerAction(plan: LlamatonCompanyPlan): string {
  switch (plan.owner.action) {
    case 'assign':
      return `Se asigna a ${plan.owner.toName}`;
    case 'keep':
      return `Sigue con ${plan.owner.name}`;
    case 'reassign':
      return `Pasa de ${plan.owner.fromName ?? 'otra persona'} a ${plan.owner.toName}`;
    case 'none':
      return plan.outcome === 'pending_user'
        ? `Espera usuario de ${plan.hubspotOwnerName ?? 'su dueño en HubSpot'}`
        : 'Espera dueño en HubSpot';
  }
}

export function describeRestore(plan: LlamatonCompanyPlan): string | null {
  if (plan.restore) {
    const parts: string[] = [];
    if (plan.restore.archivedAt) parts.push('archivada');
    if (plan.restore.salesStatus) parts.push(`estado «${plan.restore.salesStatus}»`);
    return `Vuelve a la lista (estaba ${parts.join(' y ')})`;
  }
  if (plan.previouslyDiscarded) {
    const who = plan.previouslyDiscarded.searchOwnerName ? ` en una búsqueda de ${plan.previouslyDiscarded.searchOwnerName}` : '';
    return `Estaba descartada${who}`;
  }
  return null;
}

/** Lo que le falta para quedar «Completa»: los 7 datos y un contacto con correo o teléfono. */
export function describeMissing(missing: readonly string[], contactsWithReach: number): string {
  const parts = missing.map((field) => ENRICHMENT_FIELD_LABELS[field as EnrichmentField] ?? field);
  if (contactsWithReach <= 0) parts.push('contacto con correo o teléfono');
  return parts.length === 0 ? 'Completa' : parts.join(', ');
}

export function describeMissingFields(plan: LlamatonCompanyPlan): string {
  return describeMissing(plan.missingFields, plan.contacts.withReach);
}

export function describeContacts(plan: LlamatonCompanyPlan): string {
  const { withReach, willSearch } = plan.contacts;
  const have = withReach === 1 ? '1 con correo o teléfono' : `${withReach} con correo o teléfono`;
  if (willSearch) return `${have} · se busca 1 en Apollo`;
  if (withReach === 0 && plan.outcome !== 'ready') return `${have} · se busca cuando tenga responsable`;
  return have;
}

const FAILURE_STAGE_TEXT: Record<LlamatonHubSpotFailure['stage'], string> = {
  token: 'HubSpot no está conectado.',
  property: 'No se encontró la propiedad «Enrichment status» en HubSpot.',
  option: 'La propiedad «Enrichment status» no tiene la opción «Envío SellUp».',
  owners: 'No se pudieron leer los dueños de HubSpot.',
  search: 'HubSpot no respondió a la búsqueda de empresas.',
  exception: 'Hubo un error al leer HubSpot.',
};

export function describeFailure(failure: LlamatonHubSpotFailure): string {
  const base = FAILURE_STAGE_TEXT[failure.stage];
  const detail = failure.message ?? (failure.httpStatus ? `HubSpot respondió ${failure.httpStatus}.` : null);
  return detail && detail !== base ? `${base} ${detail}` : base;
}

// ── Corridas reales (modo real) ─────────────────────────────────────────────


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
