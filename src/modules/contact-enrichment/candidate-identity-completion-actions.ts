'use server';

// Agente 2A — Completar un candidato que ya existe en HubSpot: acciones del servidor
// (AGENT2A-HUBSPOT-CANDIDATE-IDENTITY-COMPLETION).
//
//   * `revealCandidateLinkedinAction` — «Revelar LinkedIn»: identifica por correo y guarda el
//     LinkedIn (y, de paso, la identidad de Apollo).
//   * `revealCandidateEmailAction` — «Revelar correo»: identifica por LinkedIn y guarda el
//     correo (y, de paso, la identidad de Apollo).
//   * `revealCandidatePhoneWithIdentityAction` — «Revelar teléfono» para un candidato SIN
//     identidad nativa de proveedor (los de «Primero HubSpot»).
//
// El trabajo vive en `candidate-identity-completion-runner.server.ts`. Desde aquí (el navegador)
// sólo se completan candidatos en `pending_review` y, en la «Revisión» de un contacto aprobado
// (AGENT2A-CONTACT-APPROVED-REVIEW), su candidato de origen aprobado (lo decide el servidor).

import { createClient } from '@/lib/supabase/server';
import { requireActiveActor } from './current-actor.server';
import { canSeeContactCandidate } from './candidate-scope.server';
import type { IdentityCompletionResult, IdentityCompletionStatus } from './candidate-identity-completion-core';
import {
  revealCandidatePhoneWithIdentity,
  runIdentityCompletionForCandidate,
  type RevealCandidatePhoneWithIdentityResult,
} from './candidate-identity-completion-runner.server';
import type { RevealCandidatePhoneInput } from './phone-reveal-core';
import { resolveApprovedReviewAllowance } from './official-contact-review.server';
import { syncApprovedCandidateChannelsOntoContact } from './official-contact-identity-completion.server';
import { createSupabaseAdminClient } from '@/lib/supabase/admin';
import { allowsAnySourceIdentityCompletion } from './account-other-domain-candidates-core';

/**
 * Propuesta 01-12 — «Buscar correo» de «Posibles contactos con otros dominios» y «Revelar correo»
 * de un candidato recuperado de otra empresa (6.6) también valen para candidatos de Lusha/Apollo.
 */
async function anySourceAllowance(candidateId: string): Promise<{ allowAnySource: true } | null> {
  try {
    const { data } = await createSupabaseAdminClient()
      .from('contact_enrichment_candidates')
      .select('enrichment_metadata')
      .eq('id', candidateId)
      .maybeSingle();
    return allowsAnySourceIdentityCompletion((data as { enrichment_metadata?: unknown } | null)?.enrichment_metadata)
      ? { allowAnySource: true }
      : null;
  } catch {
    return null;
  }
}

// ── «Revelar LinkedIn» / «Revelar correo» ──────────────────────────

function failed(status: IdentityCompletionStatus): IdentityCompletionResult {
  return {
    ok: false,
    status,
    linkedinAvailable: false,
    emailAvailable: false,
    providerIdentityAvailable: false,
    linkedinProvider: null,
    emailProvider: null,
  };
}

async function revealChannel(
  input: { candidateId: string },
  purpose: 'linkedin' | 'email',
): Promise<IdentityCompletionResult> {
  const candidateId = typeof input?.candidateId === 'string' ? input.candidateId.trim() : '';
  const { internalUserId, roleKey } = await requireActiveActor();
  const actor = { internalUserId, roleKey };
  const supabase = await createClient();
  // AGENT2A-CONTACT-APPROVED-REVIEW — la «Revisión» de un contacto aprobado: el servidor decide si
  // este candidato (aprobado) se puede completar desde aquí; el alcance es el del contacto.
  const review = candidateId ? await resolveApprovedReviewAllowance(candidateId) : null;
  // Alcance comercial ANTES de gastar: un candidato ajeno no existe para este actor.
  if (!candidateId || (!review && !(await canSeeContactCandidate(supabase, candidateId)))) {
    return failed('candidate_not_found');
  }
  try {
    const anySource = review ? null : await anySourceAllowance(candidateId);
    const result = await runIdentityCompletionForCandidate(candidateId, purpose, actor, review?.options ?? anySource ?? {});
    // Bryan 19-11: lo revelado en la revisión se guarda en el contacto (y de ahí en HubSpot) sin
    // esperar a «Guardar». Sólo campos vacíos, la misma regla de la ficha del contacto.
    if (review && (result.status === 'completed' || result.status === 'nothing_to_complete')) {
      await syncApprovedCandidateChannelsOntoContact(candidateId);
    }
    return result;
  } catch {
    return failed('provider_error');
  }
}

export type RevealCandidateLinkedinActionResult = IdentityCompletionResult;

/** «Revelar LinkedIn»: busca por el correo del candidato. */
export async function revealCandidateLinkedinAction(input: {
  candidateId: string;
}): Promise<RevealCandidateLinkedinActionResult> {
  return revealChannel(input, 'linkedin');
}

/** «Revelar correo»: busca por el LinkedIn del candidato. */
export async function revealCandidateEmailAction(input: {
  candidateId: string;
}): Promise<IdentityCompletionResult> {
  return revealChannel(input, 'email');
}

// ── «Revelar teléfono» con identificación previa ──────────────────

export type { RevealCandidatePhoneWithIdentityResult } from './candidate-identity-completion-runner.server';

export async function revealCandidatePhoneWithIdentityAction(
  input: RevealCandidatePhoneInput,
): Promise<RevealCandidatePhoneWithIdentityResult> {
  // AGENT2A-CONTACT-APPROVED-REVIEW — en la revisión de un contacto aprobado, la identificación
  // previa también aplica a su candidato aprobado (lo decide el servidor).
  const candidateId = typeof input?.candidateId === 'string' ? input.candidateId.trim() : '';
  const review = candidateId ? await resolveApprovedReviewAllowance(candidateId) : null;
  return revealCandidatePhoneWithIdentity(input, review?.options ?? {});
}
