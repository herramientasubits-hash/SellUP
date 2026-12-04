import { NextResponse, type NextRequest } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { getDiscardedProspectDetail } from '@/modules/prospect-discards/queries';
import {
  buildDiscardedProspectExtras,
  type DiscardedProspectDetailResponse,
} from '@/modules/prospect-discards/discard-detail';

/**
 * Feedback 04-12 — lo extra de la ficha de una descartada (datos completos y vínculo con
 * HubSpot). Sólo lectura con la sesión: el alcance es el de la lista
 * (`getDiscardedProspectDetail`). Es una ruta y no una acción del servidor para no hacer
 * cola delante de la navegación.
 *
 * GET ?itemId=disposition:<uuid> | candidate:<uuid>
 */

const NO_STORE = { 'Cache-Control': 'no-store' };
const BASE_COLUMNS = 'legal_name, website, city, company_size, tax_identifier, matched_hubspot_company_id, matched_account_id, metadata';
const ITEM_ID = /^(disposition|candidate):[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function GET(request: NextRequest) {
  const itemId = request.nextUrl.searchParams.get('itemId') ?? '';
  if (!ITEM_ID.test(itemId)) return NextResponse.json({ error: 'invalid_request' }, { status: 400, headers: NO_STORE });

  let item: Awaited<ReturnType<typeof getDiscardedProspectDetail>>;
  try {
    item = await getDiscardedProspectDetail(itemId);
  } catch {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401, headers: NO_STORE });
  }
  if (!item) {
    return NextResponse.json({ status: 'not_found' } satisfies DiscardedProspectDetailResponse, { headers: NO_STORE });
  }

  const candidateId = item.candidateId ?? item.resultingCandidateId;
  let candidate: Record<string, unknown> | null = null;
  if (candidateId) {
    const supabase = await createClient();
    const read = (columns: string) => supabase.from('prospect_candidates').select(columns).eq('id', candidateId).maybeSingle();
    // `employee_count` y `linkedin_url` son columnas más nuevas: si faltan, se lee sin ellas.
    let result = await read(`${BASE_COLUMNS}, employee_count, linkedin_url`);
    if (result.error) result = await read(BASE_COLUMNS);
    candidate = result.error ? null : ((result.data as unknown as Record<string, unknown> | null) ?? null);
  }

  const response: DiscardedProspectDetailResponse = {
    status: 'ok',
    extras: buildDiscardedProspectExtras({ candidate, evidence: item.evidence }),
  };
  return NextResponse.json(response, { headers: NO_STORE });
}
