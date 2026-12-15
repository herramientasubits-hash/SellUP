"use client";

import * as React from "react";
import Link from "next/link";
import { cn } from "@/lib/utils";
import { ChevronRight } from "@/icons";
import { Skeleton } from "@/components/ui/skeleton";
import { formatUSD } from "@/lib/format-money";
import { formatInAppZone } from "@/lib/format-date";
import { getMyCreditUsage } from "@/modules/my-credits/actions";
import { toneForPercent, type MyCreditsResult, type MyCreditsRow, type MyCreditsTone } from "@/modules/my-credits/core";

/** Mientras la pestaña siga abierta, abrir y cerrar el menú no vuelve a consultar. */
export const MY_CREDITS_CACHE_MS = 60_000;

let cache: { at: number; data: MyCreditsResult } | null = null;
let inflight: Promise<MyCreditsResult | null> | null = null;

/** Sólo para pruebas. */
export function resetMyCreditsCache() {
  cache = null;
  inflight = null;
}

function freshCache(): MyCreditsResult | null {
  return cache && Date.now() - cache.at < MY_CREDITS_CACHE_MS ? cache.data : null;
}

/** Una sola consulta a la vez: la precarga y el panel comparten la misma. */
function loadMyCredits(): Promise<MyCreditsResult | null> {
  const hit = freshCache();
  if (hit) return Promise.resolve(hit);
  if (!inflight) {
    inflight = getMyCreditUsage()
      .then((data) => {
        if (data) cache = { at: Date.now(), data };
        return data;
      })
      .finally(() => {
        inflight = null;
      });
  }
  return inflight;
}

/** Precarga (al pasar por la marca): sin efectos si ya hay datos frescos o en camino. */
export function prefetchMyCredits(): void {
  loadMyCredits().catch(() => {
    // El panel vuelve a intentarlo y enseña el error si sigue fallando.
  });
}

const countFormat = new Intl.NumberFormat("es-CO", { maximumFractionDigits: 0 });

export function formatMyCreditsAmount(row: Pick<MyCreditsRow, "unit">, value: number): string {
  return row.unit === "usd" ? formatUSD(value) : countFormat.format(Math.round(value));
}

/** «noviembre»: el mes del período (en UTC, como lo cuenta el presupuesto). */
export function myCreditsMonthLabel(periodStart: string): string {
  return new Intl.DateTimeFormat("es-CO", { month: "long", timeZone: "UTC" }).format(new Date(periodStart));
}

/** «30 de nov, 7:00 p. m.»: cuándo se renueva, en hora de Colombia. */
export function myCreditsRenewalLabel(periodEnd: string): string {
  const day = formatInAppZone(periodEnd, { day: "numeric", month: "short" });
  const time = formatInAppZone(periodEnd, { hour: "numeric", minute: "2-digit" });
  return `${day.replace(".", "")}, ${time}`;
}

const TONE_TO_STROKE: Record<MyCreditsTone, string> = {
  normal: "stroke-primary",
  warning: "stroke-warning",
  danger: "stroke-destructive",
};

/**
 * Anillo de consumo (port de Thema `workspaceUsage.tsx`): «cuánto llevas de lo
 * que tienes» se lee de un vistazo. Sin tope ni saldo de cuenta, el anillo queda vacío y dice «—».
 */
export function UsageRing({ percent, tone, label }: { percent: number | null; tone: MyCreditsTone; label: string }) {
  const pct = percent === null ? null : Math.max(0, Math.round(percent));
  // Arranca en cero y se llena hasta su valor al aparecer.
  const [shown, setShown] = React.useState(false);
  React.useEffect(() => {
    const frame = requestAnimationFrame(() => setShown(true));
    return () => cancelAnimationFrame(frame);
  }, []);
  const r = 15;
  const c = 2 * Math.PI * r;
  const arc = pct === null || !shown ? 0 : (Math.min(100, pct) / 100) * c;
  return (
    <span
      role="img"
      aria-label={pct === null ? `${label}: sin tope propio` : `${label}: ${pct} % usado`}
      className="relative flex size-11 shrink-0 items-center justify-center"
    >
      <svg viewBox="0 0 36 36" className="size-11 -rotate-90" aria-hidden>
        <circle cx="18" cy="18" r={r} fill="none" strokeWidth="3" className="stroke-border/60" />
        {pct !== null && pct > 0 && (
          <circle
            cx="18"
            cy="18"
            r={r}
            fill="none"
            strokeWidth="3"
            strokeLinecap="round"
            strokeDasharray={`${arc} ${c}`}
            className={cn(TONE_TO_STROKE[tone], "transition-[stroke-dasharray] duration-700 ease-out motion-reduce:transition-none")}
          />
        )}
      </svg>
      <span aria-hidden className="absolute text-xs font-semibold tabular-nums text-foreground">
        {/* Con tres cifras el «%» ya no cabe en el anillo. */}
        {pct === null ? "—" : pct >= 100 ? String(pct) : `${pct}%`}
      </span>
    </span>
  );
}

/** Lo que dice la fila bajo el nombre y el % del anillo. */
export function describeCreditsRow(row: MyCreditsRow): { detail: string; percent: number | null; tone: MyCreditsTone; note: string | null } {
  const amount = (v: number) => formatMyCreditsAmount(row, v);
  if (row.limit !== null) {
    const extras: string[] = [];
    if (row.extras?.grantsForUser) extras.push(`${amount(row.extras.grantsForUser)} aprobados para ti`);
    if (row.extras?.carriedIn) extras.push(`${amount(row.extras.carriedIn)} del mes anterior`);
    if (row.extras?.topUps) extras.push(`${amount(row.extras.topUps)} de recarga`);
    const notes: string[] = [];
    if (row.shared && row.ownUsed !== null) notes.push(`Cupo de equipo · tú usaste ${amount(row.ownUsed)}`);
    if (extras.length > 0) notes.push(`Incluye ${extras.join(", ")}`);
    return {
      detail: `${amount(row.used)} de ${amount(row.limit)}`,
      percent: row.percent,
      tone: row.tone,
      note: notes.length > 0 ? notes.join(" · ") : null,
    };
  }
  if (row.account) {
    const { account } = row;
    const accountAmount = (v: number) => formatMyCreditsAmount({ unit: account.unit ?? "credits" }, v);
    const percent = (account.used / account.total) * 100;
    const remaining = Math.max(0, account.total - account.used);
    // Del proveedor: su ciclo. De Integraciones: lo cargado para el mes en SellUp.
    const label = account.source === "sellup" ? "SellUp este mes" : "Cuenta";
    return {
      detail: `${label}: ${accountAmount(account.used)} de ${accountAmount(account.total)}`,
      percent,
      tone: toneForPercent(percent),
      note: `Quedan ${accountAmount(remaining)} · tú usaste ${amount(row.used)} este mes`,
    };
  }
  return { detail: `${amount(row.used)} este mes`, percent: null, tone: "normal", note: null };
}

function CreditsRow({ row }: { row: MyCreditsRow }) {
  const { detail, percent, tone, note } = describeCreditsRow(row);
  const askMore = row.exhausted && row.onExceed === "require_approval";

  const body = (
    <>
      <UsageRing percent={percent} tone={tone} label={row.displayName} />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-medium text-foreground">{row.displayName}</span>
        <span
          className={cn(
            "block text-xs tabular-nums text-pretty",
            tone === "danger" ? "font-semibold text-destructive" : "text-text-muted",
          )}
        >
          {detail}
        </span>
        {note && <span className="block text-xs tabular-nums text-pretty text-text-muted">{note}</span>}
        {row.exhausted &&
          (askMore ? (
            <span className="block text-xs font-semibold text-primary">Sin créditos · Pedir más créditos</span>
          ) : row.onExceed === "block" ? (
            <span className="block text-xs font-semibold text-destructive">Sin créditos este mes, habla con tu líder</span>
          ) : (
            <span className="block text-xs font-semibold text-destructive">Llegaste al límite de este mes</span>
          ))}
      </span>
      {askMore && <ChevronRight aria-hidden className="size-4 shrink-0 text-text-muted" />}
    </>
  );

  const className = "flex w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-left";
  return (
    <li data-provider={row.providerKey}>
      {askMore ? (
        <Link href="/credit-approvals" className={cn(className, "outline-none transition-colors hover:bg-accent focus-visible:bg-accent")}>
          {body}
        </Link>
      ) : (
        <div className={className}>{body}</div>
      )}
    </li>
  );
}

/** La lista ya cargada (presentacional): filas con anillo, avisos y renovación. */
export function MyCreditsList({ data }: { data: MyCreditsResult }) {
  return (
    <>
      {data.rows.length === 0 ? (
        <p className="px-2.5 text-xs text-text-muted">Este mes aún no has usado créditos.</p>
      ) : (
        <ul className="flex flex-col gap-0.5">
          {data.rows.map((row) => (
            <CreditsRow key={row.providerKey} row={row} />
          ))}
        </ul>
      )}
      {data.partial && <p className="px-2.5 text-xs text-text-muted">Alguna fuente no se pudo leer; puede faltar consumo.</p>}
      <p className="px-2.5 text-xs text-text-muted">Se renueva el {myCreditsRenewalLabel(data.periodEnd)}</p>
    </>
  );
}

const SKELETON_ROWS = 3;
// Dentro del menú el fondo es `--popover`, que en oscuro es igual a `--muted`
// (el gris del Skeleton): ahí no se veía. Un velo del texto se ve en ambos temas.
const SKELETON_TONE = "bg-foreground/10";

/** Mientras carga: filas con la misma forma (anillo + dos líneas), sin saltos al llegar. */
export function MyCreditsSkeleton() {
  return (
    <ul aria-busy="true" aria-label="Cargando tus créditos" className="flex flex-col gap-0.5">
      {Array.from({ length: SKELETON_ROWS }, (_, i) => (
        <li key={i} className="flex items-center gap-2.5 px-2.5 py-2">
          <Skeleton className={cn("size-11 shrink-0 rounded-full", SKELETON_TONE)} />
          <span className="flex min-w-0 flex-1 flex-col gap-1.5">
            <Skeleton className={cn("h-3.5 w-24", SKELETON_TONE)} />
            <Skeleton className={cn("h-3 w-32", SKELETON_TONE)} />
          </span>
        </li>
      ))}
    </ul>
  );
}

/**
 * «Mis créditos · {mes}» dentro del menú de SellUp (la marca). Se monta al abrir
 * el menú y consulta en ese momento; un fallo aquí no tumba el menú.
 */
export function MyCreditsPanel() {
  const [state, setState] = React.useState<
    { status: "loading" } | { status: "error" } | { status: "ready"; data: MyCreditsResult }
  >(() => {
    const hit = freshCache();
    return hit ? { status: "ready", data: hit } : { status: "loading" };
  });

  // Sólo pone estado DESPUÉS de la consulta: el «cargando» inicial ya viene del useState.
  const fetchUsage = React.useCallback(async () => {
    try {
      const data = await loadMyCredits();
      if (!data) {
        setState({ status: "error" });
        return;
      }
      setState({ status: "ready", data });
    } catch {
      setState({ status: "error" });
    }
  }, []);

  const startedLoading = React.useRef(state.status === "loading");
  React.useEffect(() => {
    // Sólo al montar (con el menú abierto); el reintento lo pide la persona.
    if (startedLoading.current) void fetchUsage();
  }, [fetchUsage]);

  const retry = () => {
    setState({ status: "loading" });
    void fetchUsage();
  };

  const title =
    state.status === "ready" ? `Mis créditos · ${myCreditsMonthLabel(state.data.periodStart)}` : "Mis créditos";

  return (
    <section aria-label="Mis créditos" className="space-y-1 py-1">
      <p className="px-2.5 text-xs font-semibold text-foreground">{title}</p>

      {state.status === "loading" && <MyCreditsSkeleton />}

      {state.status === "error" && (
        <div className="flex items-center justify-between gap-2 px-2.5 text-xs text-text-muted">
          <span>No pudimos cargar tus créditos.</span>
          <button
            type="button"
            className="font-semibold text-primary hover:underline"
            onClick={(event) => {
              // Que el clic no cierre el menú.
              event.preventDefault();
              event.stopPropagation();
              retry();
            }}
          >
            Reintentar
          </button>
        </div>
      )}

      {state.status === "ready" && <MyCreditsList data={state.data} />}
    </section>
  );
}
