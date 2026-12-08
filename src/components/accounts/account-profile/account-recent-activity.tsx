'use client';

/**
 * «Actividad reciente» del Resumen, en la ficha y en la página (propuesta 03-12): lo último de
 * SellUp (auditoría) y de HubSpot juntos, lo más reciente primero. En la página, «Ver toda la
 * actividad» salta a la pestaña.
 */

import * as React from 'react';
import { Activity, Briefcase, Building2, Tag, User } from '@/icons';
import { formatInAppZone } from '@/lib/format-date';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { Timeline, TimelineItem } from '@/components/data-display';
import { HubSpotActivityTimelineItem, useHubSpotActivity, type HubSpotActivityState } from '@/components/hubspot/hubspot-activity';
import { selectUrlTab } from '@/components/navigation/url-tabs';
import { AUDIT_ACTION_LABELS, type AccountAuditAction, type AccountAuditEntry } from '@/modules/accounts/types';
import type { HubSpotActivityEntry } from '@/modules/hubspot-lookup/types';
import { ProfileSection, type AccountProfileSurface } from './account-profile-fields';

const AUDIT_ICONS: Partial<Record<AccountAuditAction, React.ComponentType<{ className?: string }>>> = {
  account_created: Building2,
  account_updated: Briefcase,
  account_status_changed: Tag,
  account_archived: Building2,
  account_owner_changed: User,
  account_sales_status_changed: Tag,
};

function formatDate(iso: string) {
  return formatInAppZone(
    iso,
    { day: '2-digit', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' },
    'es-CO',
  );
}

type RecentActivityRow =
  | { type: 'audit'; at: number; entry: AccountAuditEntry }
  | { type: 'hubspot'; at: number; item: HubSpotActivityEntry };

/** Lo de SellUp y lo de HubSpot en una sola lista, lo más reciente primero. */
export function mergeRecentActivity(
  audit: readonly AccountAuditEntry[],
  hubspot: readonly HubSpotActivityEntry[],
  max: number,
): RecentActivityRow[] {
  const rows: RecentActivityRow[] = [
    ...audit.map((entry) => ({ type: 'audit' as const, at: Date.parse(entry.created_at) || 0, entry })),
    ...hubspot.map((item) => ({ type: 'hubspot' as const, at: item.occurredAt ? Date.parse(item.occurredAt) || 0 : 0, item })),
  ];
  return rows.sort((a, b) => b.at - a.at).slice(0, max);
}

export interface AccountRecentActivityProps {
  auditLog: readonly AccountAuditEntry[];
  hubspotState: HubSpotActivityState;
  surface?: AccountProfileSurface;
  /** «Ver toda la actividad»: lleva a la pestaña Actividad. */
  onViewAll?: () => void;
  className?: string;
}

export function AccountRecentActivity({
  auditLog,
  hubspotState,
  surface = 'sheet',
  onViewAll,
  className,
}: AccountRecentActivityProps) {
  const hubspotItems = hubspotState.status === 'ok' ? hubspotState.items : [];
  const recent = mergeRecentActivity(auditLog, hubspotItems, 4);
  const total = auditLog.length + hubspotItems.length;
  const action =
    total > 3 || onViewAll ? (
      <span className="inline-flex items-center gap-2">
        {total > 3 && <span className="text-xs tabular-nums text-muted-foreground">{total} eventos</span>}
        {onViewAll && total > 0 && (
          <Button type="button" variant="ghost" size="sm" onClick={onViewAll}>
            Ver toda la actividad
          </Button>
        )}
      </span>
    ) : undefined;

  return (
    <ProfileSection surface={surface} title="Actividad reciente" icon={Activity} action={action} className={className}>
      {recent.length === 0 ? (
        <EmptyState
          variant="plain"
          icon={Activity}
          title="Sin actividad todavía"
          description={
            hubspotState.status === 'loading'
              ? 'Leyendo la actividad en HubSpot…'
              : 'Los cambios de esta empresa y lo que se registre en HubSpot (notas, llamadas, reuniones, tareas y negocios) aparecerán aquí.'
          }
        />
      ) : (
        <Timeline>
          {recent.map((row) => {
            if (row.type === 'hubspot') {
              return <HubSpotActivityTimelineItem key={`hs-${row.item.kind}-${row.item.id}`} item={row.item} showBody={false} />;
            }
            const entry = row.entry;
            const Icon = AUDIT_ICONS[entry.action_type] ?? Activity;
            return (
              <TimelineItem
                key={entry.id}
                icon={<Icon />}
                title={AUDIT_ACTION_LABELS[entry.action_type]}
                description={
                  <>
                    {entry.actor ? `${entry.actor.full_name ?? entry.actor.email} · ` : ''}
                    {formatDate(entry.created_at)}
                  </>
                }
              />
            );
          })}
        </Timeline>
      )}
    </ProfileSection>
  );
}

/** Página: lee la actividad de HubSpot y «Ver toda la actividad» cambia de pestaña. */
export function AccountPageRecentActivity({
  auditLog,
  hubspotCompanyId,
}: {
  auditLog: readonly AccountAuditEntry[];
  hubspotCompanyId: string | null;
}) {
  const activity = useHubSpotActivity('company', hubspotCompanyId);
  return (
    <AccountRecentActivity
      auditLog={auditLog}
      hubspotState={activity.state}
      surface="page"
      onViewAll={() => selectUrlTab('actividad')}
    />
  );
}
