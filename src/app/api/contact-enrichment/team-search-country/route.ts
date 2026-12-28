import { NextResponse } from 'next/server';
import { activeInternalUserIdForRoute } from '@/modules/contact-enrichment/route-auth.server';
import { readTeamSearchCountry } from '@/modules/contact-enrichment/team-search-country.server';

/**
 * Agente 2 · los países que atiende el equipo de quien está en sesión, para saber si
 * hay que preguntar dónde buscar contactos. Por ruta y no como acción del servidor (las acciones van en fila). Sólo lee.
 */
const NO_STORE = { 'Cache-Control': 'no-store' };

export async function GET() {
  const internalUserId = await activeInternalUserIdForRoute();
  if (!internalUserId) {
    return NextResponse.json({ success: false, error: 'Tu sesión se cerró. Vuelve a iniciar sesión.' }, { status: 401, headers: NO_STORE });
  }
  try {
    return NextResponse.json({ success: true, data: await readTeamSearchCountry(internalUserId) }, { headers: NO_STORE });
  } catch (err) {
    console.error('[contact-enrichment] no se pudo leer el país del equipo:', err);
    return NextResponse.json({ success: false, error: 'No se pudo leer el país del equipo' }, { status: 500, headers: NO_STORE });
  }
}
