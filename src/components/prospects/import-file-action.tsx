import * as React from 'react';
import { Upload } from '@/icons';

import type { RailActionSpec } from '@/components/action-rail';

/**
 * «Importar archivo» está SIEMPRE a mano (feedback de vendedores 04-12): en
 * Empresas, Búsquedas, Por revisar y Descartadas, y no se va cuando hay filas
 * marcadas — la barra la sigue mostrando junto a las acciones de la selección.
 * Sólo depende de la capacidad `importarArchivos`, que decide el servidor.
 */
export const IMPORT_FILE_ACTION_SCOPE = ['screen', 'single', 'bulk'] as const;

export function buildImportFileAction(onSelect: () => void): RailActionSpec {
  return {
    id: 'import',
    label: 'Importar archivo',
    icon: <Upload aria-hidden="true" />,
    scope: IMPORT_FILE_ACTION_SCOPE,
    onSelect,
  };
}
