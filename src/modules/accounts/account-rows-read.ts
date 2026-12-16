// LISTA-COMPLETA-1 (16-12): la Lista de empresas leía sólo las 200 más nuevas y su buscador,
// filtros e indicadores (que corren en el navegador) no veían las demás. Se leen todas, por
// páginas: la API de Supabase corta en 1.000 filas por pedido sin avisar.

import { fetchAllPages, READ_PAGE_SIZE } from '@/lib/supabase/paginated-read';

export interface AccountRowsError {
  message: string;
  code?: string;
}

/**
 * Todas las filas de una lectura de empresas (o de sus contactos). `readPage` debe crear la consulta de nuevo en
 * cada llamada y ordenarla por una clave estable (terminada en `id`). El error vuelve entero,
 * con su código; con error no se devuelven filas a medias.
 */
export async function readAllAccountRows<T extends { id: string }>(
  readPage: (from: number, to: number) => PromiseLike<{ data: unknown; error: AccountRowsError | null }>,
  pageSize: number = READ_PAGE_SIZE,
): Promise<{ rows: T[]; error: AccountRowsError | null }> {
  let failure: AccountRowsError | null = null;
  const result = await fetchAllPages<T>(
    async (from, to) => {
      const { data, error } = await readPage(from, to);
      if (error) failure = error;
      return { data: (data ?? []) as T[], error };
    },
    { pageSize },
  );
  if (result.error) return { rows: [], error: failure ?? { message: result.error } };
  // Si entra una empresa entre dos páginas, la última de una puede repetirse en la siguiente.
  return { rows: [...new Map(result.rows.map((row) => [row.id, row])).values()], error: null };
}
