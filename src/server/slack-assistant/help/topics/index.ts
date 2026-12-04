// Guía de uso de SellUp: todas las fichas (una por tema), escritas desde el código.
import type { HelpTopic } from '../types';
import { EMPRESAS_TOPICS } from './empresas';
import { CONTACTOS_RUMBO_TOPICS } from './contactos-rumbo';
import { ADMIN_TOPICS } from './admin';
import { NOVEDADES_EMPRESAS_TOPICS } from './novedades-empresas';
import { NOVEDADES_CONTACTOS_TOPICS } from './novedades-contactos';
import { NOVEDADES_HERRAMIENTAS_TOPICS } from './novedades-herramientas';

export const HELP_TOPICS: readonly HelpTopic[] = [
  ...EMPRESAS_TOPICS,
  ...NOVEDADES_EMPRESAS_TOPICS,
  ...CONTACTOS_RUMBO_TOPICS,
  ...NOVEDADES_CONTACTOS_TOPICS,
  ...ADMIN_TOPICS,
  ...NOVEDADES_HERRAMIENTAS_TOPICS,
];
