'use client';

import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Coins, Plus, ScrollText } from '@/icons';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { Textarea } from '@/components/ui/textarea';
import { Field } from '@/components/forms/field';
import { NumberField } from '@/components/forms/number-field';
import { DrawerSection } from '@/components/shared/drawer-section';
import { DrawerShell } from '@/components/shared/drawer-shell';
import { topUpBudgetRule } from '@/modules/budgets/approval-actions';
import {
  getRuleCreditIncreases,
  grantCreditsToPeople,
  type RuleCreditIncreases,
} from '@/modules/budgets/credit-increase-actions';
import type { BudgetRuleRow } from '@/modules/budgets/rule-queries';
import { PERIOD_LABELS } from './budget-rule-display';
import { CreditIncreaseList } from './credit-increase-list';
import {
  creditsFor,
  EMPTY_PERSON_CREDITS,
  PersonCreditsFields,
  type PersonCreditsDraft,
} from './person-credits-fields';

export interface TopUpRuleDrawerProps {
  /** La regla a recargar. `null` mantiene el panel cerrado. */
  rule: BudgetRuleRow | null;
  /** `changed`: se dio, se editó o se quitó algún aumento mientras estuvo abierto. */
  onClose: (changed: boolean) => void;
}

const PERIOD_NOUN: Record<BudgetRuleRow['period_type'], string> = {
  monthly: 'este mes',
  quarterly: 'este trimestre',
  annual: 'este año',
  custom: 'este período',
};

type Audience = 'people' | 'everyone';

const AUDIENCE_LABELS: Record<Audience, string> = {
  people: 'Una o varias personas',
  everyone: 'Todos los que comparten la regla',
};
const AUDIENCES = Object.keys(AUDIENCE_LABELS) as Audience[];

/**
 * «Agregar créditos este mes» a una regla: a personas concretas (cada una con
 * su cantidad) o a todo el pozo, sólo en el período actual. Debajo, lo que ya
 * se dio, para editarlo o quitarlo. El panel sigue abierto después de guardar:
 * así se hacen varios aumentos distintos seguidos.
 */
export function TopUpRuleDrawer({ rule, onClose }: TopUpRuleDrawerProps) {
  const [changed, setChanged] = useState(false);
  const period = rule ? PERIOD_NOUN[rule.period_type] : 'este mes';

  return (
    <DrawerShell
      open={rule !== null}
      onOpenChange={(open) => {
        if (open) return;
        onClose(changed);
        setChanged(false);
      }}
      title={`Agregar créditos ${period}`}
      description={rule ? `${rule.providerDisplayName} · ${rule.scopeLabel} · ${PERIOD_LABELS[rule.period_type]}` : undefined}
      icon={<Plus className="h-4 w-4 text-primary" />}
      size="md"
    >
      {rule && <RuleCreditsPanel key={rule.id} rule={rule} period={period} onChanged={() => setChanged(true)} />}
    </DrawerShell>
  );
}

interface RuleCreditsPanelProps {
  rule: BudgetRuleRow;
  period: string;
  onChanged: () => void;
}

function RuleCreditsPanel({ rule, period, onChanged }: RuleCreditsPanelProps) {
  const [data, setData] = useState<RuleCreditIncreases | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);

  // Sube cada vez que se da, se edita o se quita un aumento: vuelve a leer la lista.
  const [version, setVersion] = useState(0);

  useEffect(() => {
    let cancelled = false;
    getRuleCreditIncreases(rule.id)
      .catch(() => null)
      .then((next) => {
        if (cancelled) return;
        setLoadFailed(next === null);
        if (next) setData(next);
      });
    return () => {
      cancelled = true;
    };
  }, [rule.id, version]);

  function handleChanged() {
    onChanged();
    setVersion((current) => current + 1);
  }

  return (
    <div className="space-y-4">
      {loadFailed && (
        <Alert variant="destructive">
          <AlertDescription>No pudimos leer las personas y los aumentos de esta regla. Cierra el panel y vuelve a abrirlo.</AlertDescription>
        </Alert>
      )}
      <DrawerSection title="Aumento nuevo" icon={Coins}>
        <NewIncreaseForm rule={rule} period={period} people={data?.people ?? null} onSaved={handleChanged} />
      </DrawerSection>
      <DrawerSection
        title={`Aumentos de ${period}`}
        icon={ScrollText}
        badge={data && data.increases.length > 0 ? data.increases.length : undefined}
      >
        {data ? (
          <CreditIncreaseList increases={data.increases} onChanged={handleChanged} />
        ) : (
          !loadFailed && <Skeleton className="h-12 w-full" />
        )}
      </DrawerSection>
    </div>
  );
}

interface NewIncreaseFormProps {
  rule: BudgetRuleRow;
  period: string;
  /** `null` mientras se leen. */
  people: RuleCreditIncreases['people'] | null;
  onSaved: () => void;
}

function NewIncreaseForm({ rule, period, people, onSaved }: NewIncreaseFormProps) {
  // Una regla de una sola persona no tiene a quién elegir.
  const isShared = rule.scope_type !== 'user';
  const [audience, setAudience] = useState<Audience>(isShared ? 'people' : 'everyone');
  const [draft, setDraft] = useState<PersonCreditsDraft>(EMPTY_PERSON_CREDITS);
  const [poolCredits, setPoolCredits] = useState<number | null>(null);
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const entries = draft.userIds.map((userId) => ({ userId, credits: creditsFor(draft, userId) ?? 0 }));
  const total = audience === 'everyone' ? (poolCredits ?? 0) : entries.reduce((sum, entry) => sum + entry.credits, 0);
  const isComplete = audience === 'everyone'
    ? total > 0
    : entries.length > 0 && entries.every((entry) => entry.credits > 0);

  async function handleSubmit() {
    setSaving(true);
    setError(null);
    try {
      const result = audience === 'everyone'
        ? await topUpBudgetRule({ ruleId: rule.id, credits: total, note })
        : await grantCreditsToPeople({ ruleId: rule.id, entries, note });
      if (result.success) {
        toast.success(
          audience === 'everyone' || entries.length === 1
            ? `Agregaste ${total.toLocaleString('es-CO')} créditos.`
            : `Agregaste créditos a ${entries.length} personas (${total.toLocaleString('es-CO')} en total).`,
        );
        setDraft(EMPTY_PERSON_CREDITS);
        setPoolCredits(null);
        setNote('');
        onSaved();
      } else {
        setError(result.error ?? 'No pudimos guardar el aumento.');
      }
    } catch {
      setError('No pudimos guardar el aumento. Vuelve a probar.');
    }
    setSaving(false);
  }

  return (
    <div className="space-y-4">
      {isShared && (
        <Field label="Para quién">
          <Select value={audience} onValueChange={(next) => setAudience(next as Audience)} items={AUDIENCE_LABELS}>
            <SelectTrigger className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {AUDIENCES.map((key) => (
                <SelectItem key={key} value={key}>{AUDIENCE_LABELS[key]}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
      )}

      {audience === 'people' ? (
        <PersonCreditsFields people={people ?? []} draft={draft} disabled={saving || people === null} onChange={setDraft} />
      ) : (
        <Field label="Créditos a agregar" required>
          <NumberField value={poolCredits} onValueChange={setPoolCredits} min={1} step={1} disabled={saving} placeholder="Ej. 500" />
        </Field>
      )}

      <Field label="Motivo (opcional)" description="Queda guardado con el aumento.">
        <Textarea
          rows={2}
          value={note}
          onChange={(event) => setNote(event.target.value)}
          placeholder="Ej. campaña de fin de mes"
          className="w-full resize-none"
        />
      </Field>

      <p className="text-xs leading-relaxed text-muted-foreground">
        {audience === 'people'
          ? `Suman sólo para cada persona elegida y sólo ${period}. El límite de la regla no cambia y lo que gasten sigue contando en ella.`
          : `Suman al límite de la regla sólo ${period}, para todos los que la comparten.`}
        {' '}Lo que no se use pasa a la reserva del siguiente período.
      </p>

      {error && (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}

      <div className="flex justify-end">
        <Button type="button" onClick={handleSubmit} disabled={!isComplete || saving}>
          {saving ? 'Guardando…' : 'Agregar créditos'}
        </Button>
      </div>
    </div>
  );
}
