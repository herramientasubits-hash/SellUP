'use client';

// El estado comercial en la cabecera de la ficha (página y panel lateral):
// un chip que, con clic, abre «Mover a…» para esta empresa.

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { ChevronDown, Folder, Tag } from '@/icons';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import {
  ACCOUNT_SALES_STATUS_CHIP_LABELS,
  ACCOUNT_SALES_STATUS_TONE,
  SALES_STATUS_HUBSPOT_WINS_MESSAGE,
} from '@/modules/accounts/sales-status';
import { getAccountSalesStatus, type AccountSalesStatusInfo } from '@/modules/accounts/sales-status-actions';
import { MoveAccountsDrawer } from './move-accounts-drawer';
import { onAccountViewsChanged } from './account-views-events';

const TONE_CLASS: Record<string, string> = {
  brand: 'border-primary/20 bg-primary/10 text-primary hover:bg-primary/15',
  info: 'border-info/20 bg-info/10 text-info-foreground dark:text-info hover:bg-info/15',
  success: 'border-success/20 bg-success/10 text-success-foreground dark:text-success hover:bg-success/15',
  warning: 'border-warning/20 bg-warning/10 text-warning-foreground dark:text-warning hover:bg-warning/15',
  neutral: 'border-border bg-secondary text-secondary-foreground hover:bg-secondary/80',
  negative: 'border-destructive/20 bg-destructive/10 text-destructive hover:bg-destructive/15',
};

export function AccountSalesStatusChip({
  accountId,
  accountName,
  onChanged,
}: {
  accountId: string;
  accountName: string;
  onChanged?: () => void;
}) {
  const router = useRouter();
  const [info, setInfo] = React.useState<AccountSalesStatusInfo | null>(null);
  const [open, setOpen] = React.useState(false);

  const load = React.useCallback(() => {
    getAccountSalesStatus(accountId)
      .then(setInfo)
      .catch(() => setInfo(null));
  }, [accountId]);

  React.useEffect(() => {
    load();
    return onAccountViewsChanged(load);
  }, [load]);

  if (!info?.available) return null;

  const status = info.status;
  const label = status
    ? info.returned
      ? 'Volvió: retomar'
      : ACCOUNT_SALES_STATUS_CHIP_LABELS[status]
    : 'Sin estado';
  const tone = status ? (info.returned ? 'info' : ACCOUNT_SALES_STATUS_TONE[status]) : 'neutral';
  const details = [
    info.reason,
    info.retryAt ? `Retomar: ${info.retryAt}` : null,
    info.view ? `Tu vista: ${info.view.name}` : null,
    !info.canChange && status ? SALES_STATUS_HUBSPOT_WINS_MESSAGE : null,
  ]
    .filter(Boolean)
    .join(' · ');

  return (
    <>
      <Button
        type="button"
        variant="outline"
        size="sm"
        title={details || 'Cambiar estado o mover a una vista tuya'}
        aria-label={`Estado: ${label}. Cambiar estado o mover a una vista`}
        onClick={() => setOpen(true)}
        className={cn('gap-1.5 rounded-full', TONE_CLASS[tone])}
      >
        <Tag className="size-3.5" aria-hidden />
        {label}
        {info.view ? (
          <span className="flex items-center gap-1 text-muted-foreground">
            · <Folder className="size-3" aria-hidden />
            <span className="max-w-28 truncate">{info.view.name}</span>
          </span>
        ) : null}
        <ChevronDown className="size-3" aria-hidden />
      </Button>
      <MoveAccountsDrawer
        open={open}
        onOpenChange={setOpen}
        accounts={[{ id: accountId, name: accountName, sales_status: status, personal_view: info.view }]}
        initialSection="status"
        onMoved={() => {
          load();
          router.refresh();
          onChanged?.();
        }}
      />
    </>
  );
}
