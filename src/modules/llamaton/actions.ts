'use server';

// LLAMATON-1 — «Ensayar ahora» en la pantalla Llamatón. Sólo admin y Growth (decisión 4).
// El ensayo SÓLO LEE: ver `buildLlamatonShadowReport`.

import { createSupabaseAdminClient } from '@/lib/supabase/admin';
import { getAccessSnapshot } from '@/modules/access/capabilities.server';
import { isGrowthRole } from '@/modules/access/capabilities';
import { buildLlamatonShadowReport, defaultLlamatonShadowDeps, type LlamatonShadowReport } from './llamaton-shadow.server';

export type LlamatonShadowActionResult =
  | { ok: true; report: LlamatonShadowReport }
  | { ok: false; error: string };

export async function canSeeLlamaton(): Promise<boolean> {
  const access = await getAccessSnapshot();
  return Boolean(access.userId) && (access.isAdmin || isGrowthRole(access.roleKey));
}

export async function runLlamatonShadow(): Promise<LlamatonShadowActionResult> {
  if (!(await canSeeLlamaton())) return { ok: false, error: 'El llamatón lo ven sólo administradores y Growth.' };
  try {
    const report = await buildLlamatonShadowReport(defaultLlamatonShadowDeps(createSupabaseAdminClient()));
    return { ok: true, report };
  } catch (err) {
    console.error('[llamaton] ensayo falló', err);
    return { ok: false, error: 'No se pudo hacer el ensayo. Vuelve a intentarlo en unos minutos.' };
  }
}
