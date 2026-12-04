import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { resolveActiveInternalUserId } from '@/server/agents/first-call/request-user.server';
import { NAME_SEARCH_MAX_COMPANIES } from '@/modules/prospect-batches/name-search/name-search';
import { checkNamesInSellUpAndHubSpot } from '@/server/prospect-batches/name-search/name-search-check.server';

/**
 * A1-NAME-SEARCH-2 — «Empresas por nombre», antes de buscar: ¿ya están en SellUp o en
 * HubSpot, y en qué país? Sólo lectura, sin costo. Ruta y no acción del servidor: el
 * navegador manda las acciones de a una y la consulta a HubSpot tarda unos segundos.
 */

const NO_STORE = { 'Cache-Control': 'no-store' };

const bodySchema = z.object({
  names: z.array(z.string().trim().min(2).max(200)).min(1).max(NAME_SEARCH_MAX_COMPANIES),
});

export async function POST(request: NextRequest) {
  const userId = await resolveActiveInternalUserId();
  if (userId === null) return NextResponse.json({ error: 'unauthorized' }, { status: 401, headers: NO_STORE });
  if (userId === 'forbidden') return NextResponse.json({ error: 'forbidden' }, { status: 403, headers: NO_STORE });

  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: 'invalid_request' }, { status: 400, headers: NO_STORE });

  try {
    const checks = await checkNamesInSellUpAndHubSpot(parsed.data.names);
    return NextResponse.json({ status: 'ok', checks }, { headers: NO_STORE });
  } catch (error) {
    console.error('[name-search-check] no se pudo mirar en SellUp:', error instanceof Error ? error.message : error);
    return NextResponse.json({ status: 'unavailable' }, { headers: NO_STORE });
  }
}
