'use client';

// Q3F-5AZ.2D-1-UX1 — Prospectos drawer action zone.
// Q3F-5AZ.2D-1-UX2 — action HIERARCHY (visual reorder only).
// Q3F-5AZ.2E-1     — "Aprobar" now approves AND creates the empresa.
//
// The operative "Aprobar" surface, relocated out of the Validación tab content
// and into the drawer's own action zone (rendered as a sticky footer via
// `DrawerShell`'s `footer` prop) so it is available regardless of which tab
// is active — the natural place for a per-prospect action, not a bespoke
// content block.
//
// Q3F-5AZ.2E-1 fixes the functional contract: approving now validates the
// prospect, creates/links the SellUp account and best-effort syncs HubSpot,
// through the SAFE server wrapper `approveAndConvertPendingReviewCandidateAction`
// (admin gate + Prospectos eligibility, then delegates to the canonical
// convert action). The client NEVER calls the legacy
// `approveAndConvertCandidateAction` directly and NEVER imports HubSpot.
// No opportunity/proposal is created; no bulk approve.
//
// UX2 reorders the presentation so the zone reads as a hierarchy instead of a
// flat row of equal-weight buttons. UX-EMPRESAS-CONTACTOS then moves the
// primary to the RIGHT end of the row (Descartar and "Más acciones" stay on the
// left) — placement only; eligibility, wrappers and confirmations are untouched:
//   - Aprobar        → primary, enabled only when the candidate is eligible.
//   - Descartar      → secondary/destructive. Q3F-5AZ.2G-1 ENABLES it for an
//                       eligible (needs_review, clean-production) candidate;
//                       disabled otherwise. Discarding removes the prospect from
//                       review WITHOUT creating an empresa and WITHOUT touching
//                       HubSpot/providers/AI, through the SAFE server wrapper
//                       `discardPendingReviewCandidateAction`.
//   - Más acciones ▼ → dropdown holding the remaining future actions
//                       (Marcar duplicado / Enviar a enriquecimiento /
//                       Mantener en revisión), all still disabled.
//
// Q3F-5BB.11K-FIX makes the discard MOTIVE mandatory on this surface. The
// inline discard confirmation now collects a predefined reason (+ optional
// notes, or a free-text motive under "Otro"), composes it with the exact same
// semantics as the legacy batch-detail dialog, and blocks "Confirmar descarte"
// until it validates. The server wrapper re-validates and rejects with
// `invalid_reason`, so a Prospectos discard can no longer land review_notes=null.
//
// Confirmation is INLINE (a panel inside this action zone), NOT a modal
// stacked over the drawer — this deliberately avoids the overlay-stacking
// class of bugs that Q3F-5AZ.2C-HF1/HF2/HF3 chased in the AlertDialog path.
// Approve and discard each have their own inline confirmation; only one is
// ever shown at a time.
//
// `autoConfirm` / `discardAutoConfirm` let row-menu / context-menu /
// selection-bar entry points open this drawer with the approve / discard
// confirmation already armed (only when the candidate is actually eligible)
// instead of acting directly.

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { openAccountHref } from '@/components/accounts/open-account-link';
import { CheckCircle2, XCircle, Copy, Sparkles, Clock, ChevronDown, Loader2, UserPlus } from "@/icons";
import { NEEDS_ASSIGNEE_MESSAGE } from '@/modules/access/capabilities';
import { toast } from 'sonner';
import { friendlyApprovalBlockMessage } from '@/modules/prospect-batches/structured-approval-gate';
import { APPROVE_BLOCK_MESSAGES } from '@/modules/prospect-batches/types';
import { Button } from '@/components/ui/button';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Field, FieldLabel } from '@/components/forms/field';
import { Textarea } from '@/components/ui/textarea';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {
  resolveReviewDecisionView,
  APPROVE_ERROR_MESSAGES,
  DISCARD_ERROR_MESSAGES,
  DUPLICATE_ERROR_MESSAGES,
  type ReviewDecisionCandidate,
} from './prospect-review-decision-utils';
import {
  approveAndConvertPendingReviewCandidateAction,
  type ConvertApproveHubSpotStatus,
} from '@/modules/prospect-review/approve-and-convert-actions';
import { discardPendingReviewCandidateAction } from '@/modules/prospect-review/discard-actions';
import { markDuplicatePendingReviewCandidateAction } from '@/modules/prospect-review/duplicate-actions';
import {
  DISCARD_REASONS,
  DISCARD_REASON_MAX_LENGTH,
  composeDiscardReason,
  validateDiscardReason,
  type DiscardReasonKey,
} from '@/modules/prospect-review/discard-reason';

// Copy shared by every not-yet-available action (tooltip + menu hint).
// Exported so the Prospectos selection action bar (prospects-data-table-client.tsx)
// can reuse the exact same copy/icons and stay visually consistent with this
// footer (Q3F-5AZ.2E-1-UX1).
export const FUTURE_ACTION_HINT = 'Disponible en siguiente fase';

/**
 * Post-success toast copy. HubSpot is best-effort: the message only claims a
 * HubSpot sync when the result confirms it, and otherwise makes clear the
 * empresa was created in SellUp while HubSpot stayed pending / not configured.
 */
function resolveSuccessMessage(
  status: 'converted_to_account' | 'idempotent_success',
  hubSpotStatus?: ConvertApproveHubSpotStatus,
): string {
  if (status === 'idempotent_success') {
    return 'Este prospecto ya estaba convertido en empresa.';
  }
  switch (hubSpotStatus) {
    case 'created':
    case 'linked_existing':
      return 'Empresa creada desde prospecto.';
    case 'skipped_not_configured':
    case 'skipped_possible_match':
      return 'Empresa creada en SellUp. HubSpot no se sincronizó porque no está configurado o requiere revisión.';
    case 'failed_create':
      return 'Empresa creada en SellUp. HubSpot no se pudo sincronizar.';
    default:
      return 'Empresa creada desde prospecto.';
  }
}

interface ProspectReviewActionsProps {
  candidate: ReviewDecisionCandidate;
  /** Arm the inline APPROVE confirmation on mount (row menu / selection bar intent). */
  autoConfirm?: boolean;
  /** Called once the approve auto-confirm intent has been applied (or found ineligible). */
  onApproveIntentConsumed?: () => void;
  /**
   * Arm the inline DISCARD confirmation on mount (row menu / context menu /
   * selection bar intent). Q3F-5AZ.2G-1 — mirrors `autoConfirm` for discard.
   */
  discardAutoConfirm?: boolean;
  /** Called once the discard auto-confirm intent has been applied (or found ineligible). */
  onDiscardIntentConsumed?: () => void;
  /**
   * Arm the inline MARK-DUPLICATE confirmation on mount (row menu / context menu
   * / selection bar intent). Q3F-5AZ.2G-2 — mirrors `autoConfirm` for duplicate.
   */
  duplicateAutoConfirm?: boolean;
  /** Called once the duplicate auto-confirm intent has been applied (or found ineligible). */
  onDuplicateIntentConsumed?: () => void;
  /** Abre «Asignar a…»: se ofrece cuando a la candidata le falta responsable para aprobarse. */
  onAssignRequest?: () => void;
}

// Future secondary action kept VISIBLE alongside Aprobar (disabled for now).
export const DISCARD_ACTION = { label: 'Descartar', icon: XCircle } as const;

/**
 * Q3F-5BB.11K-FIX — inline validation copy for the mandatory discard motive,
 * keyed by the pure helper's failure code so client and server never disagree
 * on what "invalid" means.
 */
export const DISCARD_REASON_HINTS: Record<'empty' | 'too_short' | 'too_long', string> = {
  empty: 'Selecciona un motivo o escribe uno personalizado para continuar.',
  too_short: 'El motivo es demasiado corto para conservar trazabilidad.',
  too_long: `El motivo no puede exceder ${DISCARD_REASON_MAX_LENGTH} caracteres.`,
};

// Q3F-5AZ.2G-2 — "Marcar duplicado" is now an ENABLED action (inside "Más
// acciones") for an eligible candidate. Exported so the Prospectos selection
// action bar (prospects-data-table-client.tsx) can reuse the exact same
// copy/icon and stay visually consistent with this footer.
export const MARK_DUPLICATE_ACTION = { label: 'Marcar duplicado', icon: Copy } as const;

// Remaining future actions still grouped under "Más acciones", all disabled.
export const FUTURE_MORE_ACTIONS = [
  { label: 'Enviar a enriquecimiento', icon: Sparkles },
  { label: 'Mantener en revisión', icon: Clock },
] as const;

export function ProspectReviewActions({
  candidate,
  autoConfirm = false,
  onApproveIntentConsumed,
  discardAutoConfirm = false,
  onDiscardIntentConsumed,
  duplicateAutoConfirm = false,
  onDuplicateIntentConsumed,
  onAssignRequest,
}: ProspectReviewActionsProps) {
  const router = useRouter();
  const [confirming, setConfirming] = React.useState(false);
  const [approving, setApproving] = React.useState(false);
  // Q3F-5AZ.2G-1 — the discard inline confirmation is a separate mode from the
  // approve one; only one panel is ever shown at a time (see render below).
  const [discardConfirming, setDiscardConfirming] = React.useState(false);
  const [discarding, setDiscarding] = React.useState(false);
  // Q3F-5BB.11K-FIX — the discard motive is collected INSIDE the inline panel
  // (no modal) and is mandatory: the confirm button stays disabled until the
  // composed reason validates, and the server re-validates it anyway.
  const [discardReasonKey, setDiscardReasonKey] = React.useState<DiscardReasonKey | ''>('');
  const [discardReasonText, setDiscardReasonText] = React.useState('');
  // Q3F-5AZ.2G-2 — the mark-duplicate inline confirmation is a third mutually
  // exclusive mode; only one of approve/discard/duplicate panels shows at a time.
  const [duplicateConfirming, setDuplicateConfirming] = React.useState(false);
  const [markingDuplicate, setMarkingDuplicate] = React.useState(false);

  const view = resolveReviewDecisionView(candidate);

  // Q3F-5BB.11K-FIX — live motive derivation for the inline discard panel. The
  // composed value is exactly what the server will receive and re-validate.
  const composedDiscardReason = composeDiscardReason(discardReasonKey, discardReasonText);
  const discardReasonValidation = validateDiscardReason(composedDiscardReason);
  const isOtherDiscardReason = discardReasonKey === 'other';
  const hasStartedDiscardReason = discardReasonKey !== '' || discardReasonText.trim() !== '';

  // Reset both inline confirmations whenever the drawer swaps to another candidate.
  /* eslint-disable react-hooks/set-state-in-effect */
  React.useEffect(() => {
    setConfirming(false);
    setApproving(false);
    setDiscardConfirming(false);
    setDiscarding(false);
    // The motive belongs to ONE candidate — never carry it over to the next.
    setDiscardReasonKey('');
    setDiscardReasonText('');
    setDuplicateConfirming(false);
    setMarkingDuplicate(false);
  }, [candidate.id]);

  // Arm the inline APPROVE confirmation when opened via row menu / context menu /
  // selection action bar — only when the candidate is genuinely approvable.
  // Never approves directly; the human still confirms inline.
  React.useEffect(() => {
    if (autoConfirm && view.canApprove) {
      setConfirming(true);
    }
    if (autoConfirm) {
      onApproveIntentConsumed?.();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoConfirm, candidate.id]);

  // Arm the inline DISCARD confirmation when opened via row menu / context menu /
  // selection action bar — only when the candidate is genuinely discardable.
  // Never discards directly; the human still confirms inline.
  React.useEffect(() => {
    if (discardAutoConfirm && view.canDiscard) {
      setDiscardConfirming(true);
    }
    if (discardAutoConfirm) {
      onDiscardIntentConsumed?.();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [discardAutoConfirm, candidate.id]);

  // Arm the inline MARK-DUPLICATE confirmation when opened via row menu /
  // context menu / selection action bar — only when the candidate is genuinely
  // markable. Never marks directly; the human still confirms inline.
  React.useEffect(() => {
    if (duplicateAutoConfirm && view.canMarkDuplicate) {
      setDuplicateConfirming(true);
    }
    if (duplicateAutoConfirm) {
      onDuplicateIntentConsumed?.();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [duplicateAutoConfirm, candidate.id]);
  /* eslint-enable react-hooks/set-state-in-effect */

  async function doApprove() {
    if (approving) return;
    setApproving(true);
    try {
      // The inline confirmation IS the explicit human confirmation, so a
      // possible-duplicate / HubSpot-match candidate carries its confirm flag.
      const result = await approveAndConvertPendingReviewCandidateAction(candidate.id, {
        confirmPossibleDuplicate: view.isPossibleDuplicate,
        confirmHubSpotMatch: view.hasHubspotMatch,
        source: 'prospectos_drawer',
      });
      if (result.ok) {
        toast.success(resolveSuccessMessage(result.status, result.hubSpotStatus));
        setConfirming(false);
        // Dueña 20-10: aprobada, se va a la empresa donde quedó (Empresas, con su ficha
        // abierta). Sin el id de la empresa, se queda y refresca como antes.
        if (result.accountId) {
          router.push(openAccountHref(result.accountId));
          return;
        }
        router.refresh();
      } else {
        // Un bloqueo conocido (liquidación, duplicado…) se dice tal cual; un fallo
        // técnico se queda en el texto genérico.
        toast.error(
          friendlyApprovalBlockMessage(result.message, APPROVE_BLOCK_MESSAGES) ??
            APPROVE_ERROR_MESSAGES[result.reason] ??
            APPROVE_ERROR_MESSAGES.unexpected_error,
        );
      }
    } catch {
      toast.error(APPROVE_ERROR_MESSAGES.unexpected_error);
    } finally {
      setApproving(false);
    }
  }

  // Q3F-5BB.11K-FIX — closes the discard panel AND clears the motive inputs, so
  // cancelling never leaves a half-written reason armed for the next attempt.
  function closeDiscardConfirm() {
    setDiscardConfirming(false);
    setDiscardReasonKey('');
    setDiscardReasonText('');
  }

  async function doDiscard() {
    if (discarding) return;
    // Client-side guard on the SAME pure contract the server enforces. The
    // button is already disabled without a valid motive; this is the fail-closed
    // backstop for any programmatic path.
    const validation = validateDiscardReason(
      composeDiscardReason(discardReasonKey, discardReasonText),
    );
    if (!validation.ok) return;

    setDiscarding(true);
    try {
      const result = await discardPendingReviewCandidateAction(candidate.id, {
        source: 'prospectos_drawer',
        reason: validation.reason,
      });
      if (result.ok) {
        toast.success('Prospecto descartado.');
        closeDiscardConfirm();
        // Server components refetch: the drawer receives the updated candidate
        // and re-renders this zone (null — terminal) and the status info card
        // in the "Descartado" state.
        router.refresh();
      } else {
        toast.error(
          DISCARD_ERROR_MESSAGES[result.reason] ?? DISCARD_ERROR_MESSAGES.unexpected_error,
        );
      }
    } catch {
      toast.error(DISCARD_ERROR_MESSAGES.unexpected_error);
    } finally {
      setDiscarding(false);
    }
  }

  async function doMarkDuplicate() {
    if (markingDuplicate) return;
    setMarkingDuplicate(true);
    try {
      const result = await markDuplicatePendingReviewCandidateAction(candidate.id, {
        source: 'prospectos_drawer',
      });
      if (result.ok) {
        toast.success('Prospecto marcado como duplicado.');
        setDuplicateConfirming(false);
        // Server components refetch: the drawer receives the updated candidate
        // and re-renders this zone (null — terminal) and the status info card
        // in the "Marcado como duplicado" state.
        router.refresh();
      } else {
        toast.error(
          DUPLICATE_ERROR_MESSAGES[result.reason] ?? DUPLICATE_ERROR_MESSAGES.unexpected_error,
        );
      }
    } catch {
      toast.error(DUPLICATE_ERROR_MESSAGES.unexpected_error);
    } finally {
      setMarkingDuplicate(false);
    }
  }

  // Terminal states (approved / discarded / duplicate / converted) have
  // nothing actionable — the informational card already explains the state.
  if (view.terminal) return null;

  return (
    <div className="shrink-0 border-t bg-muted/40 px-5 py-3">
      {confirming ? (
        <Alert variant="info" className="[&>div]:gap-3">
          <div className="space-y-1">
            <AlertTitle className="text-foreground">¿Aprobar y crear empresa?</AlertTitle>
            <AlertDescription className="text-xs leading-relaxed">
              SellUp valida el prospecto, crea la empresa y la registra en HubSpot. No se crea
              oportunidad ni propuesta todavía.
            </AlertDescription>
            {view.hasHubspotMatch ? (
              <p className="text-xs font-medium text-warning">
                Esta empresa ya está en HubSpot. Al aprobar, SellUp la enlaza con esa ficha en vez
                de crear otra.
              </p>
            ) : (
              view.needsWarning && (
                <p className="text-xs font-medium text-warning">
                  Este prospecto tiene posible coincidencia. Revisa antes de aprobar y crear
                  empresa.
                </p>
              )
            )}
          </div>
          <div className="flex flex-wrap gap-2">
            <Button type="button" size="sm" onClick={doApprove} disabled={approving} aria-busy={approving}>
              {approving ? (
                <Loader2 className="animate-spin" aria-hidden="true" />
              ) : (
                <CheckCircle2 aria-hidden="true" />
              )}
              Confirmar aprobación
            </Button>
            <Button
              variant="outline"
              size="sm"
              type="button"
              onClick={() => setConfirming(false)}
              disabled={approving}
            >
              Cancelar
            </Button>
          </div>
        </Alert>
      ) : discardConfirming ? (
        <Alert variant="destructive" className="[&>div]:gap-3">
          <div className="space-y-1">
            <AlertTitle className="text-foreground">¿Descartar prospecto?</AlertTitle>
            <AlertDescription className="text-xs leading-relaxed">
              Este prospecto saldrá de la revisión y no se creará como empresa en SellUp. Podrás
              conservar trazabilidad del descarte.
            </AlertDescription>
            <p className="text-xs font-medium text-foreground">
              Selecciona el motivo para conservar trazabilidad del descarte.
            </p>
          </div>

          {/* Q3F-5BB.11K-FIX — motive capture, INLINE (no modal / portal / overlay:
              the drawer stacking bugs of Q3F-5AZ.2C-HF* must not come back). */}
          <div className="space-y-3">
            <div className="space-y-1.5">
              <FieldLabel className="block text-foreground" id="discard-reason-label">
                Motivo de descarte
              </FieldLabel>
              <div
                role="group"
                aria-labelledby="discard-reason-label"
                className="flex max-h-48 flex-col gap-1.5 overflow-y-auto pr-1"
              >
                {DISCARD_REASONS.map((r) => {
                  const selected = discardReasonKey === r.value;
                  return (
                    <Button
                      key={r.value}
                      type="button"
                      variant={selected ? 'destructive' : 'outline'}
                      size="sm"
                      aria-pressed={selected}
                      disabled={discarding}
                      onClick={() => setDiscardReasonKey(r.value)}
                      className="h-auto min-h-8 shrink-0 justify-start whitespace-normal py-1.5 text-left font-medium"
                    >
                      {r.label}
                    </Button>
                  );
                })}
              </div>
            </div>

            <Field
              label={isOtherDiscardReason ? 'Motivo personalizado' : 'Notas adicionales (opcional)'}
              className="text-foreground"
              error={
                // Only nag once the reviewer has actually started composing — an
                // untouched panel shows the neutral instruction above instead.
                !discardReasonValidation.ok && hasStartedDiscardReason
                  ? DISCARD_REASON_HINTS[discardReasonValidation.code]
                  : undefined
              }
              description={
                discardReasonText.length > DISCARD_REASON_MAX_LENGTH - 100 ? (
                  <span className="tabular-nums">
                    {discardReasonText.length} / {DISCARD_REASON_MAX_LENGTH} caracteres
                  </span>
                ) : undefined
              }
            >
              <Textarea
                id="discard-reason-text"
                value={discardReasonText}
                onChange={(e) => setDiscardReasonText(e.target.value)}
                disabled={discarding}
                rows={2}
                maxLength={DISCARD_REASON_MAX_LENGTH}
                aria-invalid={!discardReasonValidation.ok}
                placeholder={
                  isOtherDiscardReason ? 'Describe el motivo…' : 'Contexto adicional opcional…'
                }
                className="min-h-16"
              />
            </Field>
          </div>

          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              variant="destructive-solid"
              size="sm"
              aria-busy={discarding}
              onClick={doDiscard}
              disabled={discarding || !discardReasonValidation.ok}
              title={discardReasonValidation.ok ? undefined : 'Selecciona un motivo de descarte'}
            >
              {discarding ? (
                <Loader2 className="animate-spin" aria-hidden="true" />
              ) : (
                <XCircle aria-hidden="true" />
              )}
              Confirmar descarte
            </Button>
            <Button
              variant="outline"
              size="sm"
              type="button"
              onClick={closeDiscardConfirm}
              disabled={discarding}
            >
              Cancelar
            </Button>
          </div>
        </Alert>
      ) : duplicateConfirming ? (
        <Alert variant="warning" className="[&>div]:gap-3">
          <div className="space-y-1">
            <AlertTitle className="text-foreground">¿Marcar prospecto como duplicado?</AlertTitle>
            <AlertDescription className="text-xs leading-relaxed">
              Este prospecto saldrá de la revisión como duplicado. No se creará empresa en SellUp ni
              se sincronizará con HubSpot.
            </AlertDescription>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              size="sm"
              variant="warning"
              onClick={doMarkDuplicate}
              disabled={markingDuplicate}
              aria-busy={markingDuplicate}
            >
              {markingDuplicate ? (
                <Loader2 className="animate-spin" aria-hidden="true" />
              ) : (
                <Copy aria-hidden="true" />
              )}
              Confirmar duplicado
            </Button>
            <Button
              variant="outline"
              size="sm"
              type="button"
              onClick={() => setDuplicateConfirming(false)}
              disabled={markingDuplicate}
            >
              Cancelar
            </Button>
          </div>
        </Alert>
      ) : (
        <div className="space-y-2">
          {/* La primaria va a la DERECHA, donde termina la lectura; las que
              sacan al prospecto de la revisión, a la izquierda. El orden del
              DOM sigue al visual, así que el tabulador llega a «Aprobar» al final. */}
          <div className="flex flex-wrap items-center gap-2">
            {/* Secondary/destructive — Q3F-5AZ.2G-1 enables Descartar for an
                eligible (needs_review, clean-production) candidate. Clicking it
                arms the inline discard confirmation; it never discards directly.
                Disabled (with the future-action hint) otherwise. */}
            <Button
              type="button"
              variant="destructive"
              size="sm"
              onClick={() => setDiscardConfirming(true)}
              disabled={!view.canDiscard}
              title={view.canDiscard ? undefined : FUTURE_ACTION_HINT}
            >
              <DISCARD_ACTION.icon aria-hidden="true" />
              {DISCARD_ACTION.label}
            </Button>

            {/* Remaining future actions collapsed into a small menu. */}
            <DropdownMenu>
              <DropdownMenuTrigger
                render={<Button variant="ghost" size="sm" />}
              >
                  Más acciones
                  <ChevronDown aria-hidden="true" />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start" className="min-w-56">
                {/* Q3F-5AZ.2G-2 — "Marcar duplicado" is enabled for an eligible
                    candidate; clicking it arms the inline duplicate confirmation
                    (it never marks directly). Disabled (with the future-action
                    hint) for an ineligible candidate. */}
                <DropdownMenuItem
                  disabled={!view.canMarkDuplicate}
                  title={view.canMarkDuplicate ? undefined : FUTURE_ACTION_HINT}
                  onClick={() => setDuplicateConfirming(true)}
                >
                  <MARK_DUPLICATE_ACTION.icon className="h-3.5 w-3.5" />
                  <span className="flex-1">{MARK_DUPLICATE_ACTION.label}</span>
                  {!view.canMarkDuplicate && (
                    <span className="text-xs text-muted-foreground">{FUTURE_ACTION_HINT}</span>
                  )}
                </DropdownMenuItem>
                {/* Remaining future actions stay disabled. */}
                {FUTURE_MORE_ACTIONS.map((a) => (
                  <DropdownMenuItem key={a.label} disabled title={FUTURE_ACTION_HINT}>
                    <a.icon className="h-3.5 w-3.5" />
                    <span className="flex-1">{a.label}</span>
                    <span className="text-xs text-muted-foreground">{FUTURE_ACTION_HINT}</span>
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>

            {/* Sin responsable no se aprueba: el atajo para asignarlo queda junto a Aprobar. */}
            {candidate.needsAssignee && onAssignRequest && (
              <Button type="button" variant="outline" size="sm" className="ml-auto" onClick={onAssignRequest}>
                <UserPlus aria-hidden="true" />
                Asignar a…
              </Button>
            )}

            {/* Primary — enabled only when eligible. `ml-auto` la mantiene a la
                derecha también cuando la fila se parte en pantalla estrecha. */}
            <Button
              type="button"
              size="sm"
              className={candidate.needsAssignee && onAssignRequest ? undefined : 'ml-auto'}
              onClick={() => setConfirming(true)}
              disabled={!view.canApprove}
              title={view.canApprove ? undefined : (view.blockReason ?? 'No disponible para este candidato')}
            >
              <CheckCircle2 aria-hidden="true" />
              Aprobar
            </Button>
          </div>

          <p className="text-xs leading-relaxed text-muted-foreground">
            {candidate.needsAssignee
              ? `${NEEDS_ASSIGNEE_MESSAGE} Así la empresa queda a nombre de quien la va a trabajar.`
              : 'Puedes aprobar, descartar o marcar como duplicado este prospecto.'}
          </p>
        </div>
      )}
    </div>
  );
}
