import { type LucideIcon } from "@/icons";
import { TEAM_ROLE_KEYS } from "@/modules/access/commercial-scope-logic";
import type { RolePreviewState } from "@/modules/access/role-preview";
import {
  BarChart3,
  BrainCircuit,
  Building2,
  Calculator,
  Database,
  LayoutDashboard,
  MessageSquare,
  PhoneCall,
  ReceiptText,
  Settings,
  Target,
  Users,
} from "@/icons";

/**
 * Visibility requirement for a sidebar module.
 *
 * - `public`    → every active user can see and use the module (operativa).
 * - `adminOnly` → only administrators. Used for modules whose pages already
 *   gate their data/route to admins (Uso de IA, Configuración), so the sidebar
 *   must mirror that gate instead of advertising a dead-end "sin permisos" view.
 *
 * Role-aware extension point: when the commercial-scope rollout
 * (ENABLE_COMMERCIAL_SCOPE) is enabled, `NavAccessContext` already carries
 * `roleKey`, so additional access levels (e.g. team-scoped Uso de IA for
 * líder/manager) can be added to `canAccessNavItem` without touching callers.
 */
/**
 * `growth`: the bulk-prospecting team (role `growth`, migration 158) plus
 * admins. Sellers prospect by hand and never see bulk-prospecting modules.
 */
/**
 * `team`: admin plus quien tiene equipo a cargo (manager y líder comercial). Uso
 * de IA (dueña 12-11): ellos lo ven con su gente en cascada; vendedor y Growth no.
 */
export type NavAccess = "public" | "adminOnly" | "growth" | "team";

export interface NavItem {
  title: string;
  href: string;
  icon: LucideIcon;
  /** Who may see this item in the sidebar. Defaults to `public` when omitted. */
  access?: NavAccess;
}

/**
 * Serializable context describing the current user's navigation permissions.
 *
 * Only primitives cross the Server → Client boundary (icons stay client-side),
 * so this is computed in the (sellup) layout via committed access primitives
 * (`isCurrentUserAdmin`, `getCurrentUser`) and passed down to the nav renderers.
 */
export interface NavAccessContext {
  isAdmin: boolean;
  roleKey: string | null;
  /** «Ver como…» (sólo la persona autorizada). Ausente = no aplica. */
  rolePreview?: RolePreviewState;
}

/**
 * Canonical routes for the unified "Empresas" module.
 *
 * Prospectos no longer exists as a standalone module: it lives as an internal
 * pill inside Empresas, reachable via the `tab=prospectos` query param. The
 * legacy `/prospects` route is kept only as a redirect for existing deep links
 * (e.g. the Agente 1 flow passing `?sourceId=`).
 */
export const ACCOUNTS_ROUTE = "/accounts";
export const ACCOUNTS_EMPRESAS_ROUTE = "/accounts?tab=empresas";
export const PROSPECTOS_TAB_ROUTE = "/accounts?tab=prospectos";
/**
 * Empresas › Búsquedas (dueña 28-10): todas las búsquedas de Rumbo, archivos y
 * fuentes (lo que antes eran «lotes»). Reemplaza a la antigua Prospección masiva.
 */
export const EMPRESAS_SEARCHES_ROUTE = "/accounts?tab=busquedas";
/**
 * AGENT1-DISCARDED-PROSPECTS-REVIEW-1 — "Descartadas" sub-tab inside
 * Prospectos (issue #389). Sibling pill to the default "Por revisar" view,
 * same module, same route, distinguished by the `view` query param so it
 * never collides with the `tab` param that switches Empresas ⇄ Prospectos.
 */
export const PROSPECTOS_DISCARDED_TAB_ROUTE = "/accounts?tab=prospectos&view=descartadas";

/**
 * Canonical routes for the unified "Contactos" module (Hito 17A.4A).
 *
 * Contactos hosts two sibling pills inside a single module: "Contactos
 * aprobados" (the official `contacts` table, default view) and "Candidatos por
 * revisar" (`contact_enrichment_candidates` in `pending_review`). Switching tabs
 * stays within `/contacts` via the `tab` query param — no new sidebar item. The
 * bare `/contacts` route keeps its historical behaviour (approved contacts).
 */
export const CONTACTS_ROUTE = "/contacts";
export const CONTACTS_APPROVED_ROUTE = "/contacts?tab=approved";
export const CONTACTS_CANDIDATES_ROUTE = "/contacts?tab=candidates";
/**
 * 4O-H3-B-R1 — cola de candidatos DUPLICADOS. Sin esta ruta un duplicado era inalcanzable:
 * la detección lo movía a `duplicate` y ninguna vista de la UI volvía a mirar ese estado.
 */
export const CONTACTS_DUPLICATES_ROUTE = "/contacts?tab=duplicates";
/**
 * AGENT2A-CONTACTOS-RECHAZADOS — candidatos rechazados en la revisión (`status = 'discarded'`).
 * Sin esta ruta un rechazado desaparecía de la UI: ninguna vista volvía a mirar ese estado.
 */
export const CONTACTS_REJECTED_ROUTE = "/contacts?tab=rejected";

/**
 * «Catálogo de fuentes» es un MÓDULO con ruta propia. Antes era una sección de
 * Configuración (`/settings/source-catalog/**`); esas rutas siguen vivas solo
 * como redirección.
 */
/** Comentarios y alertas sobre empresas y contactos, en un solo sitio (168). */
export const COMMENTS_ROUTE = "/comments";
export const SOURCE_CATALOG_ROUTE = "/source-catalog";
export const SOURCE_CATALOG_BATCHES_ROUTE = "/source-catalog/socrata-batches";

/**
 * La antigua Prospección masiva (rol `growth`, migración 158). Ya no es un módulo:
 * lo masivo vive en Empresas (la quinta forma de Rumbo y la vista Búsquedas) y esta
 * ruta sólo redirige allí.
 */
export const GROWTH_ROUTE = "/growth";

/**
 * Llamatón (dueña 10-12): las empresas que Growth envía desde HubSpot con «Envío SellUp».
 * La trazabilidad la ven sólo admin y Growth; los vendedores las reciben en su lista.
 */
export const LLAMATON_ROUTE = "/llamaton";

/** Calculadora de ROI de UBITS, solo el ejercicio de proyección de venta. */
export const ROI_CALCULATOR_ROUTE = "/roi-calculator";

/** Cotizador de Ventas (precios oficiales 2026 y 2027). */
export const QUOTES_ROUTE = "/quotes";

/**
 * Tableros (TABLEROS-1, dueño 25-11): el uso del sistema y lo enriquecido. Lo ven
 * todos; cada quien con su alcance (admin todo, líder su equipo, BD lo suyo).
 */
export const DASHBOARDS_ROUTE = "/dashboards";

/** A dónde va un enlace antiguo `/settings/source-catalog/<…>`, con sus parámetros. */
export function legacySourceCatalogRedirect(
  path: readonly string[] | undefined,
  query: Readonly<Record<string, string | string[] | undefined>> = {},
): string {
  const rest = (path ?? []).map((segment) => encodeURIComponent(segment)).join("/");
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined) continue;
    for (const item of Array.isArray(value) ? value : [value]) params.append(key, item);
  }
  const search = params.toString();
  return `${SOURCE_CATALOG_ROUTE}${rest ? `/${rest}` : ""}${search ? `?${search}` : ""}`;
}

export const mainNavItems: NavItem[] = [
  {
    title: "Flujo de prospección",
    href: "/pipeline",
    icon: LayoutDashboard,
  },
  {
    title: "Empresas",
    href: "/accounts",
    icon: Building2,
  },
  {
    title: "Contactos",
    href: "/contacts",
    icon: Users,
  },
  {
    // Feedback de vendedores 17-11: lo que el equipo reporta sobre empresas y
    // contactos (un número que no existe, un dato mal…), todo junto. Cada uno ve
    // lo de las fichas de su alcance.
    title: "Comentarios y alertas",
    href: COMMENTS_ROUTE,
    icon: MessageSquare,
  },
  {
    // Dueño 25-11: público. La página aplica el alcance comercial a cada lectura:
    // admin ve todo, líder/manager su equipo en cascada y BD/KAM sólo lo suyo.
    title: "Tableros",
    href: DASHBOARDS_ROUTE,
    icon: BarChart3,
  },
  {
    title: "Llamatón",
    href: LLAMATON_ROUTE,
    icon: PhoneCall,
    // Decisión 4 (10-12): sólo admin y Growth; la página repite la guarda.
    access: "growth",
  },
  // Q3F-5AZ.2D-1 — "Revisión de prospectos" removed from the sidebar. Human
  // review now lives inside the official Prospectos surface
  // (/accounts?tab=prospectos → drawer → "Decisión de revisión"), so a second
  // standalone module would compete with it. The /prospect-batches/review route
  // still exists as an internal, unlinked temporary route (not deleted here).
  {
    title: "Uso de IA y costos",
    href: "/ai-usage",
    icon: BrainCircuit,
    // Dueña 12-11: admin, manager y líder (con su equipo en cascada; la página
    // y las consultas aplican el alcance). Vendedor y Growth no lo ven.
    access: "team",
  },
  {
    title: "Catálogo de fuentes",
    href: SOURCE_CATALOG_ROUTE,
    icon: Database,
    // Lo ve quien ya lo veía como sección de Configuración: solo quien
    // administra. La guarda de cada panel sensible sigue en la propia página.
    access: "adminOnly",
  },
  {
    title: "Calculadora de ROI",
    href: ROI_CALCULATOR_ROUTE,
    icon: Calculator,
    // Herramienta de venta: la usan los comerciales, así que es pública. Los
    // supuestos del modelo solo los edita un admin (la página lo resuelve).
  },
  {
    title: "Cotizador",
    href: QUOTES_ROUTE,
    icon: ReceiptText,
    // Lo usan todos los roles. Qué países ve cada quien lo decide la página
    // con la región de su grupo de SellUp (admin y líderes, todas).
  },
  {
    title: "Configuración",
    href: "/settings",
    icon: Settings,
    // `/settings` and every sensitive sub-route (users, ai, integrations,
    // automations, …) redirect non-admins. The module is administrative, so it
    // is hidden from the sidebar for non-admins.
    access: "adminOnly",
  },
];

/**
 * Pure predicate: can a user with the given context see this nav item?
 *
 * Kept free of server/IO dependencies so it is trivially unit-testable and
 * usable from both server and client components.
 */
export function canAccessNavItem(
  item: NavItem,
  ctx: NavAccessContext,
): boolean {
  switch (item.access ?? "public") {
    case "public":
      return true;
    case "adminOnly":
      return ctx.isAdmin;
    case "growth":
      return ctx.isAdmin || ctx.roleKey?.trim().toLowerCase() === "growth";
    case "team":
      return ctx.isAdmin || TEAM_ROLE_KEYS.includes(ctx.roleKey?.trim().toLowerCase() ?? "");
    default:
      return false;
  }
}

/**
 * Returns the subset of nav items the given user may see. The UX principle is
 * "if a module is not available to the current role, hide it from the sidebar";
 * the per-route guards remain as protection for manual URL access.
 */
export function getVisibleNavItems(
  items: readonly NavItem[],
  ctx: NavAccessContext,
): NavItem[] {
  return items.filter((item) => canAccessNavItem(item, ctx));
}
