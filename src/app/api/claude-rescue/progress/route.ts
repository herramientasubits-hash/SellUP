import { NextResponse, type NextRequest } from 'next/server';
import { getCurrentUser, isCurrentUserAdmin } from '@/modules/access/actions';
import { readRescueProgress } from '@/server/agents/prospecting-toolkit/claude-classifier/rescue/rescue-progress.server';

/**
 * Rescate con IA · el avance para su panel (dueña 10-12). Ruta y no acción del
 * servidor a propósito: el panel pregunta cada pocos segundos y las acciones del
 * servidor van de a una y traban la navegación (Prod 19-10). Sólo administradores
 * (los mismos que pueden lanzar el rescate). Sólo lectura.
 *
 * GET ?since=<ms> → RescueProgressView.
 */

const NO_STORE = { 'Cache-Control': 'no-store' };
/** No más atrás que esto: el panel sigue un rescate, no la historia entera. */
const MAX_LOOKBACK_MS = 7 * 24 * 3_600_000;

export async function GET(request: NextRequest) {
  const since = Number(request.nextUrl.searchParams.get('since'));
  const now = Date.now();
  if (!Number.isFinite(since) || since <= 0 || since > now + 60_000 || now - since > MAX_LOOKBACK_MS) {
    return NextResponse.json({ error: 'invalid_request' }, { status: 400, headers: NO_STORE });
  }
  const [me, isAdmin] = await Promise.all([getCurrentUser(), isCurrentUserAdmin()]).catch(() => [null, false] as const);
  if (!me) return NextResponse.json({ error: 'unauthorized' }, { status: 401, headers: NO_STORE });
  if (me.access_status !== 'active' || !isAdmin) return NextResponse.json({ error: 'forbidden' }, { status: 403, headers: NO_STORE });
  try {
    return NextResponse.json(await readRescueProgress(since, now), { headers: NO_STORE });
  } catch (err) {
    console.error('[claude-rescue] progress read failed:', err instanceof Error ? err.message : err);
    return NextResponse.json({ error: 'unexpected_error' }, { status: 500, headers: NO_STORE });
  }
}
