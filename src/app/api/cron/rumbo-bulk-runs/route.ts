/**
 * POST /api/cron/rumbo-bulk-runs
 *
 * Rumbo «para empresas por lotes» corre solo en el servidor (propuesta 15-12, sección 5):
 * corre UN paso a nombre de quien lanzó el lote y, si queda trabajo, pide el siguiente.
 *
 * No la llama Vercel Cron: la llama el propio servidor al crear el lote y al terminar
 * cada paso (como `bulk-search-rounds`). Vive bajo `api/cron/`: sin cookie de sesión,
 * excluida del proxy y autenticada SÓLO con `CRON_SECRET`, fail-closed. Responde 202 y
 * trabaja después (`after`). Apagada (`ENABLE_RUMBO_BULK_SERVER_RUNNER`), no hace nada.
 */
import { NextResponse, after } from 'next/server';
import {
  authorizeRecoveryCronRequest,
  extractCronSecretFromAuthorizationHeader,
} from '@/modules/contact-enrichment/phone-reveal-recovery-cron-core';
import { decideRumboBulkChain, parseRumboBulkChainRequest } from '@/modules/prospect-batches/rumbo-bulk/rumbo-bulk-server-chain';

export const dynamic = 'force-dynamic';
// Un paso es una corrida normal de Rumbo: el mismo tiempo que su ruta.
export const maxDuration = 300;

const NO_STORE = { 'Cache-Control': 'no-store' };

export async function POST(request: Request) {
  const auth = authorizeRecoveryCronRequest(
    extractCronSecretFromAuthorizationHeader(request.headers.get('Authorization')),
    process.env.CRON_SECRET,
  );
  if (!auth.authorized) {
    console.warn(`[RumboBulkServerRunner] pedido no autorizado (${auth.denialCode}).`);
    return NextResponse.json({ error: 'No autorizado' }, { status: 401, headers: NO_STORE });
  }
  const { isRumboBulkServerRunnerEnabled, kickRumboBulkServerStep, runRumboBulkStepOnServer } = await import(
    '@/modules/prospect-batches/rumbo-bulk/rumbo-bulk-server-runner.server'
  );
  if (!isRumboBulkServerRunnerEnabled()) {
    return NextResponse.json({ ok: true, skipped: 'flag_off' }, { headers: NO_STORE });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    body = null;
  }
  const chain = parseRumboBulkChainRequest(body);
  if (!chain) return NextResponse.json({ ok: false, error: 'Petición inválida.' }, { status: 400, headers: NO_STORE });

  after(async () => {
    if (chain.delayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, chain.delayMs));
      await kickRumboBulkServerStep({ ...chain, delayMs: 0 });
      return;
    }
    const step = await runRumboBulkStepOnServer(chain.runId);
    const decision = decideRumboBulkChain(step.ok ? { ok: true, next: step.next } : { ok: false }, chain.consecutiveWaits);
    if (decision.kind === 'stop') return;
    await kickRumboBulkServerStep({ runId: chain.runId, consecutiveWaits: decision.consecutiveWaits, delayMs: decision.delayMs });
  });

  return NextResponse.json({ ok: true, accepted: true }, { status: 202, headers: NO_STORE });
}
