"use client";

import * as React from "react";

import { ThemaTabs } from "@/components/navigation/thema-tabs";

export interface UrlTab {
  id: string;
  label: string;
  /** Cuántos registros hay dentro; se pinta junto al nombre si es mayor que 0. */
  count?: number;
}

export interface UrlTabsProps {
  tabs: readonly UrlTab[];
  /** Lo que venga en la URL. Si no coincide con ninguna pestaña, gana la primera. */
  initialTab?: string;
  /** Nombre del parámetro de la URL donde vive la pestaña. */
  paramName?: string;
  /** Cómo se anuncia el grupo de pestañas a un lector de pantalla. */
  ariaLabel: string;
  /** Los `TabsContent`, uno por pestaña. */
  children: React.ReactNode;
  className?: string;
  /**
   * Antes de cambiar de pestaña (p. ej. notas sin guardar, propuesta 03-12): llama a `proceed`
   * para seguir o no lo llama para quedarse.
   */
  guardChange?: (proceed: () => void) => void;
}

/** Evento de ventana para cambiar de pestaña desde fuera (p. ej. «Revisar en empresa» de Rumbo). */
export const URL_TABS_SELECT_EVENT = "sellup:url-tabs:select";

interface UrlTabsSelectDetail {
  tabId: string;
  paramName: string;
}

/** Pide a las pestañas de la página (las del parámetro `paramName`) que muestren `tabId`. */
export function selectUrlTab(tabId: string, paramName = "tab"): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(
    new window.CustomEvent<UrlTabsSelectDetail>(URL_TABS_SELECT_EVENT, { detail: { tabId, paramName } }),
  );
}

function resolveTab(tabs: readonly UrlTab[], candidate: string | undefined): string {
  const fallback = tabs[0]?.id ?? "";
  return tabs.some((tab) => tab.id === candidate) ? (candidate as string) : fallback;
}

/**
 * UrlTabs — las pestañas del sistema (`ThemaTabs`, nivel `view`) con la pestaña puesta guardada en
 * la URL, para que un enlace compartido o una recarga abran la misma vista.
 *
 * Cambiar de pestaña es instantáneo: no navega ni vuelve a pedir datos, solo
 * reescribe el parámetro con `history.replaceState` (Next lo sincroniza con
 * `useSearchParams`, así que los filtros que escriben en la URL lo conservan).
 * La primera pestaña es la de por defecto y no ensucia la URL.
 *
 * @example
 * <UrlTabs ariaLabel="Secciones" initialTab={params.tab} tabs={[{ id: "resumen", label: "Resumen" }]}>
 *   <TabsContent value="resumen">…</TabsContent>
 * </UrlTabs>
 */
export function UrlTabs({
  tabs,
  initialTab,
  paramName = "tab",
  ariaLabel,
  children,
  className,
  guardChange,
}: UrlTabsProps) {
  const [active, setActive] = React.useState(() => resolveTab(tabs, initialTab));
  const defaultTab = tabs[0]?.id ?? "";

  // Un enlace de la propia página (`?tab=contactos`) llega como un `initialTab`
  // nuevo: se adopta al cambiar, sin pisar lo que la persona eligió a mano.
  const [adoptedInitialTab, setAdoptedInitialTab] = React.useState(initialTab);
  if (adoptedInitialTab !== initialTab) {
    setAdoptedInitialTab(initialTab);
    setActive(resolveTab(tabs, initialTab));
  }

  const applyChange = React.useCallback(
    (value: string) => {
      const next = resolveTab(tabs, value);
      setActive(next);

      const url = new URL(window.location.href);
      if (next === defaultTab) {
        url.searchParams.delete(paramName);
      } else {
        url.searchParams.set(paramName, next);
      }
      window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`);
    },
    [tabs, defaultTab, paramName],
  );

  const handleChange = React.useCallback(
    (value: string) => {
      if (guardChange && resolveTab(tabs, value) !== active) guardChange(() => applyChange(value));
      else applyChange(value);
    },
    [guardChange, tabs, active, applyChange],
  );

  // Cambio de pestaña pedido desde fuera, sin navegar (Bryan 01-12).
  React.useEffect(() => {
    const onSelect = (event: Event) => {
      const detail = (event as CustomEvent<UrlTabsSelectDetail>).detail;
      if (!detail || detail.paramName !== paramName) return;
      if (!tabs.some((tab) => tab.id === detail.tabId)) return;
      handleChange(detail.tabId);
    };
    window.addEventListener(URL_TABS_SELECT_EVENT, onSelect);
    return () => window.removeEventListener(URL_TABS_SELECT_EVENT, onSelect);
  }, [tabs, paramName, handleChange]);

  return (
    <ThemaTabs
      variant="view"
      fitContent
      tabs={tabs.map((tab) => ({ id: tab.id, label: tab.label, badge: tab.count }))}
      activeTabId={active}
      onTabChange={handleChange}
      listLabel={ariaLabel}
      listClassName="mb-4"
      className={className}
    >
      {children}
    </ThemaTabs>
  );
}
