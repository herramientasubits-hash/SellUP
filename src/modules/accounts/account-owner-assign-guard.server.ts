// HUBSPOT-OWNER-GUARD-1 (dueña 11-12) — «Asignar a…» y «Editar responsable»: una empresa de
// HubSpot que no está libre sólo puede quedar a nombre de su dueño en HubSpot. Se comprueba
// EN VIVO; si HubSpot no responde, no se cambia (falla cerrado).

import type { SupabaseClient } from '@supabase/supabase-js';
import { loadHubSpotCompanyOwnership } from './hubspot-company-profile-sync.server';
import { canAssignHubSpotCompanyTo, describeHubSpotOwnerBlock } from './hubspot-owner-guard';

/** Lecturas a HubSpot a la vez (cada empresa = 1 ficha; el directorio de dueños va en caché). */
const CONCURRENCY = 5;

export interface AssignableAccountRow {
  id: string;
  name: string | null;
  hubspot_company_id: string | null;
}

export interface AssignableAccountsResult {
  allowedIds: Set<string>;
  blocked: Array<{ id: string; message: string }>;
}

export async function checkAccountsAssignableTo(
  admin: SupabaseClient,
  rows: readonly AssignableAccountRow[],
  targetUserId: string,
): Promise<AssignableAccountsResult> {
  const allowedIds = new Set<string>();
  const blocked: AssignableAccountsResult['blocked'] = [];
  for (let i = 0; i < rows.length; i += CONCURRENCY) {
    const group = rows.slice(i, i + CONCURRENCY);
    const verdicts = await Promise.all(
      group.map(async (row) => {
        const hubspotId = row.hubspot_company_id?.trim() || null;
        // Empresa que no está en HubSpot: no hay dueño allá que proteger.
        if (!hubspotId) return { row, message: null as string | null };
        const ownership = await loadHubSpotCompanyOwnership(admin, hubspotId);
        return {
          row,
          message: canAssignHubSpotCompanyTo(ownership, targetUserId)
            ? null
            : describeHubSpotOwnerBlock(row.name, ownership),
        };
      }),
    );
    for (const { row, message } of verdicts) {
      if (message === null) allowedIds.add(row.id);
      else blocked.push({ id: row.id, message });
    }
  }
  return { allowedIds, blocked };
}
