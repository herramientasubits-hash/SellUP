/**
 * Comentarios de la «Lista de empresas» (cifra y fecha del último comentario).
 *
 * `record_comments` (migración 168) es SÓLO del servidor con la llave de
 * servicio: ni `anon` ni `authenticated` tienen permiso. Leerla con el cliente
 * de la sesión daba «permission denied for table record_comments» y la lista
 * se quedaba sin comentarios (registros de Vercel, 02-12).
 *
 * Por eso se lee con el cliente de servicio, pero SÓLO para los ids de las
 * empresas que la persona ya ve: esa lista sale del cliente de la sesión (RLS
 * y alcance comercial), así que no se muestra nada fuera de su alcance. Y sólo
 * se leen `account_id` y `created_at` (nada del texto ni del autor).
 */

import type { SupabaseClient } from '@supabase/supabase-js';
import { fetchAllPagesInChunks, IN_FILTER_CHUNK_SIZE, type PageFetcher } from '@/lib/supabase/paginated-read';

export interface AccountCommentRow {
  account_id: string;
  created_at: string | null;
}

export interface AccountCommentRowsResult {
  rows: AccountCommentRow[];
  error: unknown;
}

/** Lee los comentarios de esas empresas (por trozos de ids), con el cliente que se le pase. */
export async function readAccountCommentRows(
  client: Pick<SupabaseClient, 'from'>,
  accountIds: readonly string[],
): Promise<AccountCommentRowsResult> {
  if (accountIds.length === 0) return { rows: [], error: null };
  const result = await fetchAllPagesInChunks<string, AccountCommentRow>(
    accountIds,
    IN_FILTER_CHUNK_SIZE,
    (chunk) =>
      ((from: number, to: number) =>
        client
          .from('record_comments')
          .select('account_id, created_at')
          .in('account_id', chunk)
          .order('id')
          .range(from, to)) as unknown as PageFetcher<AccountCommentRow>,
  );
  return { rows: result.rows, error: result.error ?? null };
}
