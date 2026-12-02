-- 173 — Dólares del teléfono revelado en el candidato (`phone_reveal_cost_usd`).
--
-- Prueba en Prod del 02-12-2026 (tras el PR #946): un teléfono de Apollo quedó con
-- `phone_reveal_cost_credits = 8` en el candidato y con 8 créditos + US$0,069 en
-- `provider_usage_logs`, pero `contact_enrichment_candidates.phone_reveal_cost_usd`
-- siguió en NULL. Ningún camino la calcula: los reveals la escriben con las RPC 111 / 120
-- (Apollo y Lusha), la caché, el webhook, el recovery y la supresión, y sólo dejan créditos.
--
-- Arreglo, igual que la 164: en vez de reescribir las RPC y cada camino en TypeScript,
-- UNA regla en el único punto por donde pasan todos — un trigger BEFORE INSERT/UPDATE que
-- deriva los dólares de los créditos con la tarifa activa por crédito del proveedor
-- (`provider_pricing_config`, operation_key = 'credit', unit = 'per_credit'), la MISMA que
-- usa `estimateProviderCreditCostUsd` para `provider_usage_logs`.
--
-- Regla:
--   · créditos NULL   ⇒ no toca la columna (lo que escriba el camino, normalmente NULL);
--   · créditos 0      ⇒ US$0 (no se cobró);
--   · créditos > 0    ⇒ créditos × tarifa activa del proveedor del reveal;
--   · sin tarifa o sin proveedor ⇒ NULL («costo desconocido», nunca un 0 inventado).
--
-- Sin backfill: las filas existentes no cambian hasta su próxima escritura de créditos.
-- Sin cambios de esquema. Reversible con
--   DROP TRIGGER derive_candidate_phone_reveal_cost_usd ON public.contact_enrichment_candidates;
--   DROP FUNCTION public.derive_candidate_phone_reveal_cost_usd();

CREATE OR REPLACE FUNCTION public.derive_candidate_phone_reveal_cost_usd()
RETURNS trigger
LANGUAGE plpgsql
-- DEFINER: la tarifa vive en una tabla con RLS de admins; el reveal la necesita aunque
-- lo escriba un rol sin acceso a ella. Sólo lee una cifra pública de precio.
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  unit_cost numeric;
BEGIN
  IF NEW.phone_reveal_cost_credits IS NULL THEN
    RETURN NEW;
  END IF;

  IF NEW.phone_reveal_cost_credits = 0 THEN
    NEW.phone_reveal_cost_usd := 0;
    RETURN NEW;
  END IF;

  SELECT p.unit_cost_usd
    INTO unit_cost
    FROM public.provider_pricing_config p
   WHERE p.provider_key = lower(btrim(COALESCE(NEW.phone_reveal_provider, '')))
     AND p.operation_key = 'credit'
     AND p.unit = 'per_credit'
     AND p.is_active
   ORDER BY p.effective_from DESC
   LIMIT 1;

  NEW.phone_reveal_cost_usd := CASE
    WHEN unit_cost IS NULL OR unit_cost < 0 THEN NULL
    ELSE round(NEW.phone_reveal_cost_credits * unit_cost, 6)
  END;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.derive_candidate_phone_reveal_cost_usd() FROM PUBLIC;

DROP TRIGGER IF EXISTS derive_candidate_phone_reveal_cost_usd
  ON public.contact_enrichment_candidates;

CREATE TRIGGER derive_candidate_phone_reveal_cost_usd
  BEFORE INSERT OR UPDATE OF phone_reveal_cost_credits, phone_reveal_provider, phone_reveal_cost_usd
  ON public.contact_enrichment_candidates
  FOR EACH ROW
  EXECUTE FUNCTION public.derive_candidate_phone_reveal_cost_usd();
