# SellUp — Migraciones del PR «Empresas: estados, Tus vistas y jefe directo en cascada»

**Reemplaza** a la guía del 07-12 («Cambios en Supabase para ejecutar», secciones 1A / 1B / 2).
**Revisión:** 08-12-2026.

## Qué cambió respecto a la guía del 07-12

| Antes (07-12) | Ahora | Por qué |
|---|---|---|
| El ajuste del jefe directo editaba la `166` (secciones 1A / 1B) | La `166` **no se toca**. El ajuste es la migración nueva **`176_commercial_scope_reports_cascade.sql`** | La 166 está **aplicada en Producción desde el 13-11**. Si se edita un archivo ya aplicado, el repositorio deja de reflejar la base, y la 1B se habría corrido a mano sin dejar registro |
| `get_subordinate_ids` quedaba ejecutable por `anon` | La 176 le quita el permiso a `anon` (`authenticated` y `service_role` lo conservan) | Hoy en Prod `anon` puede ejecutarla: con un id de jefe obtiene los ids de su equipo |
| En la 175, un estado con origen `NULL` pasaba el CHECK | La 175 usa `IS NOT DISTINCT FROM` | `source = 'manual'` con `NULL` da `NULL`, y un CHECK que da `NULL` deja pasar la fila |

**La sección 1A ya no aplica**: la 166 está en Prod (8 políticas `scoped_users_can_*` y las funciones `commercial_scope_*`, comprobado el 08-12).

## Orden

1. Merge del PR, sólo con «MERGE APROBADO».
2. **Deploy a Producción** y confirmar que quedó en línea. La app esconde «Estados» y «Tus vistas» hasta que exista la 175, así que no falla sin ella.
3. Con autorización explícita de la dueña: **176** y después **175**. Son independientes; este orden sólo facilita revertir.

## 0. Antes de empezar

1. Backup, o confirmar que el PITR está activo.
2. Requisitos (deben salir 6 filas en `true`):

```sql
SELECT 'commercial_scope_user_ids (166)' AS objeto, to_regprocedure('public.commercial_scope_user_ids()') IS NOT NULL AS ok
UNION ALL SELECT 'has_active_access',   to_regprocedure('public.has_active_access(uuid)') IS NOT NULL
UNION ALL SELECT 'set_updated_at',      to_regprocedure('public.set_updated_at()') IS NOT NULL
UNION ALL SELECT 'get_subordinate_ids', to_regprocedure('public.get_subordinate_ids(uuid)') IS NOT NULL
UNION ALL SELECT 'account_audit',       to_regclass('public.account_audit') IS NOT NULL
UNION ALL SELECT 'organization_groups', to_regclass('public.organization_groups') IS NOT NULL;
```

3. Que no haya ciclos de jefes de dos personas (debe dar `0`; con la 176 tampoco colgarían, pero conviene saberlo):

```sql
SELECT count(*) FROM public.internal_users a
  JOIN public.internal_users b ON a.manager_id = b.id AND b.manager_id = a.id;
```

## 1. Migración 176 — jefe directo en cascada

Ejecutar **tal cual** el archivo `supabase/migrations/176_commercial_scope_reports_cascade.sql` del repo (va entre `BEGIN … COMMIT`). Reemplaza dos funciones y ajusta sus permisos; no toca políticas ni datos.

### Verificar la 176

```sql
-- Debe dar: false, true, true
SELECT has_function_privilege('anon',          'public.get_subordinate_ids(uuid)', 'EXECUTE') AS anon_exec,
       has_function_privilege('authenticated', 'public.get_subordinate_ids(uuid)', 'EXECUTE') AS auth_exec,
       has_function_privilege('service_role',  'public.get_subordinate_ids(uuid)', 'EXECUTE') AS svc_exec;

-- UNION (no UNION ALL) y la rama nueva del jefe directo
SELECT pg_get_functiondef('public.get_subordinate_ids(uuid)'::regprocedure) !~ 'UNION ALL' AS sin_union_all,
       pg_get_functiondef('public.commercial_scope_user_ids()'::regprocedure) ~ 'jefe directo' AS tiene_cascada;

-- Responde al instante
SELECT count(*) FROM public.get_subordinate_ids((SELECT id FROM public.internal_users LIMIT 1));
```

**Prueba funcional:** al 08-12 ninguna persona activa sin rol de líder o manager tiene gente a cargo, así que hoy nadie ve nada distinto. Cuando alguien quede como jefe directo en Usuarios, debe ver lo suyo y lo de toda su línea, y nada de su grupo.

### Revertir la 176

Vuelve a la versión de la 166 para el vendedor («sólo lo suyo»). `get_subordinate_ids` puede quedarse como está: devuelve lo mismo y no cuelga con ciclos.

```sql
-- Copia literal de la función de la 166 (supabase/migrations/166_commercial_scope_rls.sql).
BEGIN;
CREATE OR REPLACE FUNCTION public.commercial_scope_user_ids()
RETURNS uuid[]
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $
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

  -- Vendedor, Growth y cualquier rol desconocido: sólo lo suyo (el más estrecho).
  IF v_role IS NULL OR v_role NOT IN ('commercial_manager', 'commercial_lead') THEN
    RETURN ARRAY[v_id];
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
$;

REVOKE ALL ON FUNCTION public.commercial_scope_user_ids() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.commercial_scope_user_ids() TO authenticated, service_role;
COMMIT;
```

## 2. Migración 175 — estados de empresa y «Tus vistas»

Ejecutar **tal cual** `supabase/migrations/175_account_sales_status_and_views.sql`. Agrega columnas a `accounts` (todas en `NULL`), dos tablas nuevas vacías y una acción nueva en el historial. No cambia datos existentes.

Probada en PostgreSQL el 08-12:
- Se puede correr dos veces sin error.
- Rechaza «Cliente» puesto a mano, un estado sin origen y un nombre de vista repetido.
- Una empresa queda en una sola vista por persona.
- El trigger corrige un dueño falso.
- `authenticated` no puede leer las tablas.
- Al borrar una vista se borran sus filas, pero no las empresas.

### Verificar la 175

```sql
-- 6 columnas nuevas
SELECT column_name, data_type FROM information_schema.columns
 WHERE table_schema = 'public' AND table_name = 'accounts' AND column_name LIKE 'sales_status%'
 ORDER BY column_name;

-- 2 tablas con RLS activo
SELECT tablename, rowsecurity FROM pg_tables
 WHERE schemaname = 'public' AND tablename IN ('account_views', 'account_view_items');

-- Nadie con sesión las lee directo (false, false)
SELECT has_table_privilege('authenticated', 'public.account_views', 'SELECT')      AS views_select,
       has_table_privilege('authenticated', 'public.account_view_items', 'SELECT') AS items_select;

-- El CHECK exige origen (debe mencionar IS NOT DISTINCT FROM)
SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conname = 'accounts_sales_status_shape_check';

-- El historial acepta la acción nueva
SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conname = 'account_audit_action_type_check';
```

### Revertir la 175

⚠️ Borra los estados, las vistas que la gente haya creado y su historial (`account_sales_status_changed`).

```sql
BEGIN;
DROP TABLE IF EXISTS public.account_view_items;
DROP TABLE IF EXISTS public.account_views;
DROP FUNCTION IF EXISTS public.account_view_items_before_write();
DROP INDEX IF EXISTS public.idx_accounts_sales_status;
ALTER TABLE public.accounts
  DROP CONSTRAINT IF EXISTS accounts_sales_status_check,
  DROP CONSTRAINT IF EXISTS accounts_sales_status_source_check,
  DROP CONSTRAINT IF EXISTS accounts_sales_status_shape_check,
  DROP CONSTRAINT IF EXISTS accounts_sales_status_reason_len,
  DROP COLUMN IF EXISTS sales_status_retry_at,
  DROP COLUMN IF EXISTS sales_status_reason,
  DROP COLUMN IF EXISTS sales_status_by,
  DROP COLUMN IF EXISTS sales_status_at,
  DROP COLUMN IF EXISTS sales_status_source,
  DROP COLUMN IF EXISTS sales_status;
DELETE FROM public.account_audit WHERE action_type = 'account_sales_status_changed';
ALTER TABLE public.account_audit DROP CONSTRAINT IF EXISTS account_audit_action_type_check;
ALTER TABLE public.account_audit ADD CONSTRAINT account_audit_action_type_check
  CHECK (action_type IN ('account_created', 'account_updated', 'account_status_changed',
                         'account_archived', 'account_owner_changed'));
COMMIT;
```

## 3. Avisar cuando esté listo

Responder con la hora de aplicación de cada migración y el resultado de las consultas de verificación.
