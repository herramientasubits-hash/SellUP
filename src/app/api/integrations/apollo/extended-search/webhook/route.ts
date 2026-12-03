// Búsqueda extendida — WEBHOOK de Apollo (waterfall de correo o teléfono).
//
// Apollo entrega aquí el resultado del waterfall que lanzó
// `startExtendedSearch`. Mismo esquema de seguridad que el webhook del reveal de
// teléfono: token compartido en `?token=` (o el header `x-apollo-webhook-token`),
// comparado en tiempo constante y fail-closed (sin token configurado ⇒ 401 y no
// se toca nada). El token es `APOLLO_EXTENDED_SEARCH_WEBHOOK_TOKEN` o, si no
// existe, el del reveal de teléfono (la URL se deriva de la de ese webhook).
//
// La respuesta se correlaciona por `?ref=<uuid>` (lo pone SellUp al lanzar). El
// cuerpo nunca se imprime: trae correos y teléfonos.
//
// Como el del reveal, responde 2xx a GET/HEAD/OPTIONS y a un POST sin `ref`
// SÓLO con token válido, por si Apollo prevalida la URL.

import { NextRequest, NextResponse } from 'next/server';
import { isApolloWebhookTokenAuthorized } from '@/modules/contact-enrichment/phone-reveal-webhook-core';
import { completeExtendedSearchByRef } from '@/modules/contact-enrichment/apollo-extended-search.server';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function expectedToken(): string | null {
  return process.env.APOLLO_EXTENDED_SEARCH_WEBHOOK_TOKEN?.trim() || process.env.APOLLO_PHONE_REVEAL_WEBHOOK_TOKEN?.trim() || null;
}

function isAuthorized(request: NextRequest): boolean {
  const provided =
    request.nextUrl.searchParams.get('token') ?? request.headers.get('x-apollo-webhook-token') ?? null;
  return isApolloWebhookTokenAuthorized(provided, expectedToken());
}

function validationResponse(request: NextRequest): NextResponse {
  if (!isAuthorized(request)) return NextResponse.json({ ok: false }, { status: 401 });
  return NextResponse.json({ ok: true, purpose: 'apollo_extended_search_webhook_validation' }, { status: 200 });
}

export async function GET(request: NextRequest): Promise<NextResponse> {
  return validationResponse(request);
}

export async function HEAD(request: NextRequest): Promise<NextResponse> {
  return new NextResponse(null, { status: isAuthorized(request) ? 200 : 401 });
}

export async function OPTIONS(request: NextRequest): Promise<NextResponse> {
  return new NextResponse(null, { status: isAuthorized(request) ? 204 : 401 });
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  if (!isAuthorized(request)) return NextResponse.json({ ok: false }, { status: 401 });

  const ref = request.nextUrl.searchParams.get('ref')?.trim() ?? '';
  // Ping de validación (token válido, sin ref): 2xx sin tocar nada.
  if (!ref) return NextResponse.json({ ok: true, purpose: 'ping' }, { status: 200 });
  if (!UUID.test(ref)) return NextResponse.json({ ok: false }, { status: 400 });

  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
    return NextResponse.json({ ok: false }, { status: 400 });
  }

  const outcome = await completeExtendedSearchByRef(ref, payload);
  // `unknown_ref` también responde 200: un reintento de Apollo no lo arregla.
  return NextResponse.json({ ok: true, outcome }, { status: 200 });
}
