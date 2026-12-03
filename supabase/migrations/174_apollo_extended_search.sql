-- ============================================================
-- 174 — Búsqueda extendida (waterfall de Apollo como último recurso)
-- ============================================================
-- ⚠️ NO APLICADA EN PRODUCCIÓN. Se aplica sólo con autorización explícita de la
-- dueña, después del merge. Mientras no esté aplicada, la app esconde la
-- función (las tablas no existen ⇒ «no disponible»), no falla.
--
-- Propuesta de Bryan (03-12): cuando Apollo y Lusha no encuentran el correo o
-- el teléfono de un contacto, la persona puede lanzar una «búsqueda extendida»:
-- SellUp le pide a Apollo su waterfall (`run_waterfall_email` o
-- `run_waterfall_phone`, con las fuentes que el admin configuró en Apollo).
-- Apollo responde minutos después por webhook; SellUp avisa (toast, campanita
-- y Slack) y lo encontrado queda POR REVISAR: la persona lo guarda o lo
-- descarta, y lo guardado sigue el flujo de siempre hacia HubSpot.
--
-- Dos tablas:
--
--   · apollo_extended_search_settings — la preferencia de cada persona: si la
--     activó y cuándo vio la explicación (el modal sale una sola vez solo).
--   · apollo_extended_searches — cada búsqueda: quién, qué contacto, qué dato
--     (correo o teléfono), estado, lo que encontró y lo que cobró Apollo
--     (créditos reales de `credits_consumed`, y su costo en dólares).
--
-- Qué NO hace:
--   · No toca candidatos, contactos ni teléfonos: guardar lo encontrado lo hace
--     la app con los escritores de siempre, cuando la persona lo aprueba.
--   · No toca presupuestos ni reglas: el gasto queda en provider_usage_logs
--     como cualquier otra consulta y cuenta en el presupuesto individual.
--   · No toca filas existentes.
--
-- Acceso: igual que 163, 165 y 168, sólo el servidor con la llave de servicio.
-- La app comprueba antes que la persona pueda ver el contacto y pone el autor
-- desde la sesión. Ni `anon` ni `authenticated` leen ni escriben directo.
-- ============================================================

BEGIN;

CREATE TABLE IF NOT EXISTS public.apollo_extended_search_settings (
  internal_user_id UUID        PRIMARY KEY REFERENCES public.internal_users(id) ON DELETE CASCADE,
  enabled          BOOLEAN     NOT NULL DEFAULT false,
  intro_seen_at    TIMESTAMPTZ,
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.apollo_extended_search_settings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.apollo_extended_search_settings FROM anon, authenticated;
DROP POLICY IF EXISTS "service_role full access" ON public.apollo_extended_search_settings;
CREATE POLICY "service_role full access" ON public.apollo_extended_search_settings
  FOR ALL TO service_role USING (true) WITH CHECK (true);

CREATE TABLE IF NOT EXISTS public.apollo_extended_searches (
  id                UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  requested_by      UUID        NOT NULL REFERENCES public.internal_users(id) ON DELETE CASCADE,
  candidate_id      UUID        NOT NULL REFERENCES public.contact_enrichment_candidates(id) ON DELETE CASCADE,
  channel           TEXT        NOT NULL CHECK (channel IN ('email', 'phone')),
  status            TEXT        NOT NULL DEFAULT 'pending'
                                CHECK (status IN ('pending', 'found', 'not_found', 'error', 'saved', 'discarded')),
  -- Ref opaco (UUID) que viaja en la webhook_url para correlacionar la respuesta.
  webhook_ref       UUID        NOT NULL UNIQUE,
  -- `request_id_str` de Apollo: sirve para pedir el resultado si el webhook se pierde.
  apollo_request_id TEXT,
  found_value       TEXT,
  credits_consumed  NUMERIC,
  cost_usd          NUMERIC,
  error_code        TEXT,
  -- Traza sin datos personales: fuentes que Apollo probó y su resultado.
  metadata          JSONB       NOT NULL DEFAULT '{}'::jsonb,
  -- Para mostrar el aviso emergente una sola vez.
  toast_shown_at    TIMESTAMPTZ,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  completed_at      TIMESTAMPTZ,
  decided_at        TIMESTAMPTZ
);

-- Una sola búsqueda en curso por contacto y dato: dos clics no cobran dos veces.
CREATE UNIQUE INDEX IF NOT EXISTS apollo_extended_searches_one_pending
  ON public.apollo_extended_searches (candidate_id, channel)
  WHERE status = 'pending';

CREATE INDEX IF NOT EXISTS apollo_extended_searches_candidate
  ON public.apollo_extended_searches (candidate_id, channel, created_at DESC);

CREATE INDEX IF NOT EXISTS apollo_extended_searches_requester_unseen
  ON public.apollo_extended_searches (requested_by, created_at DESC)
  WHERE toast_shown_at IS NULL;

ALTER TABLE public.apollo_extended_searches ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.apollo_extended_searches FROM anon, authenticated;
DROP POLICY IF EXISTS "service_role full access" ON public.apollo_extended_searches;
CREATE POLICY "service_role full access" ON public.apollo_extended_searches
  FOR ALL TO service_role USING (true) WITH CHECK (true);

COMMIT;
