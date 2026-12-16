import { NextResponse } from 'next/server';
import {
  currentActiveInternalUserId,
  getRumboBulkRunForViewer,
} from '@/modules/prospect-batches/rumbo-bulk/rumbo-bulk-service.server';

const NO_STORE = { 'Cache-Control': 'no-store' };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Un grupo «[Proceso] por lotes» con sus filas (quien lo creó, su cadena hacia arriba y el admin). */
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!UUID.test(id)) return NextResponse.json({ ok: false, message: 'No encontré ese lote.' }, { status: 404, headers: NO_STORE });
  const userId = await currentActiveInternalUserId();
  if (!userId) return NextResponse.json({ ok: false, message: 'No autorizado' }, { status: 401, headers: NO_STORE });
  const run = await getRumboBulkRunForViewer(userId, id);
  if (!run) return NextResponse.json({ ok: false, message: 'No encontré ese lote.' }, { status: 404, headers: NO_STORE });
  return NextResponse.json({ ok: true, run }, { headers: NO_STORE });
}
