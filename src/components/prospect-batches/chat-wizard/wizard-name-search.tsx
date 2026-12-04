'use client';

// A1-NAME-SEARCH-1 — «Empresas por nombre»: se escriben una o varias empresas, Rumbo arma
// la ficha de cada una (la misma de «Competidores»), la persona confirma cuáles son y
// entran a «Por revisar» por el mismo camino que «Importar prospectos» (número fiscal,
// HubSpot, duplicados, enriquecimiento y rescate con Claude).

import * as React from 'react';
import Link from 'next/link';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Textarea } from '@/components/ui/textarea';
import { ChatThinking } from '@/components/chat';
import { SearchableSelect, type SearchableSelectOption } from '@/components/forms/searchable-select';
import { getFlagEmoji } from '@/components/accounts/account-form-helpers';
import { readCreateImportBatchResponse } from '@/components/prospect-batches/import-candidates-helpers';
import { LATAM_COUNTRIES } from '@/modules/prospect-batches/types';
import { resolveCompetitorReferenceAction } from '@/modules/prospect-batches/competitor-search/actions';
import {
  NAME_SEARCH_CONCURRENCY,
  NAME_SEARCH_MAX_COMPANIES,
  buildNameSearchImportBody,
  nameSearchMatchMissingIndustry,
  parseNameSearchInput,
  type NameSearchMatch,
} from '@/modules/prospect-batches/name-search/name-search';

export const NAME_SEARCH_OPTION = {
  value: 'name_search',
  label: 'Empresas por nombre',
  description: 'Escribe una o varias empresas: las busco, confirmas cuáles son y entran a «Por revisar» como las demás.',
} as const;

type TitleRef = React.Ref<HTMLHeadingElement>;

type Lookup =
  | { query: string; status: 'found'; match: NameSearchMatch; selected: boolean }
  | { query: string; status: 'not_found'; message: string };

type PanelState =
  | { status: 'asking'; error: string | null }
  | { status: 'resolving'; since: number; done: number; total: number }
  | { status: 'confirming'; lookups: Lookup[]; error: string | null }
  | { status: 'submitting'; since: number; lookups: Lookup[] }
  | { status: 'done'; batchId: string; created: number; pendingRevalidation: number };

const NOT_FOUND_FALLBACK = 'No pude buscar esta empresa. Intenta de nuevo.';

/** Arma las fichas de a `NAME_SEARCH_CONCURRENCY`, en el orden escrito. */
async function resolveAll(names: readonly string[], onProgress: (done: number) => void): Promise<Lookup[]> {
  const results: Lookup[] = new Array(names.length);
  let next = 0;
  let done = 0;
  async function worker() {
    while (next < names.length) {
      const index = next++;
      const query = names[index];
      try {
        const result = await resolveCompetitorReferenceAction({ query, purpose: 'name_search' });
        results[index] = result.ok
          ? { query, status: 'found', match: { query, card: result.reference, industryId: null }, selected: true }
          : { query, status: 'not_found', message: result.message };
      } catch {
        results[index] = { query, status: 'not_found', message: NOT_FOUND_FALLBACK };
      }
      done += 1;
      onProgress(done);
    }
  }
  await Promise.all(Array.from({ length: Math.min(NAME_SEARCH_CONCURRENCY, names.length) }, worker));
  return results;
}

export function NameSearchPanel({
  onBack,
  titleRef,
  industryOptions,
}: {
  onBack: () => void;
  titleRef: TitleRef;
  industryOptions: SearchableSelectOption[];
}) {
  const [state, setState] = React.useState<PanelState>({ status: 'asking', error: null });
  const [text, setText] = React.useState('');
  const parsed = React.useMemo(() => parseNameSearchInput(text), [text]);
  const industries = React.useMemo(
    () => industryOptions.map((option) => ({ id: option.value, name: option.label })),
    [industryOptions],
  );

  const search = React.useCallback(async () => {
    if (parsed.names.length === 0) {
      setState({ status: 'asking', error: 'Escribe al menos una empresa.' });
      return;
    }
    const since = Date.now();
    const total = parsed.names.length;
    setState({ status: 'resolving', since, done: 0, total });
    const lookups = await resolveAll(parsed.names, (done) => setState({ status: 'resolving', since, done, total }));
    setState({ status: 'confirming', lookups, error: null });
  }, [parsed.names]);

  const submit = React.useCallback(async (lookups: Lookup[]) => {
    const matches = lookups.flatMap((l) => (l.status === 'found' && l.selected ? [l.match] : []));
    if (matches.length === 0) return;
    setState({ status: 'submitting', since: Date.now(), lookups });
    try {
      const res = await fetch('/api/prospect-batches/create-import-batch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(buildNameSearchImportBody(matches, industries)),
      });
      const outcome = readCreateImportBatchResponse(res.ok, await res.json().catch(() => null));
      if (!outcome.ok) {
        setState({ status: 'confirming', lookups, error: outcome.message });
        return;
      }
      setState({
        status: 'done',
        batchId: outcome.batchId,
        created: outcome.candidatesCreated,
        pendingRevalidation: outcome.pendingRevalidationCount,
      });
    } catch {
      setState({ status: 'confirming', lookups, error: 'No pude agregar las empresas. Intenta de nuevo.' });
    }
  }, [industries]);

  if (state.status === 'resolving') {
    return (
      <ChatThinking
        label={`Buscando las empresas en la web… ${state.done} de ${state.total}`}
        since={state.since}
      />
    );
  }

  if (state.status === 'submitting') {
    return <ChatThinking label="Agregando a «Por revisar»: reviso número fiscal, HubSpot y duplicados…" since={state.since} />;
  }

  if (state.status === 'done') {
    return (
      <section aria-label="Resultado de la búsqueda por nombre" className="flex flex-col gap-3">
        <Alert variant="success" role="status">
          <AlertTitle>
            {state.created === 1 ? '1 empresa en «Por revisar»' : `${state.created} empresas en «Por revisar»`}
          </AlertTitle>
          <AlertDescription className="text-sm">
            Pasaron por la misma revisión que las demás búsquedas: número fiscal, HubSpot, duplicados y quién la tiene.
            {state.pendingRevalidation > 0
              ? ` ${state.pendingRevalidation} quedaron sin validar: revalida la búsqueda.`
              : ''}
          </AlertDescription>
        </Alert>
        <div className="flex flex-wrap items-center gap-2">
          <Button asChild size="sm">
            <Link href={`/prospect-batches/${state.batchId}`}>Ver la búsqueda</Link>
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => {
              setText('');
              setState({ status: 'asking', error: null });
            }}
          >
            Buscar otras
          </Button>
          <Button type="button" size="sm" variant="ghost" onClick={onBack}>
            Volver a las opciones
          </Button>
        </div>
      </section>
    );
  }

  if (state.status === 'confirming') {
    return (
      <NameSearchConfirm
        lookups={state.lookups}
        error={state.error}
        titleRef={titleRef}
        industryOptions={industryOptions}
        onChange={(lookups) => setState({ status: 'confirming', lookups, error: null })}
        onEdit={() => setState({ status: 'asking', error: null })}
        onSubmit={(lookups) => void submit(lookups)}
      />
    );
  }

  const extra = [
    parsed.overflow > 0 ? `Sólo se buscan las primeras ${NAME_SEARCH_MAX_COMPANIES}.` : null,
    parsed.invalid > 0 ? `${parsed.invalid} muy corta${parsed.invalid === 1 ? '' : 's'}, no se busca${parsed.invalid === 1 ? '' : 'n'}.` : null,
  ].filter(Boolean);

  return (
    <section aria-label="Empresas por nombre" className="rounded-2xl border border-border/60 bg-card shadow-card">
      <div className="flex flex-col gap-1 px-4 pt-4">
        <h3 ref={titleRef} tabIndex={-1} className="text-base font-semibold text-foreground outline-none">
          ¿Qué empresas busco?
        </h3>
        <p className="text-sm text-muted-foreground">
          Escribe su nombre o su web, una por línea (o separadas por comas). Hasta {NAME_SEARCH_MAX_COMPANIES}.
        </p>
      </div>
      <div className="flex flex-col gap-2 px-4 pt-3">
        <Textarea
          aria-label="Empresas a buscar"
          value={text}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
              event.preventDefault();
              void search();
            }
          }}
          placeholder={'Grupo Puntacana\nAlpina\npostobon.com'}
          rows={4}
          maxLength={3000}
        />
        <p className="text-xs text-muted-foreground" aria-live="polite">
          {parsed.names.length === 1 ? '1 empresa' : `${parsed.names.length} empresas`}
          {extra.length > 0 ? ` · ${extra.join(' ')}` : ''}
        </p>
        {state.error && (
          <Alert variant="warning" role="alert">
            <AlertDescription className="text-xs">{state.error}</AlertDescription>
          </Alert>
        )}
      </div>
      <footer className="flex items-center justify-end gap-2 px-4 pb-3 pt-3">
        <Button type="button" variant="ghost" size="sm" onClick={onBack}>
          Volver
        </Button>
        <Button type="button" size="sm" disabled={parsed.names.length === 0} onClick={() => void search()}>
          Buscar
        </Button>
      </footer>
    </section>
  );
}

function NameSearchConfirm({
  lookups,
  error,
  titleRef,
  industryOptions,
  onChange,
  onEdit,
  onSubmit,
}: {
  lookups: Lookup[];
  error: string | null;
  titleRef: TitleRef;
  industryOptions: SearchableSelectOption[];
  onChange: (lookups: Lookup[]) => void;
  onEdit: () => void;
  onSubmit: (lookups: Lookup[]) => void;
}) {
  const found = lookups.filter((l): l is Extract<Lookup, { status: 'found' }> => l.status === 'found');
  const selected = found.filter((l) => l.selected);
  const missingIndustry = selected.filter((l) => nameSearchMatchMissingIndustry(l.match)).length;

  const update = (index: number, patch: (lookup: Extract<Lookup, { status: 'found' }>) => Lookup) =>
    onChange(lookups.map((l, i) => (i === index && l.status === 'found' ? patch(l) : l)));

  return (
    <section aria-label="Confirmar empresas" className="rounded-2xl border border-border/60 bg-card shadow-card">
      <div className="flex flex-col gap-1 px-4 pt-4">
        <h3 ref={titleRef} tabIndex={-1} className="text-base font-semibold text-foreground outline-none">
          {found.length === 0 ? 'No encontré estas empresas' : '¿Son estas?'}
        </h3>
        <p className="text-sm text-muted-foreground">
          {found.length === 0
            ? 'Prueba con su sitio web (por ejemplo, alpina.com).'
            : 'Quita las que no son. Las marcadas entran a «Por revisar».'}
        </p>
      </div>
      <ul className="flex flex-col gap-2 px-4 pt-3">
        {lookups.map((lookup, index) =>
          lookup.status === 'found' ? (
            <FoundRow
              key={`${index}-${lookup.query}`}
              lookup={lookup}
              industryOptions={industryOptions}
              onToggle={(value) => update(index, (l) => ({ ...l, selected: value }))}
              onIndustry={(industryId) => update(index, (l) => ({ ...l, match: { ...l.match, industryId } }))}
            />
          ) : (
            <li
              key={`${index}-${lookup.query}`}
              className="rounded-xl border border-dashed border-border/60 bg-surface-subtle px-3 py-2"
            >
              <p className="text-sm font-medium text-foreground">{lookup.query}</p>
              <p className="text-xs text-muted-foreground">{lookup.message}</p>
            </li>
          ),
        )}
      </ul>
      {(error || missingIndustry > 0) && (
        <div className="px-4 pt-2">
          <Alert variant="warning" role="alert">
            <AlertDescription className="text-xs">
              {error ??
                (missingIndustry === 1
                  ? 'Elige la industria de la empresa marcada que no la tiene.'
                  : `Elige la industria de las ${missingIndustry} empresas marcadas que no la tienen.`)}
            </AlertDescription>
          </Alert>
        </div>
      )}
      <footer className="flex items-center justify-between gap-2 px-4 pb-3 pt-3">
        <span className="text-xs tabular-nums text-muted-foreground">
          {selected.length}/{found.length} marcadas
        </span>
        <div className="flex items-center gap-2">
          <Button type="button" variant="ghost" size="sm" onClick={onEdit}>
            Cambiar nombres
          </Button>
          <Button
            type="button"
            size="sm"
            disabled={selected.length === 0 || missingIndustry > 0}
            onClick={() => onSubmit(lookups)}
          >
            {selected.length === 1 ? 'Agregar 1 a «Por revisar»' : `Agregar ${selected.length} a «Por revisar»`}
          </Button>
        </div>
      </footer>
    </section>
  );
}

function FoundRow({
  lookup,
  industryOptions,
  onToggle,
  onIndustry,
}: {
  lookup: Extract<Lookup, { status: 'found' }>;
  industryOptions: SearchableSelectOption[];
  onToggle: (selected: boolean) => void;
  onIndustry: (industryId: string) => void;
}) {
  const { card } = lookup.match;
  const country = LATAM_COUNTRIES.find((c) => c.code === card.countryCode);
  const industryId = lookup.match.industryId ?? card.industryId;
  const industry = industryOptions.find((option) => option.value === industryId)?.label ?? null;
  const facts = [card.domain, country ? `${getFlagEmoji(country.code)} ${country.name}` : null, card.industryId ? industry : null]
    .filter(Boolean)
    .join(' · ');
  const checkboxId = React.useId();
  return (
    <li className="flex items-start gap-3 rounded-xl border border-border/60 px-3 py-2 transition-colors hover:bg-surface-subtle">
      <Checkbox
        id={checkboxId}
        className="mt-0.5"
        checked={lookup.selected}
        onCheckedChange={(value) => onToggle(value === true)}
      />
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <label htmlFor={checkboxId} className="cursor-pointer text-sm font-medium text-foreground">
          {card.name}
          {card.name.toLowerCase() !== lookup.query.toLowerCase() && (
            <span className="font-normal text-muted-foreground"> · escribiste «{lookup.query}»</span>
          )}
        </label>
        {facts && <p className="text-xs text-muted-foreground">{facts}</p>}
        {card.description && <p className="text-xs text-muted-foreground">{card.description}</p>}
        {card.industryId === null && lookup.selected && (
          <SearchableSelect
            compact
            className="mt-1 max-w-xs"
            options={industryOptions}
            value={lookup.match.industryId ?? undefined}
            onValueChange={onIndustry}
            placeholder="Elige su industria"
            searchPlaceholder="Buscar industria"
          />
        )}
      </div>
    </li>
  );
}
