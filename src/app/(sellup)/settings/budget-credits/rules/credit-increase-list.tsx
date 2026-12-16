'use client';

/**
 * credit-increase-list.tsx — los aumentos y recargas del período en curso de
 * una regla: a quién, cuánto, por qué y quién lo dio. Cada uno se edita en su
 * sitio o se quita (con confirmación).
 */

import { useState } from 'react';
import { Pencil, Trash2 } from '@/icons';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { EmptyState } from '@/components/ui/empty-state';
import { ListItem } from '@/components/data-display';
import { Field } from '@/components/forms/field';
import { NumberField } from '@/components/forms/number-field';
import { ConfirmDialog } from '@/components/shared/confirm-dialog';
import { formatAppDate } from '@/lib/format-date';
import {
  removeCreditIncrease,
  updateCreditIncrease,
  type CreditIncreaseRow,
} from '@/modules/budgets/credit-increase-actions';

const EVERYONE_LABEL = 'Todos los de la regla';
const formatCredits = (value: number) => value.toLocaleString('es-CO');
const nameOf = (increase: CreditIncreaseRow) => increase.beneficiaryName ?? EVERYONE_LABEL;

interface EditIncreaseFormProps {
  increase: CreditIncreaseRow;
  onCancel: () => void;
  onSaved: () => void;
}

function EditIncreaseForm({ increase, onCancel, onSaved }: EditIncreaseFormProps) {
  const [credits, setCredits] = useState<number | null>(increase.credits);
  const [note, setNote] = useState(increase.note ?? '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSave() {
    if (credits === null) return;
    setSaving(true);
    setError(null);
    try {
      const result = await updateCreditIncrease({ increaseId: increase.id, credits, note });
      if (result.success) {
        onSaved();
        return;
      }
      setError(result.error ?? 'No pudimos guardar el cambio.');
    } catch {
      setError('No pudimos guardar el cambio. Vuelve a probar.');
    }
    setSaving(false);
  }

  return (
    <div className="space-y-3 py-3">
      <p className="text-sm font-medium text-foreground">{nameOf(increase)}</p>
      <Field label="Créditos del aumento" required>
        <NumberField value={credits} onValueChange={setCredits} min={1} step={1} disabled={saving} />
      </Field>
      <Field label="Motivo (opcional)">
        <Input value={note} onChange={(event) => setNote(event.target.value)} disabled={saving} />
      </Field>
      {error && (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      <div className="flex justify-end gap-2">
        <Button type="button" size="sm" variant="outline" onClick={onCancel} disabled={saving}>
          Cancelar
        </Button>
        <Button type="button" size="sm" onClick={handleSave} disabled={saving || credits === null}>
          {saving ? 'Guardando…' : 'Guardar cambio'}
        </Button>
      </div>
    </div>
  );
}

function describe(increase: CreditIncreaseRow): string {
  const parts = [formatAppDate(increase.createdAt)];
  if (increase.createdByName) parts.push(`por ${increase.createdByName}`);
  if (increase.note) parts.push(increase.note);
  return parts.join(' · ');
}

export interface CreditIncreaseListProps {
  increases: CreditIncreaseRow[];
  /** Se editó o se quitó un aumento: hay que volver a leer la lista. */
  onChanged: () => void;
}

export function CreditIncreaseList({ increases, onChanged }: CreditIncreaseListProps) {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [removing, setRemoving] = useState<CreditIncreaseRow | null>(null);
  const [isRemoving, setIsRemoving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function closeRemoval() {
    setRemoving(null);
    setError(null);
  }

  async function handleRemove() {
    if (!removing) return;
    setIsRemoving(true);
    setError(null);
    try {
      const result = await removeCreditIncrease(removing.id);
      if (result.success) {
        closeRemoval();
        onChanged();
      } else {
        setError(result.error ?? 'No pudimos quitar el aumento.');
      }
    } catch {
      setError('No pudimos quitar el aumento. Vuelve a probar.');
    }
    setIsRemoving(false);
  }

  if (increases.length === 0) {
    return <EmptyState variant="plain" title="Todavía no hay aumentos en este período." className="py-4" />;
  }

  return (
    <>
      <div role="list" className="divide-y divide-border/50">
        {increases.map((increase) => (
          <div key={increase.id} role="listitem">
            {editingId === increase.id ? (
              <EditIncreaseForm
                increase={increase}
                onCancel={() => setEditingId(null)}
                onSaved={() => { setEditingId(null); onChanged(); }}
              />
            ) : (
              <ListItem
                size="sm"
                className="px-0"
                title={
                  <span className="flex items-center gap-2">
                    <span className="truncate">{nameOf(increase)}</span>
                    <Badge variant="positive" className="tabular-nums">+{formatCredits(increase.credits)}</Badge>
                    {increase.fromRequest && <Badge variant="neutral">Lo pidió</Badge>}
                  </span>
                }
                description={describe(increase)}
                actions={
                  increase.isOwn ? undefined : (
                    <>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-xs"
                        aria-label={`Editar el aumento de ${nameOf(increase)}`}
                        onClick={() => setEditingId(increase.id)}
                      >
                        <Pencil aria-hidden="true" />
                      </Button>
                      <Button
                        type="button"
                        variant="destructive"
                        size="icon-xs"
                        aria-label={`Quitar el aumento de ${nameOf(increase)}`}
                        onClick={() => setRemoving(increase)}
                      >
                        <Trash2 aria-hidden="true" />
                      </Button>
                    </>
                  )
                }
              />
            )}
          </div>
        ))}
      </div>

      <ConfirmDialog
        open={removing !== null}
        onOpenChange={(open) => { if (!open && !isRemoving) closeRemoval(); }}
        title="Quitar el aumento"
        description={
          removing
            ? `${nameOf(removing)}: se quitan ${formatCredits(removing.credits)} créditos de este período. Lo que ya se gastó no se devuelve.`
            : undefined
        }
        confirmLabel="Quitar aumento"
        variant="destructive"
        loading={isRemoving}
        onConfirm={handleRemove}
        onCancel={closeRemoval}
      >
        {error && (
          <Alert variant="destructive">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}
      </ConfirmDialog>
    </>
  );
}
