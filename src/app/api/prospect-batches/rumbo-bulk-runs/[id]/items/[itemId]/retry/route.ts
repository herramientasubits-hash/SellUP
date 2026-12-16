import { NextResponse, after } from 'next/server';
import {
  currentActiveInternalUserId,
  retryRumboBulkItem,
} from '@/modules/prospect-batches/rumbo-bulk/rumbo-bulk-service.server';
import { kickRumboBulkServerStep } from '@/modules/prospect-batches/rumbo-bulk/rumbo-bulk-server-runner.server';

const NO_STORE = { 'Cache-Control': 'no-store' };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** «Reintentar»: relanza sólo esa empresa. Sólo quien lanzó el lote. */
export async function POST(_request: Request, { params }: { params: Promise<{ id: string; itemId: string }> }) {
  const { id, itemId } = await params;
  if (!UUID.test(id) || !UUID.test(itemId)) {
    return NextResponse.json({ ok: false, message: 'No encontré esa empresa.' }, { status: 404, headers: NO_STORE });
  }
  const userId = await currentActiveInternalUserId();
  if (!userId) return NextResponse.json({ ok: false, message: 'No autorizado' }, { status: 401, headers: NO_STORE });
  const result = await retryRumboBulkItem(userId, id, itemId);
  if (result.ok) after(() => kickRumboBulkServerStep({ runId: id, consecutiveWaits: 0, delayMs: 0 }).then(() => undefined));
  return NextResponse.json(result, { headers: NO_STORE });
}
