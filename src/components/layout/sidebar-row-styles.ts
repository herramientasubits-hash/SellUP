// Las clases de las filas del submenú del menú lateral (anatomía del playground de UX).
// Las comparten `app-sidebar.tsx` y los grupos «Estados» / «Tus vistas» de Empresas.

export const SUB_ROW =
  "relative flex h-8 w-full min-w-0 items-center rounded-lg px-2.5 text-sm text-muted-foreground transition-colors hover:bg-sidebar-accent hover:text-sidebar-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50";
export const SUB_ROW_ACTIVE = "bg-primary/10 font-medium text-primary hover:bg-primary/10 hover:text-primary";
/** Marca del hijo activo, centrada sobre la línea guía del submenú. */
export const GUIDE_MARK =
  "before:absolute before:top-1/2 before:-left-[13.5px] before:h-4 before:w-0.5 before:-translate-y-1/2 before:rounded-full before:bg-primary";
