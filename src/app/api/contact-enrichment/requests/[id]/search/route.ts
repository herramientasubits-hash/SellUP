import { NextResponse, type NextRequest } from 'next/server';
import { runAutomaticContactEnrichmentForRequestCore } from '@/modules/contact-enrichment/automatic-routing-action-core';
import { activeInternalUserIdForRoute } from '@/modules/contact-enrichment/route-auth.server';
import { canSeeContactEnrichmentRequest } from '@/modules/contact-enrichment/candidate-scope.server';
import { createClient } from '@/lib/supabase/server';
import { completeContactSearch } from '@/modules/contact-enrichment/contact-search-follow-up.server';
import { parseSearchCountryCodes, SEARCH_COUNTRY_INVALID_COPY } from '@/modules/contact-enrichment/search-country-core';
import { loadAccountProfileGapsForRequest } from '@/modules/accounts/account-profile-gaps.server';

/**
 * Agente 2 · buscar los contactos de una empresa con Rumbo (dueña 20-10).
 *
 * POST: corre el mismo enrutador automático (Apollo y, si no alcanza, Lusha) que antes
 * llamaba el asistente como acción del servidor. Por ruta para que varias búsquedas
 * puedan ir a la vez y el panel se pueda cerrar sin cortarla. Los candidatos quedan
 * «por revisar», salvo los contactos de HubSpot con correo, teléfono y LinkedIn, que se
 * aprueban solos y pasan a Contactos (Bryan 29-10, ver contact-search-follow-up-core.ts).
 */
export const maxDuration = 300;

const NO_STORE = { 'Cache-Control': 'no-store' };

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const startedAtMs = Date.now();
  const internalUserId = await activeInternalUserIdForRoute();
  if (!internalUserId) {
    return NextResponse.json({ ok: false, code: 'unauthorized', message: 'Inicia sesión.' }, { status: 401, headers: NO_STORE });
  }
  const { id } = await params;
  try {
    // Alcance comercial: sólo se lanza una solicitud propia (o del equipo, o admin). Una ajena
    // responde como inexistente y no gasta créditos.
    if (!(await canSeeContactEnrichmentRequest(await createClient(), id))) {
      return NextResponse.json(
        { ok: false, code: 'not_found', message: 'No encontramos esa búsqueda.' },
        { status: 404, headers: NO_STORE },
      );
    }
    // Los países elegidos (28-12) llegan del navegador: se validan antes de gastar. Sin cuerpo, el del pedido.
    const body = (await request.json().catch(() => null)) as { searchCountryCodes?: unknown } | null;
    const searchCountryCodes = parseSearchCountryCodes(body?.searchCountryCodes);
    if (!searchCountryCodes) {
      return NextResponse.json(
        { ok: false, code: 'invalid_country', message: SEARCH_COUNTRY_INVALID_COPY },
        { status: 400, headers: NO_STORE },
      );
    }
    const routed = await runAutomaticContactEnrichmentForRequestCore(id, internalUserId, new Date().toISOString(), {}, searchCountryCodes);
    const completed = await completeContactSearch(id, routed, { triggeredBy: internalUserId, startedAtMs });
    // Ficha de empresa (02-12): si a la empresa le faltan otros dominios o LinkedIn, el aviso lo dice.
    const gaps = completed.success ? await loadAccountProfileGapsForRequest(id) : null;
    const result = gaps ? { ...completed, accountProfileGaps: gaps } : completed;
    return NextResponse.json({ ok: true, result }, { headers: NO_STORE });
  } catch (err) {
    console.error('[agent2] contact search failed:', err instanceof Error ? err.message : err);
    return NextResponse.json(
      { ok: false, code: 'unexpected_error', message: 'Algo falló al buscar contactos. Vuelve a intentarlo.' },
      { status: 500, headers: NO_STORE },
    );
  }
}
