import { NextResponse, after } from 'next/server';
import {
  createRumboBulkRun,
  currentActiveInternalUserId,
  listRumboBulkRunsForViewer,
} from '@/modules/prospect-batches/rumbo-bulk/rumbo-bulk-service.server';
import { startRumboBulkServerChains } from '@/modules/prospect-batches/rumbo-bulk/rumbo-bulk-server-runner.server';

/**
 * Rumbo «para empresas por lotes» (propuesta 15-12).
 *
 * GET: los grupos que ve quien mira (`?running=1`: sólo los suyos en curso, para el
 * Centro de procesos). POST: crea un grupo con la tabla pegada y las respuestas comunes;
 * la búsqueda por ID y nombre de cada fila es interna y corre al conducirlo.
 *
 * Por ruta y no server action: el Centro de procesos pide pasos de hasta 300 s y el
 * navegador no puede quedar en cola detrás de ellos.
 */
const NO_STORE = { 'Cache-Control': 'no-store' };

export async function GET(request: Request) {
  const userId = await currentActiveInternalUserId();
  if (!userId) return NextResponse.json({ ok: false, message: 'No autorizado' }, { status: 401, headers: NO_STORE });
  const running = new URL(request.url).searchParams.get('running') === '1';
  const runs = await listRumboBulkRunsForViewer(userId, running ? { onlyOwnRunning: true } : {});
  return NextResponse.json({ ok: true, runs }, { headers: NO_STORE });
}

export async function POST(request: Request) {
  const userId = await currentActiveInternalUserId();
  if (!userId) return NextResponse.json({ ok: false, message: 'No autorizado' }, { status: 401, headers: NO_STORE });
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ ok: false, message: 'No pudimos leer el lote.' }, { status: 400, headers: NO_STORE });
  }
  const created = await createRumboBulkRun(userId, body);
  // Sección 5 — se puede cerrar la pestaña: con la cadena del servidor encendida, el
  // servidor lo conduce solo (2 a la vez). Si no, lo conduce el Centro de procesos.
  if (created.ok) after(() => startRumboBulkServerChains(created.runId));
  return NextResponse.json(created, { headers: NO_STORE });
}
