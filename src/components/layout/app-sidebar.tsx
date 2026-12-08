"use client";

import * as React from "react";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { ChevronDown, ChevronsUpDown } from "@/icons";
import { cn } from "@/lib/utils";
import type { NavAccessContext } from "@/config/navigation";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { useSidebar } from "@/components/layout/sidebar-context";
import { SidebarIconRail } from "@/components/layout/sidebar-icon-rail";
import { PersonalizationMenu } from "@/components/layout/personalization-menu";
import { MyCreditsPanel, prefetchMyCredits } from "@/components/layout/my-credits-panel";
import { DropdownMenuSeparator } from "@/components/ui/dropdown-menu";
import { ExtendedSearchMenuItem } from "@/components/contact-enrichment/extended-search/extended-search-menu-item";
import { WorkspaceMenu } from "@/components/layout/workspace-menu";
import { GUIDE_MARK, SUB_ROW, SUB_ROW_ACTIVE } from "@/components/layout/sidebar-row-styles";
import { AccountViewsNav, isAccountsSubViewUrl } from "@/components/layout/account-views-nav";
import {
  buildSidebarNav,
  buildWorkspaceSettingsGroups,
  resolveActiveSidebarNode,
  type SidebarNavChild,
  type SidebarNavRoot,
} from "@/components/layout/sidebar-nav";

const PRODUCT_NAME = "SellUp";
/** La sección Empresas del menú (lleva los grupos «Estados» y «Tus vistas»). */
const ACCOUNTS_ROOT_ID = "/accounts";
const PRODUCT_TAGLINE = "Inteligencia comercial";
const SETTINGS_ALL = { label: "Toda la configuración", href: "/settings" } as const;
const BRAND_MENU_LABEL = `${PRODUCT_NAME}: personalización y configuración`;

interface AppSidebarProps {
  className?: string;
  navAccess: NavAccessContext;
  /**
   * Siempre desplegado y sin riel: el menú dentro del cajón del móvil, donde
   * contraerlo no tiene sentido.
   */
  forceExpanded?: boolean;
  /** Tras elegir un destino (el cajón del móvil se cierra). */
  onNavigate?: () => void;
}

/**
 * El logo de SellUp (dueña 10-11): la U de «Up» es un imán que atrae puntos
 * —empresas, contactos— hacia adentro. Las puntas del imán van más tenues y los
 * puntos bajan creciendo, como si llegaran. Toma el color del texto (currentColor).
 */
export function SellUpMark({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 48 48"
      fill="none"
      stroke="currentColor"
      strokeLinecap="round"
      aria-hidden="true"
      data-mark="sellup"
      className={cn("size-[72%]", className)}
    >
      <path d="M14 22 V30 A10 10 0 0 0 34 30 V22" strokeWidth="7" />
      <path d="M14 15 V19.5 M34 15 V19.5" strokeWidth="7" opacity="0.55" />
      <circle cx="24" cy="5.4" r="1.9" fill="currentColor" stroke="none" opacity="0.6" />
      <circle cx="24" cy="12" r="2.6" fill="currentColor" stroke="none" />
      <circle cx="24" cy="21" r="3.2" fill="currentColor" stroke="none" />
    </svg>
  );
}

/**
 * El nombre escrito con el logo (propuesta «U imán», dueña 10-11): «Sell», la U
 * imán en el color de la marca y la «p» — se lee «Sell·U·p». El SVG y las letras
 * escalan con el tamaño de letra del contenedor; los lectores de pantalla leen
 * «SellUp».
 */
export function SellUpWordmark({ className }: { className?: string }) {
  return (
    <span className={cn("inline-flex items-baseline", className)} data-wordmark="sellup">
      <span aria-hidden="true">Sell</span>
      <svg
        viewBox="0 0 24 30"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        aria-hidden="true"
        className="mx-px h-[1.05em] w-[0.82em] shrink-0 translate-y-[0.12em] text-primary"
      >
        <path d="M5 13 V19 A7 7 0 0 0 19 19 V13" strokeWidth="4.6" />
        <path d="M5 7.5 V10 M19 7.5 V10" strokeWidth="4.6" opacity="0.5" />
        <circle cx="12" cy="5" r="1.8" fill="currentColor" stroke="none" />
        <circle cx="12" cy="11.5" r="2.3" fill="currentColor" stroke="none" />
      </svg>
      <span aria-hidden="true" className="font-bold text-primary">
        p
      </span>
      <span className="sr-only">SellUp</span>
    </span>
  );
}

/** La marca del producto: el chip con el degradado del tema y, desplegado, el nombre. */
export function BrandMark({ compact = false }: { compact?: boolean }) {
  return (
    <span className="flex min-w-0 items-center gap-2.5">
      <span
        aria-hidden
        className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-brand-gradient text-primary-foreground shadow-card"
      >
        <SellUpMark />
      </span>
      {!compact && (
        <span className="flex min-w-0 flex-col text-left leading-tight">
          <span className="truncate text-sm font-bold tracking-tight text-foreground">
            <SellUpWordmark />
          </span>
          <span className="truncate text-xs text-text-muted">{PRODUCT_TAGLINE}</span>
        </span>
      )}
    </span>
  );
}

/** El logo en baldosa de 28px, como el de la tarjeta de empresa del playground. */
export function BrandTile({ className }: { className?: string }) {
  return (
    <span
      aria-hidden
      className={cn(
        "flex size-7 shrink-0 items-center justify-center rounded-md bg-brand-gradient text-primary-foreground",
        className,
      )}
    >
      <SellUpMark />
    </span>
  );
}

// Anatomía del menú del playground de UX (`AppSidebar.tsx` y `sidebar-styles.ts`).
// Fila de 36px en gris medio; activa, azul al 10% con texto azul.
const ROW =
  "relative flex h-9 w-full min-w-0 items-center gap-3 rounded-lg px-1.5 text-sm font-medium text-muted-foreground transition-colors hover:bg-sidebar-accent hover:text-sidebar-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50";
const ROW_ACTIVE = "bg-primary/10 text-primary hover:bg-primary/10 hover:text-primary";
/** Marca de la fila activa, pegada al borde de la barra (la fila está a 14px). */
const ROW_MARK =
  "before:absolute before:top-2 before:-left-3.5 before:h-5 before:w-0.75 before:rounded-r-full before:bg-primary";

/**
 * Icono en baldosa: borde fino en reposo, se aviva al pasar el cursor y,
 * activo, se tiñe del primario con un halo suave y el trazo en duotono.
 */
function NavIcon({ icon: Icon, active }: { icon: SidebarNavRoot["icon"]; active: boolean }) {
  return (
    <span
      className={cn(
        "flex size-6.5 shrink-0 items-center justify-center rounded-md border transition-all duration-200",
        active
          ? "border-primary/30 bg-primary/10 text-primary ring-3 ring-primary/8"
          : "border-sidebar-border bg-background/70 text-muted-foreground group-hover/row:border-foreground/20 group-hover/row:text-sidebar-foreground dark:bg-sidebar-accent/40",
      )}
    >
      <Icon className={cn("size-3.75 shrink-0", active && "[&_path]:fill-primary/20")} />
    </span>
  );
}

/** Sección sin vistas: una fila que navega. */
function RootLeaf({
  item,
  isCurrent,
  onNavigate,
}: {
  item: SidebarNavRoot;
  isCurrent: boolean;
  onNavigate?: () => void;
}) {
  return (
    <Link
      href={item.href}
      onClick={onNavigate}
      aria-current={isCurrent ? "page" : undefined}
      className={cn("group/row", ROW, isCurrent && cn(ROW_ACTIVE, ROW_MARK))}
    >
      <NavIcon icon={item.icon} active={isCurrent} />
      <span className="min-w-0 flex-1 truncate text-left">{item.label}</span>
    </Link>
  );
}

function ChildRow({
  child,
  isCurrent,
  onNavigate,
}: {
  child: SidebarNavChild;
  isCurrent: boolean;
  onNavigate?: () => void;
}) {
  return (
    <Link
      href={child.href}
      onClick={onNavigate}
      aria-current={isCurrent ? "page" : undefined}
      className={cn(SUB_ROW, isCurrent && cn(SUB_ROW_ACTIVE, GUIDE_MARK))}
    >
      <span className="min-w-0 flex-1 truncate text-left">{child.label}</span>
    </Link>
  );
}

/**
 * Sección con vistas: la cabecera pliega y despliega con la altura animada
 * (Collapsible), y el submenú cuelga de una guía alineada al centro del icono.
 * Con una vista activa, la cabecera solo tiñe su icono: el fondo y la marca
 * los lleva la vista.
 */
function Section({
  item,
  isOpen,
  activeChildId,
  onOpenChange,
  onNavigate,
  afterFirstChild,
  hasActiveExtra = false,
}: {
  item: SidebarNavRoot;
  isOpen: boolean;
  activeChildId: string | null;
  onOpenChange: (open: boolean) => void;
  onNavigate?: () => void;
  /** Lo que va debajo de la primera vista (Empresas: los grupos «Estados» y «Tus vistas»). */
  afterFirstChild?: React.ReactNode;
  /** La vista activa está en `afterFirstChild`. */
  hasActiveExtra?: boolean;
}) {
  const hasActiveChild = Boolean(activeChildId) || hasActiveExtra;
  return (
    <Collapsible data-slot="sidebar-section" open={isOpen} onOpenChange={onOpenChange} className="min-w-0">
      <CollapsibleTrigger
        className={cn("group/row", ROW, hasActiveChild && "text-sidebar-foreground/75")}
      >
        <NavIcon icon={item.icon} active={hasActiveChild} />
        <span className="min-w-0 flex-1 truncate text-left">{item.label}</span>
        <ChevronDown
          aria-hidden
          className={cn(
            "ml-auto size-3.5 shrink-0 text-text-muted transition-transform duration-200 ease-out group-hover/row:text-sidebar-foreground",
            isOpen && "rotate-180",
          )}
        />
      </CollapsibleTrigger>
      <CollapsibleContent role="group" aria-label={item.label} className="min-w-0">
        <div className="ml-[17.5px] flex min-w-0 flex-col gap-0.5 border-l border-sidebar-border py-1 pl-3">
          {(item.children ?? []).map((child, index) => (
            <React.Fragment key={child.id}>
              <ChildRow child={child} isCurrent={child.id === activeChildId} onNavigate={onNavigate} />
              {index === 0 ? afterFirstChild : null}
            </React.Fragment>
          ))}
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
}

/**
 * Menú lateral — anatomía del playground de UX (flux-ui).
 *
 * Desplegado (288px): la tarjeta de la marca abre el menú de la plataforma
 * —Personalización y TODA la configuración, agrupada— y debajo va la
 * navegación de módulos, con secciones plegables: Empresas y Contactos
 * despliegan sus vistas. La sección en la que estás llega abierta.
 * Configuración no es un módulo de esta lista: se entra por la marca.
 *
 * Contraído: el panel queda escondido detrás del riel de 72px (el shell anima
 * el paso de uno a otro) y el riel muestra lo mismo en iconos. El botón de
 * plegar vive en la cabecera, junto a la ruta.
 *
 * Solo lista lo que puede ver quien mira (`navAccess`).
 */
export function AppSidebar({ className, navAccess, forceExpanded = false, onNavigate }: AppSidebarProps) {
  const { collapsed: storedCollapsed } = useSidebar();
  const collapsed = forceExpanded ? false : storedCollapsed;
  const pathname = usePathname() ?? "";
  const searchParams = useSearchParams();

  const { isAdmin, roleKey } = navAccess;
  const navigation = React.useMemo(() => buildSidebarNav({ isAdmin, roleKey }), [isAdmin, roleKey]);
  const settingsGroups = React.useMemo(
    () => buildWorkspaceSettingsGroups({ isAdmin, roleKey }),
    [isAdmin, roleKey],
  );
  const currentSearch = new URLSearchParams(searchParams?.toString() ?? "");
  const active = resolveActiveSidebarNode(navigation, pathname, currentSearch);
  // Propuesta 03-12: en un estado o una vista tuya, la marca la lleva esa fila, no «Lista de empresas».
  const inAccountsSubView = isAccountsSubViewUrl(pathname, currentSearch);

  // La sección en la que estás llega abierta; al cambiar de sección se abre la
  // nueva sin cerrar lo que la persona abrió a mano.
  const [openSections, setOpenSections] = React.useState<Readonly<Record<string, boolean>>>(() =>
    active.rootId ? { [active.rootId]: true } : {},
  );
  const [adoptedRootId, setAdoptedRootId] = React.useState(active.rootId);
  if (adoptedRootId !== active.rootId) {
    setAdoptedRootId(active.rootId);
    if (active.rootId) setOpenSections({ ...openSections, [active.rootId]: true });
  }

  const setSectionOpen = (id: string, open: boolean) =>
    setOpenSections((sections) => ({ ...sections, [id]: open }));

  // Pasar el puntero o el foco por la marca ya pide «Mis créditos»: al abrir el
  // menú los números llegan antes (o ya están).
  const workspaceMenu = (trigger: React.ReactElement<React.ComponentProps<"button">>, side: "bottom" | "right") => (
    <WorkspaceMenu
      trigger={React.cloneElement(trigger, { onPointerEnter: prefetchMyCredits, onFocus: prefetchMyCredits })}
      side={side}
      productName={PRODUCT_NAME}
      tagline={PRODUCT_TAGLINE}
      groups={settingsGroups}
      all={isAdmin ? SETTINGS_ALL : undefined}
      extra={
        <>
          <MyCreditsPanel />
          <DropdownMenuSeparator />
          <PersonalizationMenu />
          <ExtendedSearchMenuItem />
        </>
      }
      onNavigate={onNavigate}
    />
  );

  const panel = (
    // Plegado, el panel sigue montado (se desliza detrás del riel) pero `inert`
    // lo saca del teclado y del lector de pantalla: si no, se oían dos menús.
    <div inert={collapsed} className={cn("flex h-full min-h-0 flex-col", className)}>
      {/* La marca: de ella cuelga lo que se ajusta una vez (personalización, configuración). */}
      <div className="shrink-0 p-3.5">
        {workspaceMenu(
          <button
            type="button"
            aria-label={BRAND_MENU_LABEL}
            className="group/brand flex h-10 w-full items-center gap-2.5 rounded-md border border-border bg-background pr-2.5 pl-1.75 text-left shadow-xs transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/50 data-[popup-open]:bg-muted"
          >
            <BrandTile />
            <span className="min-w-0 flex-1 truncate text-sm font-semibold text-foreground">
              {PRODUCT_NAME}
            </span>
            <ChevronsUpDown aria-hidden className="size-3.5 shrink-0 text-text-muted" />
          </button>,
          "bottom",
        )}
      </div>

      <nav
        aria-label="Navegación principal"
        className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-x-hidden overflow-y-auto px-3.5 pb-3.5"
      >
        {navigation.map((item) =>
          item.children ? (
            <Section
              key={item.id}
              item={item}
              isOpen={Boolean(openSections[item.id])}
              activeChildId={
                active.rootId === item.id && !(item.id === ACCOUNTS_ROOT_ID && inAccountsSubView) ? active.childId : null
              }
              onOpenChange={(open) => setSectionOpen(item.id, open)}
              onNavigate={onNavigate}
              afterFirstChild={item.id === ACCOUNTS_ROOT_ID ? <AccountViewsNav onNavigate={onNavigate} /> : undefined}
              hasActiveExtra={item.id === ACCOUNTS_ROOT_ID && inAccountsSubView}
            />
          ) : (
            <RootLeaf
              key={item.id}
              item={item}
              isCurrent={active.rootId === item.id}
              onNavigate={onNavigate}
            />
          ),
        )}
      </nav>
    </div>
  );

  if (forceExpanded) return panel;

  return (
    <>
      {panel}
      {/* Plegado queda el riel de iconos, fijo sobre el borde: el panel se
          esconde debajo de él al cerrar y sale desde ahí al abrir. */}
      {collapsed && (
        <div className="fixed inset-y-0 left-0 z-20 w-18">
          <SidebarIconRail
            navigation={navigation}
            active={active}
            brand={workspaceMenu(
              <button
                type="button"
                aria-label={BRAND_MENU_LABEL}
                className="flex size-10 shrink-0 items-center justify-center rounded-md border border-border bg-background shadow-xs transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/50 data-[popup-open]:bg-muted"
              >
                <BrandTile className="size-6" />
              </button>,
              "right",
            )}
          />
        </div>
      )}
    </>
  );
}
