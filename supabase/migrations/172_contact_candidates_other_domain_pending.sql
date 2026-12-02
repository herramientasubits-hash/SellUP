-- 172 — «Posibles contactos con otros dominios» (propuesta 01-12, búsqueda con todos los dominios).
--
-- Lusha Prospecting ya devolvió (y cobró) a personas cuyo dominio no es ninguno de los de la
-- empresa. Hasta ahora SellUp las descartaba sin guardar nada. Con esta propuesta, las que
-- cumplen el perfil (cargo, área y rango) se guardan SIN revelar (costo 0) como candidatos con
-- un estado propio, `other_domain_pending`, y se muestran en la pestaña Contactos de la empresa,
-- debajo de «Contactos en HubSpot». NO aparecen en «Por revisar» (todas sus consultas piden
-- `status = 'pending_review'`).
--
--   - «Buscar correo» con éxito → `pending_review` (pasa a «Por revisar»).
--   - «Aprobar» → `approved` por el flujo de aprobación de siempre (116).
--   - «Descartar» → `discarded`, sólo para esa empresa.
--
-- Sólo amplía la lista de estados permitidos y agrega un índice parcial para el apartado.
-- No toca filas existentes, ni RLS, ni las funciones de aprobación o de teléfonos: un candidato
-- `other_domain_pending` no es aprobable por 116 hasta que la acción lo pasa a `pending_review`.

ALTER TABLE public.contact_enrichment_candidates
  DROP CONSTRAINT IF EXISTS contact_enrichment_candidates_status_check;

ALTER TABLE public.contact_enrichment_candidates
  ADD CONSTRAINT contact_enrichment_candidates_status_check
  CHECK (status IN ('pending_review', 'approved', 'discarded', 'duplicate', 'other_domain_pending'));

CREATE INDEX IF NOT EXISTS idx_contact_enrichment_candidates_other_domain_pending
  ON public.contact_enrichment_candidates (enrichment_run_id)
  WHERE status = 'other_domain_pending';
