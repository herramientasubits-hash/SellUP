import { NextResponse } from 'next/server';
import {
  currentActiveInternalUserId,
  stepRumboBulkRun,
} from '@/modules/prospect-batches/rumbo-bulk/rumbo-bulk-service.server';

/**
 * Un paso de un grupo por lotes, con la sesión de quien lo lanzó: toma la siguiente
 * empresa si hay menos de 2 corriendo y corre su fase siguiente (la misma corrida que
 * «para una empresa»). El Centro de procesos pide 2 a la vez.
 */
export const maxDuration = 300;

const NO_STORE = { 'Cache-Control': 'no-store' };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function POST(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!UUID.test(id)) return NextResponse.json({ ok: false, message: 'No encontré ese lote.' }, { status: 404, headers: NO_STORE });
  const userId = await currentActiveInternalUserId();
  if (!userId) return NextResponse.json({ ok: false, message: 'No autorizado' }, { status: 401, headers: NO_STORE });
  return NextResponse.json(await stepRumboBulkRun(userId, id), { headers: NO_STORE });
}
