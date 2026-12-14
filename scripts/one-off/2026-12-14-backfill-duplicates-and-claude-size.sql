-- FEEDBACK 14-12 — corrección de lo YA guardado (PR #993). NO se corre sin la autorización
-- explícita de la dueña. Producción: proyecto lrdruowtadwbdulndlph.
-- Cada bloque: primero la VISTA PREVIA (sólo lectura), después el cambio en una transacción.

-- ─── 1. Duplicados exactos que quedaron en «Por revisar» ⇒ «Duplicado» (se ven en Descartadas) ───
-- Sólo los que el chequeo marcó «ya existe en HubSpot» y no vienen de la bolsa libre de HubSpot.
-- Vista previa (esperado 14-12: 60 filas):
select c.id, c.name, c.country_code, c.metadata->'duplicate_check'->>'summary' motivo
from prospect_candidates c
where c.status = 'needs_review'
  and c.duplicate_status = 'exact_duplicate'
  and c.metadata->'duplicate_check'->>'status' = 'existing_in_hubspot'
  and not (c.metadata ? 'hubspot_free_pool')
order by c.country_code, c.name;

begin;
update prospect_candidates c
set status = 'duplicate',
    metadata = c.metadata || jsonb_build_object('duplicate_backfill_2026_12_14', jsonb_build_object('from_status', 'needs_review', 'at', now()))
where c.status = 'needs_review'
  and c.duplicate_status = 'exact_duplicate'
  and c.metadata->'duplicate_check'->>'status' = 'existing_in_hubspot'
  and not (c.metadata ? 'hubspot_free_pool');
commit;

-- ─── 2. Tamaño que Claude vio con cita y no se mostró ⇒ texto en «Tamaño» ───
-- Sólo filas SIN ningún tamaño (ni número ni texto). No toca número, estado ni filtros.
-- Vista previa:
select c.id, c.name, c.status,
       (c.metadata->'claude_classification'->'employee_range'->>'min')::int as min,
       (c.metadata->'claude_classification'->'employee_range'->>'max')::int as max
from prospect_candidates c
where c.employee_count is null
  and coalesce(trim(c.company_size), '') = ''
  and jsonb_typeof(c.metadata->'claude_classification'->'employee_range') = 'object'
  and (c.metadata->'claude_classification'->'employee_range'->>'min')::int > 0
  and c.status in ('needs_review', 'duplicate');

begin;
update prospect_candidates c
set company_size =
      case
        when (c.metadata->'claude_classification'->'employee_range'->>'max') is not null
         and (c.metadata->'claude_classification'->'employee_range'->>'max')::int > (c.metadata->'claude_classification'->'employee_range'->>'min')::int
          then (c.metadata->'claude_classification'->'employee_range'->>'min') || '-' || (c.metadata->'claude_classification'->'employee_range'->>'max')
        else (c.metadata->'claude_classification'->'employee_range'->>'min') || '+'
      end || ' empleados (según la web, Claude)'
where c.employee_count is null
  and coalesce(trim(c.company_size), '') = ''
  and jsonb_typeof(c.metadata->'claude_classification'->'employee_range') = 'object'
  and (c.metadata->'claude_classification'->'employee_range'->>'min')::int > 0
  and c.status in ('needs_review', 'duplicate');
commit;
