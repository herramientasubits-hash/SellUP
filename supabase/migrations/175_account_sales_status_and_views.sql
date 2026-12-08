-- ============================================================
-- 175 — Estados comerciales de la empresa + «Tus vistas» (Lista de empresas)
-- ============================================================
-- Propuesta 03-12 (`claude/propuesta-tus-vistas-lista-de-empresas.md`, v2):
--
--   1. Vistas de ESTADO (predeterminadas, iguales para todos): el estado
--      comercial de la empresa — En conversación, Reunión agendada, No es buen
--      momento, No contesta, No le interesa — más Negocio abierto y Cliente, que
--      sólo pone la sincronización con HubSpot (fase 3, todavía no escrita).
--      Una empresa tiene UN solo estado. Vive en `accounts.sales_status*` y lo
--      ve todo el equipo.
--   2. TUS VISTAS (personales): carpetas que crea cada persona («Prioridad
--      diciembre», «Eventos»…). Privadas: no cambian el estado, no viajan a
--      HubSpot ni cuentan en tableros. Decisión V-3: una empresa está en UNA sola
--      vista de cada persona (UNIQUE (owner_id, account_id)).
--
-- Qué NO hace:
--   · No toca `pipeline_status` (lo usan el Agente 2, «siguiente paso» y el
--     Pipeline) ni archiva nada: sacar una empresa de la lista NO la archiva.
--   · No escribe en HubSpot (fase 3).
--   · No toca filas existentes: todas las columnas nuevas nacen en NULL.
--
-- Acceso:
--   · `accounts.sales_status*`: con la RLS de siempre de `accounts` (166): la
--     cambia quien puede editar la empresa (su alcance comercial).
--   · `account_views` / `account_view_items`: como 168, sólo el servidor con la
--     llave de servicio. La app pone el dueño desde la sesión y sólo deja leer y
--     escribir las vistas propias. Ni `anon` ni `authenticated` las tocan directo.
--
-- ⚠️ Se aplica después del merge y con autorización. Mientras no esté aplicada,
-- la app esconde los grupos «Estados» y «Tus vistas» (columna o tabla ausente ⇒
-- «no disponible»), no falla.
-- ============================================================

BEGIN;

-- ── 1. Estado comercial (compartido) ──────────────────────────────────────

ALTER TABLE public.accounts
  ADD COLUMN IF NOT EXISTS sales_status          text        NULL,
  ADD COLUMN IF NOT EXISTS sales_status_source   text        NULL,
  ADD COLUMN IF NOT EXISTS sales_status_at       timestamptz NULL,
  ADD COLUMN IF NOT EXISTS sales_status_by       uuid        NULL REFERENCES public.internal_users(id),
  ADD COLUMN IF NOT EXISTS sales_status_reason   text        NULL,
  ADD COLUMN IF NOT EXISTS sales_status_retry_at date        NULL;

ALTER TABLE public.accounts DROP CONSTRAINT IF EXISTS accounts_sales_status_check;
ALTER TABLE public.accounts ADD CONSTRAINT accounts_sales_status_check
  CHECK (sales_status IS NULL OR sales_status IN (
    'in_conversation', 'meeting_scheduled', 'bad_timing',
    'no_answer', 'not_interested', 'open_deal', 'customer'
  ));

ALTER TABLE public.accounts DROP CONSTRAINT IF EXISTS accounts_sales_status_source_check;
ALTER TABLE public.accounts ADD CONSTRAINT accounts_sales_status_source_check
  CHECK (sales_status_source IS NULL OR sales_status_source IN ('manual', 'hubspot'));

-- Negocio abierto y Cliente sólo los pone HubSpot; los demás, una persona.
-- Sin estado, todo lo demás va vacío. Con estado, el origen es OBLIGATORIO:
-- `IS NOT DISTINCT FROM` (no `=`) porque con un origen NULL la comparación
-- daría NULL y un CHECK que da NULL deja pasar la fila.
ALTER TABLE public.accounts DROP CONSTRAINT IF EXISTS accounts_sales_status_shape_check;
ALTER TABLE public.accounts ADD CONSTRAINT accounts_sales_status_shape_check
  CHECK (
    (sales_status IS NULL
      AND sales_status_source IS NULL
      AND sales_status_reason IS NULL
      AND sales_status_retry_at IS NULL)
    OR (sales_status IN ('open_deal', 'customer') AND sales_status_source IS NOT DISTINCT FROM 'hubspot')
    OR (sales_status NOT IN ('open_deal', 'customer') AND sales_status_source IS NOT DISTINCT FROM 'manual')
  );

ALTER TABLE public.accounts DROP CONSTRAINT IF EXISTS accounts_sales_status_reason_len;
ALTER TABLE public.accounts ADD CONSTRAINT accounts_sales_status_reason_len
  CHECK (sales_status_reason IS NULL OR char_length(sales_status_reason) <= 500);

COMMENT ON COLUMN public.accounts.sales_status IS
  '175: estado comercial (vistas de estado de «Empresas»). NULL = en gestión, en la Lista de empresas.';
COMMENT ON COLUMN public.accounts.sales_status_source IS
  '175: quién puso el estado: manual (una persona) o hubspot (sync de Negocio abierto / Cliente).';
COMMENT ON COLUMN public.accounts.sales_status_retry_at IS
  '175: «No es buen momento» — desde esta fecha la empresa vuelve sola a la Lista de empresas.';

CREATE INDEX IF NOT EXISTS idx_accounts_sales_status
  ON public.accounts (sales_status)
  WHERE sales_status IS NOT NULL AND archived_at IS NULL;

-- Historial: acción nueva en `account_audit` (de → a, motivo, quién, origen).
ALTER TABLE public.account_audit DROP CONSTRAINT IF EXISTS account_audit_action_type_check;
ALTER TABLE public.account_audit ADD CONSTRAINT account_audit_action_type_check
  CHECK (action_type IN (
    'account_created', 'account_updated', 'account_status_changed',
    'account_archived', 'account_owner_changed', 'account_sales_status_changed'
  ));

-- ── 2. Tus vistas (personales) ────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS public.account_views (
  id                  uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id            uuid        NOT NULL REFERENCES public.internal_users(id) ON DELETE CASCADE,
  name                text        NOT NULL
    CONSTRAINT account_views_name_len CHECK (char_length(btrim(name)) BETWEEN 1 AND 60),
  hide_from_main_list boolean     NOT NULL DEFAULT false,
  position            integer     NOT NULL DEFAULT 0,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.account_views IS
  '175: «Tus vistas» — carpetas personales de empresas. Sólo las ve su dueño; no cambian el estado de la empresa. Sólo servidor.';

-- Nombre único por persona (sin distinguir mayúsculas ni espacios de los lados).
CREATE UNIQUE INDEX IF NOT EXISTS account_views_owner_name_unique
  ON public.account_views (owner_id, lower(btrim(name)));
CREATE INDEX IF NOT EXISTS idx_account_views_owner_position
  ON public.account_views (owner_id, position, created_at);

DROP TRIGGER IF EXISTS account_views_set_updated_at ON public.account_views;
CREATE TRIGGER account_views_set_updated_at
  BEFORE UPDATE ON public.account_views
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE IF NOT EXISTS public.account_view_items (
  view_id    uuid        NOT NULL REFERENCES public.account_views(id) ON DELETE CASCADE,
  account_id uuid        NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  -- Copia del dueño de la vista: fija «una empresa, una vista por persona» (V-3).
  owner_id   uuid        NOT NULL REFERENCES public.internal_users(id) ON DELETE CASCADE,
  added_by   uuid        NULL REFERENCES public.internal_users(id),
  added_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (view_id, account_id),
  CONSTRAINT account_view_items_one_view_per_owner UNIQUE (owner_id, account_id)
);

COMMENT ON TABLE public.account_view_items IS
  '175: empresas en cada vista personal. Una empresa está en una sola vista de cada persona. Eliminar la vista no toca la empresa.';

CREATE INDEX IF NOT EXISTS idx_account_view_items_account
  ON public.account_view_items (account_id);

-- El dueño de la fila es SIEMPRE el de la vista: se fija aquí, no se confía en quien llama.
CREATE OR REPLACE FUNCTION public.account_view_items_before_write()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_owner uuid;
BEGIN
  SELECT v.owner_id INTO v_owner FROM public.account_views v WHERE v.id = NEW.view_id;
  IF v_owner IS NULL THEN
    RAISE EXCEPTION 'account_view_items: la vista % no existe', NEW.view_id;
  END IF;
  NEW.owner_id := v_owner;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS account_view_items_before_write ON public.account_view_items;
CREATE TRIGGER account_view_items_before_write
  BEFORE INSERT OR UPDATE ON public.account_view_items
  FOR EACH ROW EXECUTE FUNCTION public.account_view_items_before_write();

ALTER TABLE public.account_views      ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.account_view_items ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.account_views      FROM anon, authenticated;
REVOKE ALL ON public.account_view_items FROM anon, authenticated;
REVOKE ALL ON FUNCTION public.account_view_items_before_write() FROM PUBLIC, anon, authenticated;

DROP POLICY IF EXISTS "service_role full access" ON public.account_views;
CREATE POLICY "service_role full access"
  ON public.account_views FOR ALL TO service_role USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "service_role full access" ON public.account_view_items;
CREATE POLICY "service_role full access"
  ON public.account_view_items FOR ALL TO service_role USING (true) WITH CHECK (true);

COMMIT;
