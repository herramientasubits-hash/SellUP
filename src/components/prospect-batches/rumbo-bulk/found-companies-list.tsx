'use client';

import * as React from 'react';
import { Badge } from '@/components/ui/badge';
import { getFlagEmoji } from '@/components/accounts/account-form-helpers';
import { ViewCompanyInHubSpotRowButton } from '@/components/hubspot/view-in-hubspot-button';
import { TreeCompanyName } from '@/components/prospect-batches/corporate-tree/tree-company-row-parts';
import type { TreeCompanyOpenRequest, TreeRowOpenTarget } from '@/modules/prospect-batches/corporate-tree/tree-company-view';
import { foundCompanyReadOnlyLabel } from '@/modules/prospect-batches/rumbo-bulk/rumbo-bulk-core';
import type { FoundCompanyRow } from '@/modules/prospect-batches/reference-company/company-related-searches';

/**
 * Las empresas que encontró una búsqueda (Competidores, Proveedores o el lote de un árbol),
 * iguales en la ficha, en la página de la empresa y en «[Proceso] por lotes»:
 * nombre (clic abre su ficha con las reglas de dueño de la Parte A), país, web, estado,
 * responsable y «Ver en HubSpot». Sección 6: «Solo lectura · La trabaja X» cuando no le
 * toca a quien mira; «Queda a tu nombre al aprobar» cuando está libre por las reglas.
 */
export function FoundCompaniesList({
  companies,
  batchId,
  onOpenCompany,
}: {
  companies: readonly FoundCompanyRow[];
  /** El lote de la búsqueda: el servidor comprueba con él que la ficha se puede ver. */
  batchId: string;
  onOpenCompany: ((request: TreeCompanyOpenRequest) => void) | null;
}) {
  if (companies.length === 0) {
    return <p className="py-2 text-sm text-muted-foreground">Esta búsqueda no dejó empresas.</p>;
  }
  return (
    <ul className="flex flex-col divide-y divide-border/60" aria-label="Empresas encontradas">
      {companies.map((company) => {
        const target: TreeRowOpenTarget | null = company.accountId
          ? { kind: 'account', accountId: company.accountId }
          : { kind: 'candidate', candidateId: company.candidateId };
        return (
          <li key={company.candidateId} className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1 py-2" data-testid="found-company-row">
            <div className="min-w-0 flex-1">
              <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm font-medium text-foreground">
                <span>
                  {company.countryCode ? `${getFlagEmoji(company.countryCode)} ` : ''}
                  <TreeCompanyName
                    name={company.name}
                    target={onOpenCompany ? target : null}
                    onOpen={(next) => onOpenCompany?.({ name: company.name, target: next, treeBatchId: batchId })}
                  />
                </span>
                <ViewCompanyInHubSpotRowButton hubspotCompanyId={company.hubspotCompanyId} companyName={company.name} />
              </p>
              <p className="text-xs text-muted-foreground">
                {[company.domain, company.responsibleName ? `Responsable: ${company.responsibleName}` : null].filter(Boolean).join(' · ')}
              </p>
            </div>
            <div className="flex shrink-0 flex-wrap items-center justify-end gap-2">
              <Badge variant={company.statusLabel.startsWith('Por revisar') ? 'brand' : company.statusLabel === 'Ya en HubSpot' ? 'info' : 'neutral'}>
                {company.statusLabel}
              </Badge>
              {company.access.kind === 'read_only' ? (
                <Badge variant="neutral" title="Puedes verla, pero las decisiones son de su responsable.">
                  Solo lectura · {foundCompanyReadOnlyLabel(company.access.responsibleName)}
                </Badge>
              ) : company.access.assignsToViewer && company.statusLabel.startsWith('Por revisar') ? (
                <Badge variant="positive" title="Está libre por las reglas comerciales: si la apruebas, queda a tu nombre.">
                  Queda a tu nombre al aprobar
                </Badge>
              ) : null}
            </div>
          </li>
        );
      })}
    </ul>
  );
}
