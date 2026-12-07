'use client';

import { Badge } from '@/components/ui/badge';
import {
  ACCOUNT_SALES_STATUS_CHIP_LABELS,
  ACCOUNT_SALES_STATUS_TONE,
  type AccountSalesStatus,
} from '@/modules/accounts/sales-status';

/**
 * El estado comercial de la empresa (vistas de estado). Si ya volvió sola a la
 * Lista de empresas, lo dice: «Volvió: retomar».
 */
export function SalesStatusBadge({
  status,
  returned = false,
  title,
}: {
  status: AccountSalesStatus | null | undefined;
  returned?: boolean;
  title?: string;
}) {
  if (!status) return null;
  if (returned) {
    return (
      <Badge variant="info" title={title ?? `Estaba en «${ACCOUNT_SALES_STATUS_CHIP_LABELS[status]}»`}>
        Volvió: retomar
      </Badge>
    );
  }
  return (
    <Badge variant={ACCOUNT_SALES_STATUS_TONE[status]} title={title}>
      {ACCOUNT_SALES_STATUS_CHIP_LABELS[status]}
    </Badge>
  );
}
