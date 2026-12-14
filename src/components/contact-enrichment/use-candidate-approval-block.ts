'use client';

import * as React from 'react';

/**
 * FEEDBACK 14-12 — pide al servidor si la empresa del contacto está a cargo de alguien fuera
 * del equipo. Se vuelve a pedir cuando cambia la empresa asociada (metadata). La acción se
 * importa al pedirla para que el grafo del servidor no entre en las pruebas de la ficha.
 */
export function useCandidateApprovalBlock(
  candidateId: string | null,
  enrichmentMetadata: unknown,
): string | null {
  // El texto se guarda con la llave que lo pidió: si cambia la empresa, el viejo no se muestra.
  const [state, setState] = React.useState<{ key: string; text: string | null }>({ key: '', text: null });
  const reassignmentKey = React.useMemo(() => {
    const meta = enrichmentMetadata as Record<string, unknown> | null;
    const reassignment = meta?.company_reassignment as { account_id?: unknown } | undefined;
    return typeof reassignment?.account_id === 'string' ? reassignment.account_id : '';
  }, [enrichmentMetadata]);

  const requestKey = `${candidateId ?? ''}|${reassignmentKey}`;

  React.useEffect(() => {
    if (!candidateId) return;
    let cancelled = false;
    import('@/modules/contact-enrichment/candidate-approval-block-actions')
      .then((m) => m.getContactCandidateApprovalBlockAction(candidateId))
      .then((text) => {
        if (!cancelled) setState({ key: requestKey, text });
      })
      .catch(() => {
        if (!cancelled) setState({ key: requestKey, text: null });
      });
    return () => {
      cancelled = true;
    };
  }, [candidateId, requestKey]);

  return state.key === requestKey ? state.text : null;
}
