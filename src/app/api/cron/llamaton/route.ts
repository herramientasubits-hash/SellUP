/**
 * POST /api/cron/llamaton
 *
 * LLAMATON-1 — una ronda del llamatón HubSpot → SellUp. La primera la pide el cron de las
 * 8:00 Bogotá (`phone-reveal-recovery`, decisión de la dueña 11-12); cada ronda pide la
 * siguiente si quedó trabajo (como mucho LLAMATON_MAX_ROUNDS).
 *
 * Misma autorización fail-closed que los crons: sin `CRON_SECRET` nadie entra. Con
 * ENABLE_LLAMATON apagada responde 200 sin hacer nada. Responde 202 al instante y trabaja
 * en su propio `after()`.
 */
import { after, NextRequest, NextResponse } from 'next/server';
import {
  authorizeRecoveryCronRequest,
  extractCronSecretFromAuthorizationHeader,
} from '@/modules/contact-enrichment/phone-reveal-recovery-cron-core';
import { readLlamatonSwitches } from '@/modules/llamaton/llamaton-flags';
import { parseLlamatonRoundRequest } from '@/modules/llamaton/llamaton-run';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

/** Plazo para EMPEZAR empresas: deja margen para que terminen las que están en curso. */
const ROUND_DEADLINE_MS = 180_000;

export async function POST(request: NextRequest) {
  const auth = authorizeRecoveryCronRequest(
    extractCronSecretFromAuthorizationHeader(request.headers.get('Authorization')),
    process.env.CRON_SECRET,
  );
  if (!auth.authorized) {
    console.warn(`[llamaton] Unauthorized round attempt (${auth.denialCode}).`);
    return NextResponse.json({ error: 'No autorizado' }, { status: 401 });
  }
  if (!readLlamatonSwitches().enabled) {
    return NextResponse.json({ accepted: false, reason: 'llamaton_disabled' }, { status: 200 });
  }
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Cuerpo inválido' }, { status: 400 });
  }
  const parsed = parseLlamatonRoundRequest(body);
  if (!parsed) return NextResponse.json({ error: 'Cuerpo inválido' }, { status: 400 });

  after(async () => {
    const { runLlamatonRoundWithDefaults } = await import('@/modules/llamaton/llamaton-run.server');
    try {
      const outcome = await runLlamatonRoundWithDefaults(parsed, ROUND_DEADLINE_MS);
      console.info('[llamaton] round', { round: parsed.round, ...outcome });
    } catch (err) {
      console.error('[llamaton] round failed', err instanceof Error ? err.message : 'unknown_error');
    }
  });
  return NextResponse.json({ accepted: true, round: parsed.round }, { status: 202 });
}
