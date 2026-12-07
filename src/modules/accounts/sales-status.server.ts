// ============================================================
// Estados comerciales y «Tus vistas» (migración 175) — ayudantes del servidor.
//
// Sin 'use server' a propósito: los usan `getAccountsList` y las acciones de
// `sales-status-actions.ts`; no son acciones que pueda llamar el navegador.
//
// Las vistas personales sólo se leen con la llave de servicio y SIEMPRE
// filtradas por su dueño (`owner_id` = quien pide, desde la sesión).
// ============================================================

import { createSupabaseAdminClient } from '@/lib/supabase/admin';
import { appDayKey } from '@/lib/format-date';

type Admin = ReturnType<typeof createSupabaseAdminClient>;

/** ¿La base todavía no tiene la migración 175 (tabla o columna ausente)? */
export function isSalesStatusSchemaMissing(error: { code?: string | null; message?: string | null } | null | undefined): boolean {
  if (!error) return false;
  if (error.code === '42P01' || error.code === 'PGRST205' || error.code === '42703' || error.code === 'PGRST204') return true;
  const message = (error.message ?? '').toLowerCase();
  return (
    (message.includes('sales_status') || message.includes('account_view')) &&
    (message.includes('does not exist') || message.includes('could not find'))
  );
}

/** Hoy (`AAAA-MM-DD`) en la zona de la aplicación. */
export function appToday(now: Date = new Date()): string {
  return appDayKey(now) ?? now.toISOString().slice(0, 10);
}

export interface MyViewItem {
  view_id: string;
  account_id: string;
}

export interface MyView {
  id: string;
  name: string;
  hide_from_main_list: boolean;
  position: number;
}

export type MyViewsLoad =
  | { available: true; views: MyView[]; items: MyViewItem[] }
  | { available: false };

/** Las vistas de una persona y sus empresas. Falla abierto a «no disponible» sin la 175. */
export async function loadMyAccountViews(ownerId: string, admin: Admin = createSupabaseAdminClient()): Promise<MyViewsLoad> {
  const [viewsResult, itemsResult] = await Promise.all([
    admin
      .from('account_views')
      .select('id, name, hide_from_main_list, position')
      .eq('owner_id', ownerId)
      .order('position', { ascending: true })
      .order('created_at', { ascending: true }),
    admin.from('account_view_items').select('view_id, account_id').eq('owner_id', ownerId).limit(10000),
  ]);
  if (isSalesStatusSchemaMissing(viewsResult.error) || isSalesStatusSchemaMissing(itemsResult.error)) {
    return { available: false };
  }
  if (viewsResult.error) throw new Error(`loadMyAccountViews: ${viewsResult.error.message}`);
  if (itemsResult.error) throw new Error(`loadMyAccountViews: ${itemsResult.error.message}`);
  return {
    available: true,
    views: (viewsResult.data ?? []) as MyView[],
    items: (itemsResult.data ?? []) as MyViewItem[],
  };
}

/** Las empresas que esta persona sacó de su Lista de empresas con una vista. */
export function accountIdsHiddenByViews(load: MyViewsLoad): Set<string> {
  if (!load.available) return new Set();
  const hidingViews = new Set(load.views.filter((view) => view.hide_from_main_list).map((view) => view.id));
  return new Set(load.items.filter((item) => hidingViews.has(item.view_id)).map((item) => item.account_id));
}
