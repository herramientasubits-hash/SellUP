-- ============================================================
-- 176 — El jefe directo ve su estructura en cascada (ajuste 07-12 a la 166)
-- ============================================================
-- La 166 (RLS por alcance comercial) se aplicó en Producción el 13-11 y NO se
-- edita: este ajuste va aparte para que el repositorio diga lo mismo que la base.
--
-- Qué cambia:
--   1. `commercial_scope_user_ids()`: vendedor / Growth / cualquier otro rol que
--      tenga gente a cargo por `manager_id` ve lo suyo + toda su línea de reporte
--      en cascada (todos los niveles, también reportes inactivos para no cortar la
--      cadena). Sin gente a cargo, sólo lo suyo, como antes. NO hereda su grupo:
--      el eje de grupo sigue siendo sólo de líder / manager. Admin y líder /
--      manager quedan igual que en la 166.
--   2. `get_subordinate_ids(uuid)` (de la 033): UNION en vez de UNION ALL, para
--      que un ciclo de jefes (A→B→A; sólo A→A está prohibido) no deje la consulta
--      corriendo para siempre, y nunca se devuelve a sí mismo. Misma firma.
--   3. `get_subordinate_ids` deja de poder ejecutarla `anon` (hasta hoy podía: con
--      un id de jefe devolvía los ids de su equipo). La app la llama con el
--      cliente de servicio; `authenticated` la conserva.
--
-- Políticas: no se tocan (las de la 166 llaman a `commercial_scope_user_ids()`).
-- Reaplicable: todo es CREATE OR REPLACE / REVOKE / GRANT.
--
-- ⚠️ Se aplica después del merge y del deploy, sólo con autorización de la dueña.
-- Hasta entonces la app ya amplía el alcance del jefe directo en lo que lee con
-- el cliente de servicio, pero la RLS (lo que lee con la sesión) sigue en «sólo
-- lo suyo»: nadie ve de más, a lo sumo de menos. En Prod (08-12) ninguna persona
-- activa sin rol de líder / manager tiene gente a cargo.
-- ============================================================

BEGIN;

CREATE OR REPLACE FUNCTION public.commercial_scope_user_ids()
RETURNS uuid[]
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_id       uuid;
  v_role     text;
  v_group_id uuid;
  v_ids      uuid[];
BEGIN
  SELECT iu.id, lower(r.key), iu.group_id
    INTO v_id, v_role, v_group_id
    FROM public.internal_users iu
    LEFT JOIN public.roles r ON r.id = iu.role_id
   WHERE iu.auth_user_id = auth.uid()
     AND iu.access_status = 'active'
   LIMIT 1;

  IF v_id IS NULL THEN
    RETURN ARRAY[]::uuid[];
  END IF;

  -- Vendedor, Growth y cualquier rol desconocido: lo suyo + su línea de reporte
  -- en cascada (jefe directo, 07-12). Sin reportes → sólo lo suyo. Sin eje de
  -- grupo: eso sigue siendo sólo de líder / manager.
  IF v_role IS NULL OR v_role NOT IN ('commercial_manager', 'commercial_lead') THEN
    WITH RECURSIVE reports AS (
      SELECT iu.id
        FROM public.internal_users iu
       WHERE iu.manager_id = v_id
      UNION
      SELECT iu.id
        FROM public.internal_users iu
        JOIN reports rp ON iu.manager_id = rp.id
    )
    SELECT array_agg(DISTINCT x.id)
      INTO v_ids
      FROM (
        SELECT v_id AS id
        UNION ALL
        SELECT id FROM reports
      ) x;
    RETURN COALESCE(v_ids, ARRAY[v_id]);
  END IF;

  -- Líder / manager: él + personas activas del subárbol de su grupo + reportes
  -- (los reportes sin filtrar por estado, igual que `get_subordinate_ids`).
  WITH RECURSIVE subtree AS (
    SELECT g.id FROM public.organization_groups g WHERE g.id = v_group_id
    UNION
    SELECT child.id
      FROM public.organization_groups child
      JOIN subtree s ON child.parent_group_id = s.id
  ),
  reports AS (
    SELECT iu.id
      FROM public.internal_users iu
     WHERE iu.manager_id = v_id
    UNION
    SELECT iu.id
      FROM public.internal_users iu
      JOIN reports rp ON iu.manager_id = rp.id
  )
  SELECT array_agg(DISTINCT x.id)
    INTO v_ids
    FROM (
      SELECT v_id AS id
      UNION ALL
      SELECT iu.id
        FROM public.internal_users iu
       WHERE iu.group_id IN (SELECT id FROM subtree)
         AND iu.access_status = 'active'
      UNION ALL
      SELECT id FROM reports
    ) x;

  RETURN COALESCE(v_ids, ARRAY[v_id]);
END;
$$;

COMMENT ON FUNCTION public.commercial_scope_user_ids() IS
  '166 + 176: personas cuyo trabajo ve quien llama (él; líder/manager: + grupo en cascada + reportes; otro rol con gente a cargo: + reportes en cascada). Misma regla que resolveCommercialScope.';

-- Reportes en cascada por manager_id (lo usa la app con el cliente de servicio).
-- Misma firma y salida que la 033; UNION para que un ciclo de jefes termine.
CREATE OR REPLACE FUNCTION public.get_subordinate_ids(p_manager_id uuid)
RETURNS TABLE(user_id uuid)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  WITH RECURSIVE subordinates AS (
    SELECT iu.id AS user_id
      FROM public.internal_users iu
     WHERE iu.manager_id = p_manager_id
    UNION
    SELECT iu.id
      FROM public.internal_users iu
      JOIN subordinates s ON iu.manager_id = s.user_id
  )
  SELECT user_id FROM subordinates WHERE user_id <> p_manager_id;
$$;

REVOKE ALL ON FUNCTION public.commercial_scope_user_ids() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.commercial_scope_user_ids() TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.get_subordinate_ids(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_subordinate_ids(uuid) TO authenticated, service_role;

COMMIT;
