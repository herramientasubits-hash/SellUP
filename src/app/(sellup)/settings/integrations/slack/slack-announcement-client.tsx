'use client';

import { useState, useTransition } from 'react';
import { Loader2, SendHorizonal } from '@/icons';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Progress } from '@/components/ui/progress';
import { Textarea } from '@/components/ui/textarea';
import { Field } from '@/components/forms/field';
import { ConfirmDialog } from '@/components/shared/confirm-dialog';
import { SurfaceCard, SurfaceCardHeader } from '@/components/shared/surface-card';
import {
  ANNOUNCEMENT_BATCH_SIZE,
  DEFAULT_ANNOUNCEMENT_CHANNEL_ID,
  DEFAULT_CHANNEL_TEXT,
  DEFAULT_PERSONAL_TEXT,
  DELIVERY_STATUS_LABEL,
  NAME_PLACEHOLDER,
  chunk,
  type AnnouncementDeliveryStatus,
} from '@/modules/slack-announcement/announcement-core';
import {
  getAnnouncementAudienceAction,
  sendAnnouncementBatchAction,
  sendAnnouncementPreviewAction,
  sendAnnouncementToChannelAction,
  type AnnouncementDelivery,
  type AnnouncementRecipient,
} from '@/modules/slack-announcement/actions';

const TEXT_ROWS = 9;
const FALLBACK_ERROR = 'Algo salió mal. Inténtalo de nuevo.';

const STATUS_VARIANT: Record<AnnouncementDeliveryStatus, 'success' | 'neutral' | 'warning' | 'destructive'> = {
  sent: 'success',
  already_sent: 'neutral',
  not_in_slack: 'warning',
  failed: 'destructive',
};

type ChannelStatus = 'sent' | 'already_sent' | 'failed' | 'skipped';

interface SendState {
  total: number;
  done: number;
  channel: ChannelStatus | null;
  channelError: string | null;
  deliveries: AnnouncementDelivery[];
}

function summarize(deliveries: readonly AnnouncementDelivery[]): Record<AnnouncementDeliveryStatus, number> {
  const counts: Record<AnnouncementDeliveryStatus, number> = { sent: 0, already_sent: 0, not_in_slack: 0, failed: 0 };
  for (const d of deliveries) counts[d.status] += 1;
  return counts;
}

/**
 * «Enviar anuncio» — SellUp (el bot) publica un texto en un canal y le escribe a
 * cada usuario activo. Primero «Enviarme una prueba»; luego «Enviar a todos»,
 * que pide confirmación. El servidor no repite el mismo texto a la misma persona.
 */
export function SlackAnnouncementCard({ isConnected }: { isConnected: boolean }) {
  const [channelId, setChannelId] = useState(DEFAULT_ANNOUNCEMENT_CHANNEL_ID);
  const [channelText, setChannelText] = useState(DEFAULT_CHANNEL_TEXT);
  const [personalText, setPersonalText] = useState(DEFAULT_PERSONAL_TEXT);
  const [notice, setNotice] = useState<{ tone: 'success' | 'destructive'; text: string } | null>(null);
  const [isPreviewing, startPreview] = useTransition();
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [audience, setAudience] = useState<AnnouncementRecipient[] | null>(null);
  const [isLoadingAudience, startLoadingAudience] = useTransition();
  const [sending, setSending] = useState(false);
  const [result, setResult] = useState<SendState | null>(null);

  const busy = isPreviewing || sending || isLoadingAudience;
  const canSend = isConnected && channelText.trim().length > 0 && personalText.trim().length > 0;

  function handlePreview() {
    setNotice(null);
    startPreview(async () => {
      try {
        const res = await sendAnnouncementPreviewAction({ channelText, personalText });
        setNotice(
          res.ok
            ? { tone: 'success', text: 'Te llegaron dos mensajes de SellUp en Slack: el del canal y el personal.' }
            : { tone: 'destructive', text: res.error },
        );
      } catch {
        setNotice({ tone: 'destructive', text: FALLBACK_ERROR });
      }
    });
  }

  function openConfirm() {
    setNotice(null);
    startLoadingAudience(async () => {
      try {
        const res = await getAnnouncementAudienceAction();
        if (!res.ok) {
          setNotice({ tone: 'destructive', text: res.error });
          return;
        }
        setAudience(res.recipients);
        setConfirmOpen(true);
      } catch {
        setNotice({ tone: 'destructive', text: FALLBACK_ERROR });
      }
    });
  }

  async function deliver(recipients: readonly AnnouncementRecipient[], postToChannel: boolean) {
    setSending(true);
    const state: SendState = { total: recipients.length, done: 0, channel: null, channelError: null, deliveries: [] };
    setResult({ ...state });
    try {
      if (postToChannel) {
        const res = await sendAnnouncementToChannelAction({ channelId, text: channelText });
        state.channel = res.ok ? res.status : 'failed';
        state.channelError = res.ok ? null : res.error;
      } else {
        state.channel = 'skipped';
      }
      setResult({ ...state });

      for (const batch of chunk(recipients, ANNOUNCEMENT_BATCH_SIZE)) {
        const res = await sendAnnouncementBatchAction({ personalText, recipientIds: batch.map((r) => r.id) });
        const delivered: AnnouncementDelivery[] = res.ok
          ? res.deliveries
          : batch.map((r) => ({ ...r, status: 'failed' as const }));
        state.deliveries = [...state.deliveries, ...delivered];
        state.done += batch.length;
        setResult({ ...state, deliveries: [...state.deliveries] });
      }
    } catch {
      setNotice({ tone: 'destructive', text: FALLBACK_ERROR });
    } finally {
      setSending(false);
    }
  }

  function handleConfirm() {
    setConfirmOpen(false);
    if (audience) void deliver(audience, true);
  }

  const pending = result?.deliveries.filter((d) => d.status === 'failed') ?? [];
  const problems = result?.deliveries.filter((d) => d.status === 'failed' || d.status === 'not_in_slack') ?? [];
  const counts = result ? summarize(result.deliveries) : null;

  return (
    <SurfaceCard>
      <SurfaceCardHeader
        title="Enviar anuncio"
        description="SellUp publica un mensaje en un canal y le escribe a cada usuario activo por mensaje directo. Sólo texto."
      />

      <div className="space-y-4">
        <Field
          label="Canal"
          description="Identificador del canal (el de #sell-up viene puesto). SellUp debe estar invitado: escribe /invite @SellUp en el canal."
        >
          <Input
            id="announcement-channel"
            value={channelId}
            onChange={(event) => setChannelId(event.target.value)}
            disabled={busy}
            className="font-mono"
          />
        </Field>

        <Field label="Mensaje del canal">
          <Textarea
            id="announcement-channel-text"
            rows={TEXT_ROWS}
            value={channelText}
            onChange={(event) => setChannelText(event.target.value)}
            disabled={busy}
          />
        </Field>

        <Field
          label="Mensaje personal"
          description={`${NAME_PLACEHOLDER} se cambia por el primer nombre de cada persona. *texto* va en negrita en Slack.`}
        >
          <Textarea
            id="announcement-personal-text"
            rows={TEXT_ROWS}
            value={personalText}
            onChange={(event) => setPersonalText(event.target.value)}
            disabled={busy}
          />
        </Field>

        {!isConnected && <Alert variant="warning">Conecta Slack para poder enviar anuncios.</Alert>}
        {notice && <Alert variant={notice.tone}>{notice.text}</Alert>}

        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" onClick={handlePreview} disabled={!canSend || busy}>
            {isPreviewing && <Loader2 className="animate-spin" aria-hidden />}
            Enviarme una prueba
          </Button>
          <Button onClick={openConfirm} disabled={!canSend || busy}>
            {isLoadingAudience ? <Loader2 className="animate-spin" aria-hidden /> : <SendHorizonal aria-hidden />}
            Enviar a todos
          </Button>
        </div>

        {result && counts && (
          <section aria-live="polite" className="space-y-3 rounded-xl border border-border/60 bg-surface-subtle p-4">
            <div className="flex items-center justify-between gap-3 text-sm">
              <span className="font-medium text-foreground">
                {sending ? `Enviando… ${result.done} de ${result.total}` : `Listo: ${result.done} de ${result.total}`}
              </span>
              {result.channel && result.channel !== 'skipped' && (
                <Badge variant={result.channel === 'failed' ? 'destructive' : 'success'}>
                  Canal: {result.channel === 'sent' ? 'publicado' : result.channel === 'already_sent' ? 'ya estaba' : 'no se pudo'}
                </Badge>
              )}
            </div>
            <Progress value={result.total === 0 ? 100 : (result.done / result.total) * 100} />
            {result.channelError && <p className="text-sm text-destructive">{result.channelError}</p>}
            <div className="flex flex-wrap gap-1.5">
              {(Object.keys(counts) as AnnouncementDeliveryStatus[])
                .filter((status) => counts[status] > 0)
                .map((status) => (
                  <Badge key={status} variant={STATUS_VARIANT[status]}>
                    {DELIVERY_STATUS_LABEL[status]}: {counts[status]}
                  </Badge>
                ))}
            </div>
            {!sending && problems.length > 0 && (
              <ul className="space-y-1 text-sm">
                {problems.map((d) => (
                  <li key={d.id} className="flex items-center justify-between gap-3">
                    <span className="truncate text-foreground">{d.name}</span>
                    <Badge variant={STATUS_VARIANT[d.status]}>{DELIVERY_STATUS_LABEL[d.status]}</Badge>
                  </li>
                ))}
              </ul>
            )}
            {!sending && pending.length > 0 && (
              <Button variant="outline" size="sm" onClick={() => void deliver(pending, false)}>
                Reintentar a quienes no les llegó ({pending.length})
              </Button>
            )}
          </section>
        )}
      </div>

      <ConfirmDialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        variant="warning"
        title="Enviar el anuncio a todos"
        description={`SellUp lo publicará en el canal y le escribirá a ${audience?.length ?? 0} personas activas. Un mensaje enviado no se puede retirar desde aquí.`}
        confirmLabel="Enviar ahora"
        onConfirm={handleConfirm}
      />
    </SurfaceCard>
  );
}
