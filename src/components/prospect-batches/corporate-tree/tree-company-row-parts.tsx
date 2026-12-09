'use client';

/**
 * Propuesta 09-12 (árbol → ficha, Parte A) — el nombre y la etiqueta de una fila del árbol,
 * iguales en la tarjeta «Árbol de X» de «Búsquedas» y en la pestaña «Árbol».
 *  - Nombre: enlace (botón, usable con teclado) que abre su ficha, si tiene; si no, texto.
 *  - Etiqueta «Por revisar»: abre la ficha en Validación con «Aprobar» a la mano (no aprueba).
 */

import { Badge } from '@/components/ui/badge';
import type { TreeRowOpenTarget } from '@/modules/prospect-batches/corporate-tree/tree-company-view';

type BadgeVariant = 'brand' | 'neutral' | 'warning' | 'positive' | 'info';

export function TreeCompanyName({
  name,
  target,
  onOpen,
}: {
  name: string;
  target: TreeRowOpenTarget | null;
  onOpen: (target: TreeRowOpenTarget) => void;
}) {
  if (!target) return <>{name}</>;
  return (
    <button
      type="button"
      onClick={() => onOpen(target)}
      title={target.kind === 'account' ? `Abrir la ficha de cuenta de ${name}` : `Abrir la ficha de ${name}`}
      className="rounded-sm text-left font-medium text-primary underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
      data-testid="tree-company-name"
    >
      {name}
    </button>
  );
}

export function TreeStatusLabel({
  label,
  variant,
  companyName,
  onApprove,
}: {
  label: string;
  variant: BadgeVariant;
  companyName: string;
  /** Sólo con «Por revisar»: abre la ficha con «Aprobar» a la mano. */
  onApprove: (() => void) | null;
}) {
  if (!onApprove) return <Badge variant={variant}>{label}</Badge>;
  return (
    <button
      type="button"
      onClick={onApprove}
      aria-label={`${label}: revisar y aprobar ${companyName}`}
      title="Abrir para revisarla y aprobarla"
      className="rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
      data-testid="tree-status-approve"
    >
      <Badge variant={variant} className="cursor-pointer hover:bg-primary/15">
        {label}
      </Badge>
    </button>
  );
}
