import { redirect } from 'next/navigation';
import { PageShell } from '@/components/layout/page-shell';
import { canSeeLlamaton, loadLlamatonOverview, runLlamatonShadow } from '@/modules/llamaton/actions';
import { LlamatonView } from './llamaton-view';

export const dynamic = 'force-dynamic';
// El ensayo revisa cientos de empresas en HubSpot (≈5 pedidos por segundo).
export const maxDuration = 300;

export const metadata = {
  title: 'Llamatón',
};

/**
 * Llamatón (dueña 10-12): las empresas que Growth envía desde HubSpot. Sólo admin y
 * Growth (decisión 4); el menú ya lo oculta y la URL tampoco lo abre.
 */
export default async function LlamatonPage() {
  if (!(await canSeeLlamaton())) redirect('/pipeline');
  const { mode, runs } = await loadLlamatonOverview();
  return (
    <PageShell width="wide">
      <LlamatonView runShadow={runLlamatonShadow} mode={mode} runs={runs} />
    </PageShell>
  );
}
