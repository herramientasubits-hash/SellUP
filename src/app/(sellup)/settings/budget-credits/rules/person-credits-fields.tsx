'use client';

/**
 * person-credits-fields.tsx — a qué personas se les suben los créditos y
 * cuántos a cada una. Una cantidad para todas, y cada una se puede cambiar.
 */

import { Field } from '@/components/forms/field';
import { MultiSelect } from '@/components/forms/multi-select';
import { NumberField } from '@/components/forms/number-field';
import type { RuleCreditIncreases } from '@/modules/budgets/credit-increase-actions';

export interface PersonCreditsDraft {
  userIds: string[];
  /** La cantidad de quien no tiene una propia. */
  shared: number | null;
  /** Cantidades cambiadas a mano, por persona. `null` = la borraron. */
  custom: Readonly<Record<string, number | null>>;
}

export const EMPTY_PERSON_CREDITS: PersonCreditsDraft = { userIds: [], shared: null, custom: {} };

export function creditsFor(draft: PersonCreditsDraft, userId: string): number | null {
  return userId in draft.custom ? draft.custom[userId] : draft.shared;
}

export interface PersonCreditsFieldsProps {
  people: RuleCreditIncreases['people'];
  draft: PersonCreditsDraft;
  disabled: boolean;
  onChange: (draft: PersonCreditsDraft) => void;
}

export function PersonCreditsFields({ people, draft, disabled, onChange }: PersonCreditsFieldsProps) {
  const nameById = new Map(people.map((person) => [person.id, person.name]));

  function changePeople(userIds: string[]) {
    // Quien sale de la selección pierde su cantidad: si vuelve, empieza de cero.
    const custom = Object.fromEntries(Object.entries(draft.custom).filter(([id]) => userIds.includes(id)));
    onChange({ ...draft, userIds, custom });
  }

  function changeCreditsFor(userId: string, credits: number | null) {
    // El campo avisa también al salir sin cambiar nada: eso no fija la cantidad.
    if (credits === creditsFor(draft, userId)) return;
    const others = Object.fromEntries(Object.entries(draft.custom).filter(([id]) => id !== userId));
    onChange({ ...draft, custom: credits === draft.shared ? others : { ...others, [userId]: credits } });
  }

  return (
    <>
      <Field
        label="Personas"
        required
        description="Salen las personas activas que gastan con esta regla. Quien tiene una regla propia no aparece."
      >
        <MultiSelect
          options={people.map((person) => ({ value: person.id, label: person.name, description: person.email }))}
          value={draft.userIds}
          onValueChange={changePeople}
          disabled={disabled}
          placeholder="Elegir una o varias personas"
          searchPlaceholder="Buscar persona…"
          emptyMessage="No hay personas de esta regla con ese nombre."
        />
      </Field>
      <Field label="Créditos para cada persona" required>
        <NumberField
          value={draft.shared}
          onValueChange={(shared) => onChange({ ...draft, shared })}
          min={1}
          step={1}
          disabled={disabled}
          placeholder="Ej. 200"
        />
      </Field>
      {draft.userIds.length > 1 && (
        <fieldset className="space-y-2">
          <legend className="text-sm font-medium text-foreground">¿Alguien necesita una cantidad distinta?</legend>
          {draft.userIds.map((userId) => (
            <div key={userId} className="flex items-center justify-between gap-3">
              <span className="min-w-0 flex-1 truncate text-sm text-foreground">{nameById.get(userId)}</span>
              <div className="w-36 shrink-0">
                <NumberField
                  size="sm"
                  aria-label={`Créditos para ${nameById.get(userId) ?? 'esta persona'}`}
                  value={creditsFor(draft, userId)}
                  onValueChange={(credits) => changeCreditsFor(userId, credits)}
                  min={1}
                  step={1}
                  disabled={disabled}
                />
              </div>
            </div>
          ))}
        </fieldset>
      )}
    </>
  );
}
