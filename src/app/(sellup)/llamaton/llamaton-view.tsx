import { PageHeader } from '@/components/shared/page-header';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import type { LlamatonMode } from '@/modules/llamaton/actions';
import type { LlamatonRealRun } from '@/modules/llamaton/llamaton-history';
import { LlamatonRealRuns } from './llamaton-real-runs';

interface LlamatonViewProps {
  mode: LlamatonMode;
  runs: LlamatonRealRun[];
}

function onOff(on: boolean): string {
  return on ? 'encendido' : 'apagado';
}

function ModeAlert({ mode }: { mode: LlamatonMode }) {
  return (
    <Alert variant={mode.enabled ? 'info' : 'warning'}>
      <AlertTitle>{mode.enabled ? 'Encendido: corre cada día a las 8:00' : 'Apagado: hoy no corre'}</AlertTitle>
      <AlertDescription>
        Búsqueda de 1 contacto: {onOff(mode.contactSearch)} · Estado en HubSpot: {onOff(mode.hubspotStatus)}
        {mode.statusValuesDefined ? '' : ' (faltan definir «Enriquecido parcial» y «Completa»)'} · Datos en HubSpot: {onOff(mode.hubspotData)}.
      </AlertDescription>
    </Alert>
  );
}

export function LlamatonView({ mode, runs }: LlamatonViewProps) {
  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Llamatón"
        description="Las empresas que Growth envía desde HubSpot con «Envío SellUp» y qué hizo SellUp con cada una en cada corrida."
      />
      <ModeAlert mode={mode} />
      <LlamatonRealRuns runs={runs} />
    </div>
  );
}
