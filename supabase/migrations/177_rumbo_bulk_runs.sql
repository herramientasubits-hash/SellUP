-- ============================================================
-- 177 — Rumbo «para empresas por lotes» (propuesta 15-12, Bryan)
-- ============================================================
-- Árbol, Competidores, Proveedores y «Enriquecer empresa de HubSpot» se pueden
-- lanzar para una lista de hasta 20 empresas (Company ID y/o nombre). Cada empresa
-- corre la MISMA corrida que «para una empresa» (su propio lote en Búsquedas); esta
-- migración sólo guarda el grupo y el estado de cada fila:
--
--   · rumbo_bulk_runs  — el grupo: qué proceso, las respuestas comunes y quién lo lanzó.
--   · rumbo_bulk_items — una fila por empresa: lo escrito (ID / nombre), la empresa
--     resuelta, los lotes que dejó, su estado y su error.
--
-- Sólo el service_role toca las tablas (igual que la búsqueda masiva, 159): la app
-- decide quién ve cada grupo (quien lo creó, su cadena hacia arriba y el admin) con
-- el alcance comercial de siempre.
--
-- `claim_rumbo_bulk_item` toma la siguiente fila en espera sólo si hay menos de
-- `p_max_running` corriendo (2 a la vez, D4). Una fila «corriendo» desde hace más
-- de 8 minutos ya no puede seguir viva (una corrida vive 300 s): se cierra como
-- fallida para que no ocupe un lugar para siempre.
--
-- Índices de enlace (sección 8): cada lote guarda `metadata.reference_company` con
-- la empresa de la que se buscó; la empresa lee sus búsquedas por esos datos.
--
-- Reaplicable: IF NOT EXISTS / CREATE OR REPLACE.
-- ============================================================

BEGIN;

CREATE TABLE IF NOT EXISTS rumbo_bulk_runs (
    id           UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
    created_by   UUID        NOT NULL REFERENCES internal_users(id) ON DELETE CASCADE,
    mode         TEXT        NOT NULL
        CHECK (mode IN ('corporate_tree', 'competitors', 'suppliers', 'hubspot_enrichment')),
    -- Las respuestas comunes a todo el lote, ya validadas por el servidor.
    answers      JSONB       NOT NULL DEFAULT '{}'::jsonb,
    status       TEXT        NOT NULL DEFAULT 'running'
        CHECK (status IN ('running', 'completed', 'cancelled')),
    total_items  INTEGER     NOT NULL CHECK (total_items BETWEEN 1 AND 20),
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    finished_at  TIMESTAMPTZ NULL
);

CREATE INDEX IF NOT EXISTS idx_rumbo_bulk_runs_created_by
    ON rumbo_bulk_runs (created_by, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_rumbo_bulk_runs_running
    ON rumbo_bulk_runs (status)
    WHERE status = 'running';

DROP TRIGGER IF EXISTS rumbo_bulk_runs_set_updated_at ON rumbo_bulk_runs;
CREATE TRIGGER rumbo_bulk_runs_set_updated_at
    BEFORE UPDATE ON rumbo_bulk_runs
    FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE IF NOT EXISTS rumbo_bulk_items (
    id                 UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
    run_id             UUID        NOT NULL REFERENCES rumbo_bulk_runs(id) ON DELETE CASCADE,
    position           INTEGER     NOT NULL CHECK (position >= 0),
    -- Lo que escribió la persona (uno de los dos, o ambos).
    input_hubspot_id   TEXT        NULL,
    input_name         TEXT        NULL,
    -- La empresa resuelta por ID y nombre (búsqueda interna, sección 3).
    resolved           JSONB       NULL,
    status             TEXT        NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'running', 'done', 'failed', 'not_found')),
    -- Los lotes que dejó (Competidores con varios países deja uno por país).
    batch_ids          UUID[]      NOT NULL DEFAULT '{}'::uuid[],
    -- La identidad de la corrida: se renueva en cada intento.
    client_request_id  UUID        NOT NULL DEFAULT gen_random_uuid(),
    result             JSONB       NULL,
    error              TEXT        NULL,
    note               TEXT        NULL,
    attempts           INTEGER     NOT NULL DEFAULT 0 CHECK (attempts >= 0),
    started_at         TIMESTAMPTZ NULL,
    finished_at        TIMESTAMPTZ NULL,
    created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
    CHECK (input_hubspot_id IS NOT NULL OR input_name IS NOT NULL),
    UNIQUE (run_id, position)
);

CREATE INDEX IF NOT EXISTS idx_rumbo_bulk_items_run
    ON rumbo_bulk_items (run_id, position);

CREATE INDEX IF NOT EXISTS idx_rumbo_bulk_items_batch_ids
    ON rumbo_bulk_items USING GIN (batch_ids);

ALTER TABLE rumbo_bulk_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE rumbo_bulk_runs FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE rumbo_bulk_runs FROM PUBLIC;
REVOKE ALL ON TABLE rumbo_bulk_runs FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON TABLE rumbo_bulk_runs TO service_role;

ALTER TABLE rumbo_bulk_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE rumbo_bulk_items FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE rumbo_bulk_items FROM PUBLIC;
REVOKE ALL ON TABLE rumbo_bulk_items FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON TABLE rumbo_bulk_items TO service_role;

-- La siguiente fila en espera, si hay lugar (2 a la vez). Devuelve 0 o 1 fila.
CREATE OR REPLACE FUNCTION claim_rumbo_bulk_item(
    p_run_id UUID,
    p_max_running INTEGER
)
RETURNS SETOF rumbo_bulk_items
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_running INTEGER;
    v_item_id UUID;
BEGIN
    -- Un solo reclamo a la vez por grupo.
    PERFORM 1 FROM rumbo_bulk_runs r WHERE r.id = p_run_id AND r.status = 'running' FOR UPDATE;
    IF NOT FOUND THEN
        RETURN;
    END IF;

    -- Una fila que lleva más de lo que puede vivir una corrida ya no corre.
    UPDATE rumbo_bulk_items i
       SET status = 'failed',
           error = COALESCE(i.error, 'Esta empresa dejó de dar noticias. Usa «Reintentar».'),
           finished_at = now()
     WHERE i.run_id = p_run_id
       AND i.status = 'running'
       AND i.started_at < now() - interval '8 minutes';

    SELECT count(*) INTO v_running
      FROM rumbo_bulk_items i
     WHERE i.run_id = p_run_id AND i.status = 'running';
    IF v_running >= GREATEST(p_max_running, 1) THEN
        RETURN;
    END IF;

    SELECT i.id INTO v_item_id
      FROM rumbo_bulk_items i
     WHERE i.run_id = p_run_id AND i.status = 'pending'
     ORDER BY i.position
     LIMIT 1
       FOR UPDATE SKIP LOCKED;
    IF v_item_id IS NULL THEN
        RETURN;
    END IF;

    RETURN QUERY
    UPDATE rumbo_bulk_items i
       SET status = 'running',
           attempts = i.attempts + 1,
           client_request_id = gen_random_uuid(),
           started_at = now(),
           finished_at = NULL,
           error = NULL
     WHERE i.id = v_item_id
    RETURNING i.*;
END;
$$;

REVOKE ALL ON FUNCTION claim_rumbo_bulk_item(UUID, INTEGER) FROM PUBLIC;
REVOKE ALL ON FUNCTION claim_rumbo_bulk_item(UUID, INTEGER) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION claim_rumbo_bulk_item(UUID, INTEGER) TO service_role;

-- Sección 8 — la empresa lee lo que se buscó de ella por estos datos.
CREATE INDEX IF NOT EXISTS idx_prospect_batches_reference_account
    ON prospect_batches ((metadata->'reference_company'->>'account_id'))
    WHERE metadata ? 'reference_company';

CREATE INDEX IF NOT EXISTS idx_prospect_batches_reference_hubspot
    ON prospect_batches ((metadata->'reference_company'->>'hubspot_company_id'))
    WHERE metadata ? 'reference_company';

CREATE INDEX IF NOT EXISTS idx_prospect_batches_bulk_parent
    ON prospect_batches ((metadata->>'bulk_parent_id'))
    WHERE metadata ? 'bulk_parent_id';

-- Sección 8 — añade claves de primer nivel a la metadata de un lote SIN reescribir el
-- resto (la corrida, la continuación de Apollo o el rescate pueden estar escribiendo
-- otras claves): `metadata || p_patch`, en una sola sentencia.
CREATE OR REPLACE FUNCTION merge_prospect_batch_metadata(
    p_batch_id UUID,
    p_patch JSONB
)
RETURNS VOID
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
    UPDATE prospect_batches
       SET metadata = COALESCE(metadata, '{}'::jsonb) || COALESCE(p_patch, '{}'::jsonb)
     WHERE id = p_batch_id
       AND jsonb_typeof(COALESCE(p_patch, '{}'::jsonb)) = 'object';
$$;

REVOKE ALL ON FUNCTION merge_prospect_batch_metadata(UUID, JSONB) FROM PUBLIC;
REVOKE ALL ON FUNCTION merge_prospect_batch_metadata(UUID, JSONB) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION merge_prospect_batch_metadata(UUID, JSONB) TO service_role;

COMMENT ON TABLE rumbo_bulk_runs IS
    'Rumbo «para empresas por lotes»: un grupo de hasta 20 empresas para Árbol, Competidores, Proveedores o Enriquecer. Sólo el service_role la toca.';
COMMENT ON TABLE rumbo_bulk_items IS
    'Cada empresa de un grupo de Rumbo por lotes: lo escrito, la empresa resuelta, sus lotes y su estado. Sólo el service_role la toca.';

COMMIT;
