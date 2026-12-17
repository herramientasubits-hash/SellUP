'use client';

import * as React from 'react';
import Link from 'next/link';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { ArrowLeft } from '@/icons';
import { ChatQuestionPanel, ChatThinking, type ChatQuestionOptionDetail } from '@/components/chat';
import { getFlagEmoji } from '@/components/accounts/account-form-helpers';
import { LATAM_COUNTRIES } from '@/modules/prospect-batches/types';
import {
  CORPORATE_TREE_BRANCHES,
  CORPORATE_TREE_BRANCH_DESCRIPTIONS,
  CORPORATE_TREE_RELATION_LABELS,
  isCorporateTreeBranch,
  type CorporateTreeBranch,
} from '@/modules/prospect-batches/corporate-tree/corporate-tree-types';
import {
  RUMBO_BULK_MAX_COMPANIES,
  RUMBO_BULK_MAX_COMPETITOR_COUNTRIES,
  describeRumboBulkSelectionSkips,
  describeRumboBulkSummary,
  parseRumboBulkTable,
  rumboBulkRunTitle,
  rumboCompanyCountOptions,
  type RumboBulkAnswers,
  type RumboBulkMode,
  type RumboBulkSelection,
} from '@/modules/prospect-batches/rumbo-bulk/rumbo-bulk-core';
import { createRumboBulkGroup } from '@/modules/prospect-batches/rumbo-bulk/rumbo-bulk-client';
import { rumboBulkRunHref } from '@/modules/prospect-batches/rumbo-bulk/rumbo-bulk-view';

type TitleRef = React.Ref<HTMLHeadingElement>;

/**
 * Propuesta 15-12 (sección 1) — la pregunta nueva al entrar a Árbol, Competidores,
 * Proveedores o Enriquecer: «¿Para cuántas empresas?». «Para una empresa» sigue
 * exactamente igual.
 */
export function CompanyCountQuestion({
  mode,
  titleRef,
  onOne,
  onBulk,
  onBack,
}: {
  mode: RumboBulkMode;
  titleRef: TitleRef;
  onOne: () => void;
  onBulk: () => void;
  onBack: () => void;
}) {
  return (
    <ChatQuestionPanel
      aria-label="¿Para cuántas empresas?"
      title="¿Para cuántas empresas?"
      titleRef={titleRef}
      options={rumboCompanyCountOptions(mode)}
      onAnswer={(value) => (value === 'bulk' ? onBulk() : onOne())}
      onBack={onBack}
      backLabel="Volver"
    />
  );
}

const COUNTRY_OPTIONS: readonly ChatQuestionOptionDetail[] = LATAM_COUNTRIES.map((c) => ({
  value: c.code,
  label: `${getFlagEmoji(c.code)} ${c.name}`,
}));
const ALL_COUNTRY_CODES = LATAM_COUNTRIES.map((c) => c.code);
const EACH_COUNTRY = '__each__';
const CHOOSE_COUNTRIES = '__choose__';

const BRANCH_OPTIONS: readonly ChatQuestionOptionDetail[] = CORPORATE_TREE_BRANCHES.map((branch) => ({
  value: branch,
  label: CORPORATE_TREE_RELATION_LABELS[branch],
  description: CORPORATE_TREE_BRANCH_DESCRIPTIONS[branch],
}));

const countryName = (code: string) => LATAM_COUNTRIES.find((c) => c.code === code)?.name ?? code;

type Step =
  | 'table'
  | 'branches'
  | 'tree_countries'
  | 'country_mode'
  | 'countries'
  | 'criteria'
  | 'summary'
  | 'launching'
  | 'launched';

const TABLE_PLACEHOLDER = 'Company ID\tNombre\n50517964104\tGrupo Bimbo\n61234567890\n\tEmpresa 4';

/**
 * Sección 2 a 4 — «[Proceso] para empresas por lotes»: la tabla (pegar desde Sheets/Excel),
 * «Siguiente» de una vez (la búsqueda por ID y nombre es interna), las mismas preguntas
 * de la opción sin la de qué empresa, y el resumen con costo una sola vez.
 */
export function RumboBulkFlow({
  mode,
  catalogVersion,
  titleRef,
  onBack,
  selection = null,
}: {
  mode: RumboBulkMode;
  catalogVersion: string;
  titleRef: TitleRef;
  /** Vuelve a «¿Para cuántas empresas?» (con `selection`: cierra el flujo). */
  onBack: () => void;
  /**
   * Propuesta 17-12 — las empresas marcadas en la Lista de empresas: son la tabla. Se salta
   * el paso de pegarla, no hay tope de 20 (D2) y «Volver» en la primera pregunta cierra.
   */
  selection?: RumboBulkSelection | null;
}) {
  // Al terminar la tabla, la primera pregunta de cada opción (sin la de qué empresa).
  const afterTable = (): Step => {
    if (mode === 'corporate_tree') return 'branches';
    if (mode === 'hubspot_enrichment') return 'summary';
    return 'country_mode';
  };
  const [step, setStep] = React.useState<Step>(() => (selection ? afterTable() : 'table'));
  const [text, setText] = React.useState('');
  const [branches, setBranches] = React.useState<CorporateTreeBranch[]>([...CORPORATE_TREE_BRANCHES]);
  const [countryCodes, setCountryCodes] = React.useState<string[]>(mode === 'corporate_tree' ? ALL_COUNTRY_CODES : []);
  const [countryMode, setCountryMode] = React.useState<'each' | 'fixed'>('each');
  const [criteria, setCriteria] = React.useState<string | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [runId, setRunId] = React.useState<string | null>(null);

  const parsed = React.useMemo(() => parseRumboBulkTable(text), [text]);
  const rows = selection ? selection.rows : parsed.rows;
  const skipsText = selection ? describeRumboBulkSelectionSkips(mode, selection) : null;
  // «Volver» desde la primera pregunta: a la tabla, o (con las marcadas) cierra.
  const backToStart = () => (selection ? onBack() : setStep('table'));

  const answers: RumboBulkAnswers = React.useMemo(() => {
    switch (mode) {
      case 'corporate_tree':
        return { mode, branches, countryCodes };
      case 'competitors':
        return { mode, countryMode, countryCodes: countryMode === 'fixed' ? countryCodes : [], additionalCriteriaRaw: criteria, catalogVersion };
      case 'suppliers':
        return { mode, countryMode, countryCode: countryMode === 'fixed' ? (countryCodes[0] ?? null) : null, catalogVersion };
      case 'hubspot_enrichment':
        return { mode };
    }
  }, [mode, branches, countryCodes, countryMode, criteria, catalogVersion]);

  const launch = () => {
    setError(null);
    try {
      // El grupo queda en este navegador y lo conduce el Centro de procesos (2 a la vez).
      setRunId(createRumboBulkGroup(answers, rows));
      setStep('launched');
    } catch {
      setError('No pude guardar el lote en este navegador. Intenta de nuevo.');
    }
  };

  switch (step) {
    case 'table':
      return (
        <section aria-label="Empresas del lote" className="flex flex-col gap-3 rounded-2xl border border-border/60 bg-card p-4 shadow-card">
          <div className="space-y-1">
            <h3 ref={titleRef} tabIndex={-1} className="text-sm font-semibold text-foreground focus-visible:outline-none">
              Pega las empresas: Company ID y/o nombre
            </h3>
            <p className="text-xs text-muted-foreground">
              Copia dos columnas desde Sheets o Excel (o escribe una empresa por línea). Puede venir sólo el ID, sólo el nombre o
              ambos. Filas vacías se ignoran y repetidas se juntan. Hasta {RUMBO_BULK_MAX_COMPANIES} empresas.
            </p>
          </div>
          <Textarea
            aria-label="Tabla de empresas: Company ID y nombre"
            value={text}
            onChange={(event) => setText(event.target.value)}
            placeholder={TABLE_PLACEHOLDER}
            className="min-h-[160px] font-mono text-xs"
            data-testid="rumbo-bulk-table"
          />
          <p className="text-xs text-muted-foreground" aria-live="polite">
            {rows.length === 0
              ? 'Todavía no hay empresas.'
              : `${rows.length} ${rows.length === 1 ? 'empresa' : 'empresas'}: ${rows.filter((r) => r.hubspotId).length} con ID, ${rows.filter((r) => !r.hubspotId).length} sólo con nombre.`}
          </p>
          {parsed.overLimit && (
            <Alert variant="warning" role="alert">
              <AlertDescription className="text-xs">Máximo {RUMBO_BULK_MAX_COMPANIES} empresas por lote. Quita algunas para seguir.</AlertDescription>
            </Alert>
          )}
          <div className="flex items-center justify-between gap-2">
            <Button type="button" variant="ghost" size="sm" onClick={onBack}>
              <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" /> Volver
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={rows.length === 0 || parsed.overLimit}
              onClick={() => setStep(afterTable())}
              data-testid="rumbo-bulk-next"
            >
              Siguiente
            </Button>
          </div>
        </section>
      );

    case 'branches':
      return (
        <ChatQuestionPanel
          aria-label="Ramas del árbol"
          title="¿Qué ramas busco?"
          description="Valen para todas las empresas del lote. Vienen marcadas las tres."
          titleRef={titleRef}
          mode="multiple"
          options={BRANCH_OPTIONS}
          selected={branches}
          onBack={backToStart}
          onSelectionChange={(values) => setBranches(values.filter(isCorporateTreeBranch))}
          onSubmitSelection={(values) => {
            const picked = values.filter(isCorporateTreeBranch);
            if (picked.length === 0) return;
            setBranches(picked);
            setStep('tree_countries');
          }}
        />
      );

    case 'tree_countries':
      return (
        <ChatQuestionPanel
          aria-label="Países del árbol"
          title="¿En qué países busco?"
          description="Vienen marcados todos; desmarca los que no quieras."
          titleRef={titleRef}
          mode="multiple"
          options={COUNTRY_OPTIONS}
          selected={countryCodes}
          onBack={() => setStep('branches')}
          filterPlaceholder="Filtrar países"
          onSelectionChange={setCountryCodes}
          onSubmitSelection={(values) => {
            if (values.length === 0) return;
            setCountryCodes(values);
            setStep('summary');
          }}
        />
      );

    case 'country_mode':
      return (
        <ChatQuestionPanel
          aria-label="País de la búsqueda"
          title={mode === 'competitors' ? '¿Dónde busco sus competidores?' : '¿Dónde busco sus proveedores?'}
          titleRef={titleRef}
          options={[
            { value: EACH_COUNTRY, label: 'El país de cada empresa', description: 'Recomendado: cada una se busca en su país.' },
            {
              value: CHOOSE_COUNTRIES,
              label: mode === 'competitors' ? `Elegir países (hasta ${RUMBO_BULK_MAX_COMPETITOR_COUNTRIES})` : 'Elegir un país',
              description: 'Los mismos para todas las empresas del lote.',
            },
          ]}
          selected={[countryMode === 'each' ? EACH_COUNTRY : CHOOSE_COUNTRIES]}
          onBack={backToStart}
          onAnswer={(value) => {
            if (value === EACH_COUNTRY) {
              setCountryMode('each');
              setStep(mode === 'competitors' ? 'criteria' : 'summary');
              return;
            }
            setCountryMode('fixed');
            setStep('countries');
          }}
        />
      );

    case 'countries':
      return mode === 'competitors' ? (
        <ChatQuestionPanel
          aria-label="Países de la búsqueda"
          title="¿En qué países busco?"
          description={`Hasta ${RUMBO_BULK_MAX_COMPETITOR_COUNTRIES}: se lanza una búsqueda por país y empresa.`}
          titleRef={titleRef}
          mode="multiple"
          max={RUMBO_BULK_MAX_COMPETITOR_COUNTRIES}
          options={COUNTRY_OPTIONS}
          selected={countryCodes}
          onBack={() => setStep('country_mode')}
          filterPlaceholder="Filtrar países"
          onSelectionChange={setCountryCodes}
          onSubmitSelection={(values) => {
            if (values.length === 0) return;
            setCountryCodes(values.slice(0, RUMBO_BULK_MAX_COMPETITOR_COUNTRIES));
            setStep('criteria');
          }}
        />
      ) : (
        <ChatQuestionPanel
          aria-label="País de la búsqueda"
          title="¿En qué país busco?"
          titleRef={titleRef}
          options={COUNTRY_OPTIONS}
          selected={countryCodes.slice(0, 1)}
          onBack={() => setStep('country_mode')}
          filterPlaceholder="Filtrar países"
          onAnswer={(value) => {
            setCountryCodes([value]);
            setStep('summary');
          }}
        />
      );

    case 'criteria':
      return (
        <ChatQuestionPanel
          aria-label="Criterios adicionales"
          title="¿Algún criterio adicional?"
          description="Opcional. Vale para todas las empresas del lote (por ejemplo: «que vendan a hospitales»)."
          titleRef={titleRef}
          options={[]}
          otherLabel="Criterio"
          otherPlaceholder="Escribe el criterio"
          otherMaxLength={500}
          onOther={(value) => {
            setCriteria(value.trim() || null);
            setStep('summary');
          }}
          onSkip={() => {
            setCriteria(null);
            setStep('summary');
          }}
          skipLabel="Sin criterios"
          onBack={() => setStep(countryMode === 'fixed' ? 'countries' : 'country_mode')}
        />
      );

    case 'summary':
      return (
        <ChatQuestionPanel
          aria-label="Resumen del lote"
          title={rumboBulkRunTitle(mode)}
          description={
            rows.length === 0
              ? `${skipsText ? `${skipsText}. ` : ''}No queda ninguna empresa para buscar.`
              : `${skipsText ? `${skipsText}. ` : ''}${describeRumboBulkSummary(answers, rows.length, countryName)}`
          }
          titleRef={titleRef}
          options={[
            ...(rows.length > 0
              ? [{ value: 'launch', label: 'Buscar', description: 'Cada empresa queda en Búsquedas, aunque tenga otro dueño o no esté en SellUp.' }]
              : []),
            { value: 'back', label: 'Volver' },
          ]}
          onAnswer={(value) => {
            if (value === 'launch') launch();
            else if (mode === 'hubspot_enrichment') backToStart();
            else setStep(mode === 'corporate_tree' ? 'tree_countries' : mode === 'competitors' ? 'criteria' : countryMode === 'fixed' ? 'countries' : 'country_mode');
          }}
          footerNotice={
            error ? (
              <Alert variant="warning" role="alert">
                <AlertDescription className="text-xs">{error}</AlertDescription>
              </Alert>
            ) : undefined
          }
        />
      );

    case 'launching':
      return <ChatThinking label="Guardando el lote…" />;

    case 'launched':
      return (
        <section aria-label="Lote lanzado" className="flex flex-col gap-3">
          <Alert variant="success" role="status">
            <AlertTitle>{rumboBulkRunTitle(mode)} · {rows.length} {rows.length === 1 ? 'empresa' : 'empresas'}</AlertTitle>
            <AlertDescription className="text-sm">
              Rumbo busca 2 empresas a la vez desde el Centro de procesos; puedes cerrar este panel y seguir trabajando. Cada
              empresa queda en Búsquedas con su propia búsqueda. Si cierras SellUp, lo que estaba corriendo termina y el resto
              sigue cuando vuelvas en este navegador.
            </AlertDescription>
          </Alert>
          <div className="flex flex-wrap items-center gap-2">
            {runId && (
              <Button asChild size="sm">
                <Link href={rumboBulkRunHref(runId)}>Ver el lote</Link>
              </Button>
            )}
            <Button type="button" size="sm" variant="ghost" onClick={onBack}>
              Volver a las opciones
            </Button>
          </div>
        </section>
      );
  }
}
