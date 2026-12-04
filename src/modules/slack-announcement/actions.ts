'use server';

// ============================================================
// Anuncio por Slack — acciones de servidor (sólo administradores).
// SellUp (el bot) publica en un canal y le escribe a cada usuario activo.
// Cada envío queda en `integration_audit` (event_type `test_message_sent`,
// el de mensajería de Slack que ya permite la CHECK; metadata.kind =
// 'slack_announcement'): con eso el mismo anuncio no llega dos veces.
// ============================================================

import { createSupabaseAdminClient } from '@/lib/supabase/admin';
import { getCurrentActiveUser, isCurrentUserAdmin } from '@/modules/access/actions';
import { postSlackMessage, sendSlackDirectMessageByEmail } from '@/server/services/slack-connection';
import {
  ANNOUNCEMENT_BATCH_SIZE,
  announcementKey,
  isValidChannelId,
  personalize,
  validateAnnouncementText,
  type AnnouncementDeliveryStatus,
  type AnnouncementTextError,
} from './announcement-core';

const AUDIT_EVENT = 'test_message_sent';
const AUDIT_KIND = 'slack_announcement';

export interface AnnouncementRecipient {
  id: string;
  name: string;
}

export interface AnnouncementDelivery extends AnnouncementRecipient {
  status: AnnouncementDeliveryStatus;
}

type Fail = { ok: false; error: string };

const TEXT_ERROR: Record<AnnouncementTextError, string> = {
  empty: 'Escribe el texto del anuncio.',
  too_long: 'El texto es demasiado largo para Slack.',
};

async function requireAdmin(): Promise<{ ok: true; actorId: string } | Fail> {
  const me = await getCurrentActiveUser();
  if (!me) return { ok: false, error: 'Usuario no encontrado o inactivo.' };
  if (!(await isCurrentUserAdmin())) return { ok: false, error: 'Sólo un administrador puede enviar anuncios.' };
  return { ok: true, actorId: me.id };
}

function textError(text: string): string | null {
  const error = validateAnnouncementText(text);
  return error ? TEXT_ERROR[error] : null;
}

type AuditTarget = { target: 'dm'; recipient_user_id: string } | { target: 'channel'; channel_id: string };

async function alreadyDelivered(key: string, target: AuditTarget): Promise<boolean> {
  const admin = createSupabaseAdminClient();
  const match: Record<string, string> = { kind: AUDIT_KIND, announcement_key: key, ...target };
  const { count } = await admin
    .from('integration_audit')
    .select('id', { count: 'exact', head: true })
    .eq('integration_key', 'slack')
    .eq('event_type', AUDIT_EVENT)
    .contains('metadata', match);
  return (count ?? 0) > 0;
}

async function recordDelivery(actorId: string, key: string, target: AuditTarget): Promise<void> {
  const admin = createSupabaseAdminClient();
  const { error } = await admin.from('integration_audit').insert({
    integration_key: 'slack',
    event_type: AUDIT_EVENT,
    actor_user_id: actorId,
    metadata: { kind: AUDIT_KIND, announcement_key: key, ...target },
  });
  if (error) console.error('[slack-announcement] audit insert', error.message);
}

/** Usuarios activos con correo: a quienes les llega el anuncio personal. */
export async function getAnnouncementAudienceAction(): Promise<
  { ok: true; recipients: AnnouncementRecipient[] } | Fail
> {
  const auth = await requireAdmin();
  if (!auth.ok) return auth;
  const admin = createSupabaseAdminClient();
  const { data, error } = await admin
    .from('internal_users')
    .select('id, full_name, email')
    .eq('access_status', 'active')
    .not('email', 'is', null)
    .order('full_name', { ascending: true })
    .limit(2000);
  if (error) return { ok: false, error: 'No se pudo leer la lista de usuarios.' };
  const rows = (data ?? []) as { id: string; full_name: string | null; email: string | null }[];
  return {
    ok: true,
    recipients: rows.map((row) => ({ id: row.id, name: row.full_name?.trim() || row.email || 'Sin nombre' })),
  };
}

/** Prueba: los dos textos le llegan sólo a quien la pide, por mensaje directo. No queda registrada. */
export async function sendAnnouncementPreviewAction(input: {
  channelText: string;
  personalText: string;
}): Promise<{ ok: true } | Fail> {
  const auth = await requireAdmin();
  if (!auth.ok) return auth;
  const invalid = textError(input.channelText) ?? textError(input.personalText);
  if (invalid) return { ok: false, error: invalid };

  const me = await getCurrentActiveUser();
  if (!me?.email) return { ok: false, error: 'Tu usuario no tiene correo.' };

  const channelOutcome = await sendSlackDirectMessageByEmail(me.email, {
    text: `*Prueba · así se verá en el canal:*\n\n${input.channelText.trim()}`,
  });
  if (channelOutcome !== 'sent') return { ok: false, error: outcomeError(channelOutcome) };
  const personalOutcome = await sendSlackDirectMessageByEmail(me.email, {
    text: personalize(input.personalText.trim(), me.full_name),
  });
  if (personalOutcome !== 'sent') return { ok: false, error: outcomeError(personalOutcome) };
  return { ok: true };
}

function outcomeError(outcome: 'not_in_slack' | 'slack_not_connected' | 'failed'): string {
  if (outcome === 'not_in_slack') return 'Tu correo no está en el Slack de la empresa.';
  if (outcome === 'slack_not_connected') return 'Slack no está conectado.';
  return 'Slack no aceptó el mensaje. Inténtalo de nuevo.';
}

/** Publica el anuncio en el canal (una sola vez por texto). */
export async function sendAnnouncementToChannelAction(input: {
  channelId: string;
  text: string;
}): Promise<{ ok: true; status: 'sent' | 'already_sent' } | Fail> {
  const auth = await requireAdmin();
  if (!auth.ok) return auth;
  const invalid = textError(input.text);
  if (invalid) return { ok: false, error: invalid };
  const channelId = input.channelId.trim();
  if (!isValidChannelId(channelId)) return { ok: false, error: 'El identificador del canal no es válido.' };

  const key = announcementKey(input.text);
  const target: AuditTarget = { target: 'channel', channel_id: channelId };
  if (await alreadyDelivered(key, target)) return { ok: true, status: 'already_sent' };

  const posted = await postSlackMessage({ channel: channelId, text: input.text.trim() });
  if (!posted) {
    return {
      ok: false,
      error: 'Slack no publicó en el canal. Revisa que SellUp esté invitado (escribe /invite @SellUp en el canal).',
    };
  }
  await recordDelivery(auth.actorId, key, target);
  return { ok: true, status: 'sent' };
}

/**
 * Manda el texto personal a un lote de personas (máx. ANNOUNCEMENT_BATCH_SIZE).
 * Sólo a usuarios activos; a quien ya le llegó este mismo texto no se le repite.
 */
export async function sendAnnouncementBatchAction(input: {
  personalText: string;
  recipientIds: string[];
}): Promise<{ ok: true; deliveries: AnnouncementDelivery[] } | Fail> {
  const auth = await requireAdmin();
  if (!auth.ok) return auth;
  const invalid = textError(input.personalText);
  if (invalid) return { ok: false, error: invalid };
  const ids = [...new Set(input.recipientIds)];
  if (ids.length === 0) return { ok: true, deliveries: [] };
  if (ids.length > ANNOUNCEMENT_BATCH_SIZE) return { ok: false, error: 'Demasiadas personas en un solo envío.' };

  const admin = createSupabaseAdminClient();
  const { data, error } = await admin
    .from('internal_users')
    .select('id, full_name, email')
    .in('id', ids)
    .eq('access_status', 'active');
  if (error) return { ok: false, error: 'No se pudo leer la lista de usuarios.' };
  const users = (data ?? []) as { id: string; full_name: string | null; email: string | null }[];

  const key = announcementKey(input.personalText);
  const deliveries: AnnouncementDelivery[] = [];
  for (const user of users) {
    const name = user.full_name?.trim() || user.email || 'Sin nombre';
    deliveries.push({ id: user.id, name, status: await deliverOne(auth.actorId, key, input.personalText, user) });
  }
  return { ok: true, deliveries };
}

async function deliverOne(
  actorId: string,
  key: string,
  template: string,
  user: { id: string; full_name: string | null; email: string | null },
): Promise<AnnouncementDeliveryStatus> {
  if (!user.email) return 'not_in_slack';
  const target: AuditTarget = { target: 'dm', recipient_user_id: user.id };
  if (await alreadyDelivered(key, target)) return 'already_sent';
  const outcome = await sendSlackDirectMessageByEmail(user.email, {
    text: personalize(template.trim(), user.full_name),
  });
  if (outcome === 'sent') {
    await recordDelivery(actorId, key, target);
    return 'sent';
  }
  return outcome === 'not_in_slack' ? 'not_in_slack' : 'failed';
}
