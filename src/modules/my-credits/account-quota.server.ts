/**
 * Saldo de la CUENTA de Apollo y de Lusha para «Mis créditos» (sólo admins y
 * sólo en las fuentes donde la persona no tiene cupo propio).
 *
 * Lee los endpoints de saldo de cada proveedor, que no cobran créditos. Es
 * SÓLO lectura: no escribe `tool_catalog` ni ninguna tabla de presupuesto (eso
 * lo hace la sincronización de Integraciones, que no se toca aquí).
 *
 * Sólo se importa desde actions.ts ('use server'); no lleva `import 'server-only'`
 * porque las pruebas de la cabecera cargan esa cadena y el paquete no está instalado.
 *
 * Se guarda 10 minutos en memoria del servidor: abrir y cerrar el menú no
 * vuelve a preguntarle al proveedor.
 */

import { fetchApolloQuota } from '@/server/services/apollo-quota-sync';
import { fetchLushaQuota } from '@/server/services/lusha-quota-sync';
import { toAccount, type MyCreditsAccount } from './core';

export const ACCOUNT_QUOTA_CACHE_MS = 10 * 60 * 1000;

export type AccountQuotaProvider = 'apollo' | 'lusha';
export const ACCOUNT_QUOTA_PROVIDERS: readonly AccountQuotaProvider[] = ['apollo', 'lusha'];

const cache = new Map<AccountQuotaProvider, { at: number; value: MyCreditsAccount | null }>();

async function read(provider: AccountQuotaProvider): Promise<MyCreditsAccount | null> {
  if (provider === 'apollo') {
    const result = await fetchApolloQuota();
    if (!result.ok) return null;
    return toAccount(result.data.creditsUsed, result.data.planLimitCredits, result.data.creditsRemaining);
  }
  const result = await fetchLushaQuota();
  if (!result.ok) return null;
  return toAccount(result.data.creditsUsed, result.data.totalCredits, result.data.creditsRemaining);
}

/** Saldo de la cuenta del proveedor, o null si no se pudo leer. Nunca lanza. */
export async function getAccountQuota(provider: AccountQuotaProvider): Promise<MyCreditsAccount | null> {
  const hit = cache.get(provider);
  if (hit && Date.now() - hit.at < ACCOUNT_QUOTA_CACHE_MS) return hit.value;
  let value: MyCreditsAccount | null = null;
  try {
    value = await read(provider);
  } catch {
    value = null;
  }
  cache.set(provider, { at: Date.now(), value });
  return value;
}
