'use client';

/**
 * Propuesta 09-12 — más columnas en «Por revisar» y «Descartadas». Las columnas de datos de la
 * empresa que las dos tablas comparten con «Lista de empresas»: mismo nombre, misma celda y
 * mismo filtro (texto, sí/no, casillas con «(Vacío)»). Todas entran OCULTAS en «Configurar
 * tabla» y ninguna llama a HubSpot: todo sale de SellUp.
 */

import type { ColumnDef } from '@tanstack/react-table';
import { Globe, Link2 } from '@/icons';
import { DataTableColumnHeader, presenceFilter } from '@/components/data-table';
import { EmptyCell, ExternalLinkCell, TextCell } from '@/components/shared/table-cells';
import { HubSpotCompanyLinkCell, pickHubSpotCompanyId } from '@/components/hubspot/hubspot-company-link-cell';
import type { DiscardedProspectCompany } from '@/modules/prospect-discards/types';

/** Objeto de cada columna en «Configurar tabla» (como en «Lista de empresas»). */
export const PROSPECT_COMPANY_GROUP = 'Empresa';
export const PROSPECT_SEARCH_GROUP = 'Búsqueda';
export const PROSPECT_HUBSPOT_GROUP = 'HubSpot';

export const HUBSPOT_LINK_FILTER = presenceFilter('Está en HubSpot', 'No está en HubSpot');
export const LINKEDIN_FILTER = presenceFilter('Con LinkedIn', 'Sin LinkedIn');

/** Lo que una fila sabe de su empresa (de la ficha del lote o, si no hay, de la evidencia). */
export interface ProspectCompanyFields {
  name: string;
  website: string | null;
  city: string | null;
  region: string | null;
  size: string | null;
  linkedinUrl: string | null;
  taxIdentifier: string | null;
  taxIdentifierType: string | null;
  hubspotCompanyId: string | null;
}

function clean(value: string | null | undefined): string | null {
  const text = typeof value === 'string' ? value.trim() : '';
  return text.length > 0 ? text : null;
}

/** «Tamaño»: el rango guardado o, si sólo hay número de empleados, «N empleados». */
export function prospectSizeLabel(companySize: string | null | undefined, employeeCount: number | string | null | undefined): string | null {
  const size = clean(companySize);
  if (size) return size;
  const n = typeof employeeCount === 'number' ? employeeCount : Number(String(employeeCount ?? '').replace(/[^\d]/g, ''));
  return Number.isFinite(n) && n > 0 ? `${n.toLocaleString('es-CO')} empleados` : null;
}

/** Los datos de empresa de una fila de «Descartadas» (de su ficha o de su evidencia). */
export function discardedCompanyFields(item: { name: string; company?: DiscardedProspectCompany }): ProspectCompanyFields {
  const c = item.company;
  return {
    name: item.name,
    website: c?.website ?? null,
    city: c?.city ?? null,
    region: c?.region ?? null,
    size: prospectSizeLabel(c?.companySize, c?.employeeCount),
    linkedinUrl: c?.linkedinUrl ?? null,
    taxIdentifier: c?.taxIdentifier ?? null,
    taxIdentifierType: c?.taxIdentifierType ?? null,
    hubspotCompanyId: c?.hubspotCompanyId ?? null,
  };
}

/**
 * Las columnas de datos de la empresa: Página web, Ciudad, Tamaño, LinkedIn, Identificación
 * fiscal y Empresa en HubSpot.
 */
export function buildProspectCompanyColumns<T>(fieldsOf: (row: T) => ProspectCompanyFields): ColumnDef<T, unknown>[] {
  return [
    {
      id: 'website',
      accessorFn: (row) => clean(fieldsOf(row).website),
      header: ({ column }) => <DataTableColumnHeader column={column} title="Página web" />,
      cell: ({ row }) => {
        const f = fieldsOf(row.original);
        const website = clean(f.website);
        return website ? (
          <ExternalLinkCell href={website} icon={Globe} label={`Abrir la página web de ${f.name}`}>
            {website}
          </ExternalLinkCell>
        ) : (
          <EmptyCell label="Sin página web" />
        );
      },
      size: 170,
      minSize: 120,
      meta: { label: 'Página web', popoverTitle: 'Página web', group: PROSPECT_COMPANY_GROUP, hiddenByDefault: true, filterVariant: 'text' },
    },
    {
      id: 'city',
      accessorFn: (row) => clean(fieldsOf(row).city),
      header: ({ column }) => <DataTableColumnHeader column={column} title="Ciudad" />,
      cell: ({ row }) => {
        const f = fieldsOf(row.original);
        return <TextCell value={f.city} hint={f.region} empty="Sin ciudad" />;
      },
      size: 140,
      minSize: 100,
      meta: { label: 'Ciudad', popoverTitle: 'Ciudad', group: PROSPECT_COMPANY_GROUP, hiddenByDefault: true, unboundedFacets: true },
    },
    {
      id: 'company_size',
      accessorFn: (row) => clean(fieldsOf(row).size),
      header: ({ column }) => <DataTableColumnHeader column={column} title="Tamaño" />,
      cell: ({ row }) => <TextCell value={fieldsOf(row.original).size} empty="Sin tamaño" />,
      size: 120,
      minSize: 100,
      meta: { label: 'Tamaño', popoverTitle: 'Tamaño', group: PROSPECT_COMPANY_GROUP, hiddenByDefault: true, unboundedFacets: true },
    },
    {
      id: 'linkedin_url',
      accessorFn: (row) => clean(fieldsOf(row).linkedinUrl),
      header: ({ column }) => <DataTableColumnHeader column={column} title="LinkedIn" />,
      cell: ({ row }) => {
        const f = fieldsOf(row.original);
        const url = clean(f.linkedinUrl);
        return url ? (
          <ExternalLinkCell href={url} icon={Link2} label={`Abrir el LinkedIn de ${f.name}`}>
            LinkedIn
          </ExternalLinkCell>
        ) : (
          <EmptyCell label="Sin LinkedIn" />
        );
      },
      size: 120,
      minSize: 100,
      meta: {
        label: 'LinkedIn',
        popoverTitle: 'LinkedIn de la empresa',
        group: PROSPECT_COMPANY_GROUP,
        hiddenByDefault: true,
        ...LINKEDIN_FILTER,
      },
    },
    {
      id: 'tax_identifier',
      accessorFn: (row) => clean(fieldsOf(row).taxIdentifier),
      header: ({ column }) => <DataTableColumnHeader column={column} title="Identificación fiscal" />,
      cell: ({ row }) => {
        const f = fieldsOf(row.original);
        const tax = clean(f.taxIdentifier);
        if (!tax) return <EmptyCell label="Sin identificación" />;
        const text = f.taxIdentifierType ? `${f.taxIdentifierType} ${tax}` : tax;
        return (
          <span className="block truncate text-xs tabular-nums text-foreground" title={text}>
            {text}
          </span>
        );
      },
      size: 160,
      minSize: 120,
      meta: {
        label: 'Identificación fiscal',
        popoverTitle: 'Identificación fiscal (NIT, RFC…)',
        group: PROSPECT_COMPANY_GROUP,
        hiddenByDefault: true,
        filterVariant: 'text',
      },
    },
    {
      id: 'hubspot_company_id',
      accessorFn: (row) => pickHubSpotCompanyId(fieldsOf(row).hubspotCompanyId),
      header: ({ column }) => <DataTableColumnHeader column={column} title="Empresa en HubSpot" />,
      cell: ({ row }) => {
        const f = fieldsOf(row.original);
        return <HubSpotCompanyLinkCell companyId={f.hubspotCompanyId} companyName={f.name} />;
      },
      size: 150,
      minSize: 120,
      meta: {
        label: 'Empresa en HubSpot',
        popoverTitle: 'Empresa en HubSpot',
        group: PROSPECT_HUBSPOT_GROUP,
        hiddenByDefault: true,
        ...HUBSPOT_LINK_FILTER,
      },
    },
  ];
}
