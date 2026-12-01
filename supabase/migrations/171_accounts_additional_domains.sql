-- 171 — Dominios secundarios de la empresa (propuesta 25-11 de dominios de HubSpot, fase 2).
--
-- HubSpot guarda los dominios de una ficha fusionada en `hs_additional_domains` (KEKO Latam:
-- `kekoapp.co` + `kekoar.com;kekomx.com`). La fase 1 ya los busca en HubSpot; esta columna
-- los guarda también en la empresa de SellUp, para que una empresa que SellUp ya tiene se
-- reconozca cuando vuelve a llegar por otro de sus dominios ANTES de pasar por HubSpot.
--
-- La llena la sincronización de perfil de HubSpot (lectura de la ficha): es copia de lo que
-- dice HubSpot, en minúsculas y sin `www`, sin el dominio principal de la empresa.
-- Las búsquedas internas por dominio (idempotencia de aprobación, resolución de empresa del
-- Agente 2A, presencia en SellUp, árbol corporativo) miran `domain` O esta columna.
--
-- Sólo agrega una columna con valor por defecto y su índice: no toca filas existentes,
-- ni RLS, ni presupuesto, ni contactos, ni teléfonos, ni HubSpot.

ALTER TABLE public.accounts
  ADD COLUMN IF NOT EXISTS additional_domains TEXT[] NOT NULL DEFAULT '{}'::text[];

COMMENT ON COLUMN public.accounts.additional_domains IS
  'Dominios secundarios de la empresa (copia de hs_additional_domains de HubSpot; minúsculas, sin www, sin el dominio principal).';

CREATE INDEX IF NOT EXISTS accounts_additional_domains_gin
  ON public.accounts USING GIN (additional_domains);
