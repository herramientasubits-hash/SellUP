import { NextResponse, type NextRequest } from 'next/server';
import { resolveActiveInternalUserId } from '@/server/agents/first-call/request-user.server';
import { getHubSpotCallSummary, summarizeHubSpotCall } from '@/modules/hubspot-lookup/call-summary.server';

/**
 * «Resumir con IA» una llamada de HubSpot (pedido de la dueña 04-12). Ruta y no acción del
 * servidor: resumir tarda unos segundos y no debe trabar la navegación.
 *
 * GET  ?id=<callId> → el resumen ya guardado (no gasta).
 * POST ?id=<callId> → lo genera con Claude si todavía no existe (gasta; va a «Uso de IA»).
 *
 * Cualquier persona activa (igual que la consulta de HubSpot). HubSpot sólo se lee.
 */

const NO_STORE = { 'Cache-Control': 'no-store' };

async function activeUser(): Promise<string | NextResponse> {
  const userId = await resolveActiveInternalUserId();
  if (userId === null) return NextResponse.json({ error: 'unauthorized' }, { status: 401, headers: NO_STORE });
  if (userId === 'forbidden') return NextResponse.json({ error: 'forbidden' }, { status: 403, headers: NO_STORE });
  return userId;
}

export async function GET(request: NextRequest) {
  const user = await activeUser();
  if (typeof user !== 'string') return user;
  return NextResponse.json(await getHubSpotCallSummary(request.nextUrl.searchParams.get('id')), { headers: NO_STORE });
}

export async function POST(request: NextRequest) {
  const user = await activeUser();
  if (typeof user !== 'string') return user;
  return NextResponse.json(await summarizeHubSpotCall(request.nextUrl.searchParams.get('id'), user), { headers: NO_STORE });
}
