'use client';

// AGENT1-DISCARDED-PROSPECTS-REVIEW-1 — read-only detail for one discarded
// prospect (issue #389). Never calls a paid provider.
//
// Feedback 04-12 — ficha «más robusta, tipo Por revisar»: pestaña Empresa (motivo, quién la
// descartó, datos completos y enlaces de evidencia) y pestaña HubSpot (ver en HubSpot,
// duplicado, actividad con el detalle de las llamadas y su árbol). Lo extra se lee al abrir
// (`/api/prospect-discards/detail`, sólo lectura con la sesión) y HubSpot sólo se lee.

import * as React from 'react';
import { Activity, Building2, ExternalLink, Globe, MessageSquareText, SendHorizonal } from "@/icons";
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { DiscardedProspectHubSpotTab, useDiscardedProspectExtras } from './discarded-prospect-hubspot-tab';
import { DrawerSection } from '@/components/shared/drawer-section';
import { countryFlag, countryName } from '@/components/shared/table-cells';
import { DrawerShell } from '@/components/shared/drawer-shell';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { describeDiscardReason, discardReasonDetail } from '@/modules/prospect-discards/discard-reason-labels';
import { CANDIDATE_SOURCE_LABELS, type CandidateSourcePrimary } from '@/modules/prospect-batches/types';
import type { DiscardedProspectItem } from '@/modules/prospect-discards/types';
import { formatProspectDate } from '@/modules/prospect-batches/prospect-date-utils';
import {
  COMPETITOR_SMALL_SEND_TO_REVIEW_BLOCKED,
  COMPETITOR_SMALL_STATUS_LABEL,
} from '@/modules/prospect-batches/competitor-search/competitor-small-companies';

interface DiscardedProspectDetailSheetProps {
  item: DiscardedProspectItem | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSendToReview: (item: DiscardedProspectItem) => void | Promise<void>;
  pending?: boolean;
}

function DetailField({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="min-w-0 space-y-0.5">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="break-words text-sm font-medium text-foreground">
        {value ?? <span className="font-normal text-text-muted">Sin dato</span>}
      </dd>
    </div>
  );
}

export function DiscardedProspectDetailSheet({
  item,
  open,
  onOpenChange,
  onSendToReview,
  pending,
}: DiscardedProspectDetailSheetProps) {
  const extras = useDiscardedProspectExtras(open ? item?.itemId ?? null : null);
  const [tab, setTab] = React.useState('empresa');
  const [shownId, setShownId] = React.useState(item?.itemId ?? null);
  if ((item?.itemId ?? null) !== shownId) {
    setShownId(item?.itemId ?? null);
    setTab('empresa');
  }
  if (!item) return null;
  const more = extras.status === 'ok' ? extras.extras : null;

  const isAlreadySent = item.status === 'sent_to_review';
  // Sólo lo que sirve para decidir: sin códigos internos ni la evidencia técnica.
  const reasonLabel = describeDiscardReason(item);
  const reasonDetail = discardReasonDetail(item);
  const source = item.sourcePrimary
    ? (CANDIDATE_SOURCE_LABELS[item.sourcePrimary as CandidateSourcePrimary] ?? null)
    : null;
  const country = countryName(item.countryCode);

  return (
    <DrawerShell
      open={open}
      onOpenChange={onOpenChange}
      title={item.name}
      // Bajo el nombre, por qué y cuándo se descartó: es lo que se mira para
      // decidir si se rescata.
      description={`${reasonLabel} · ${formatProspectDate(item.createdAt)}`}
      icon={<Building2 className="h-4 w-4" aria-hidden="true" />}
      titleBadge={
        <Badge variant={isAlreadySent ? 'brand' : 'neutral'}>
          {isAlreadySent
            ? 'Enviada a revisión'
            : item.sendToReviewBlockedReason === COMPETITOR_SMALL_SEND_TO_REVIEW_BLOCKED
              ? COMPETITOR_SMALL_STATUS_LABEL
              : item.sendToReviewBlockedReason
                ? 'Duplicada'
                : 'Descartada'}
        </Badge>
      }
      size="lg"
      footer={
        <div className="flex w-full flex-wrap items-center justify-between gap-2">
          <Button type="button" variant="outline" size="sm" onClick={() => onOpenChange(false)}>
            Dejar descartada
          </Button>
          <div className="flex min-w-0 flex-wrap items-center justify-end gap-2">
            {/* AGENT1-IMPORT-DUPLICATES-VISIBLE-1 — duplicado importado: sólo lectura. */}
            {item.sendToReviewBlockedReason && (
              <span className="min-w-0 text-xs text-muted-foreground">{item.sendToReviewBlockedReason}</span>
            )}
            <Button
              type="button"
              size="sm"
              disabled={isAlreadySent || pending || !!item.sendToReviewBlockedReason}
              aria-busy={pending || undefined}
              onClick={() => void onSendToReview(item)}
            >
              <SendHorizonal aria-hidden="true" />
              Enviar a revisión
            </Button>
          </div>
        </div>
      }
    >
      <Tabs value={tab} onValueChange={setTab} className="py-2">
        <TabsList variant="segmented" className="mb-3">
          <TabsTrigger value="empresa"><Building2 className="h-4 w-4" /> Empresa</TabsTrigger>
          <TabsTrigger value="hubspot"><Activity className="h-4 w-4" /> HubSpot y actividad</TabsTrigger>
        </TabsList>

        <TabsContent value="empresa" className="space-y-4">
          {/* Primero el porqué: es lo que decide si la empresa vuelve a revisión. */}
          <DrawerSection title="Por qué se descartó" icon={MessageSquareText} tone="warning">
            <div className="space-y-1">
              <p className="text-sm font-medium text-foreground">{reasonLabel}</p>
              {reasonDetail && <p className="text-sm leading-relaxed text-muted-foreground">{reasonDetail}</p>}
              <p className="text-xs text-muted-foreground">
                {item.discardedByName
                  ? `La descartó ${item.discardedByName}${item.discardedAt ? ` el ${formatProspectDate(item.discardedAt)}` : ''}.`
                  : `Descarte automático del ${formatProspectDate(item.createdAt)}.`}
              </p>
            </div>
          </DrawerSection>

          <DrawerSection title="Datos de la empresa" icon={Building2} tone="neutral">
            <dl className="grid grid-cols-1 gap-x-4 gap-y-3 sm:grid-cols-2">
              <DetailField label="Razón social" value={more?.legalName} />
              <DetailField label="Dominio" value={item.domain} />
              <DetailField
                label="País"
                value={country ? `${countryFlag(item.countryCode)} ${country}`.trim() : null}
              />
              <DetailField label="Ciudad" value={more?.city} />
              <DetailField label="Industria" value={item.industry} />
              <DetailField
                label="Tamaño"
                value={more?.employeeCount ? `${more.employeeCount.toLocaleString('es')} empleados` : more?.companySize}
              />
              <DetailField label="ID fiscal" value={more?.taxIdentifier} />
              <DetailField label="Fuente" value={source} />
              <DetailField label="Búsqueda" value={item.batchName} />
              <DetailField
                label="Enlaces"
                value={
                  more && (more.website || more.linkedinUrl) ? (
                    <span className="flex flex-wrap gap-3">
                      {more.website && <ExternalAnchor href={more.website} icon={<Globe className="h-3 w-3" />}>Sitio web</ExternalAnchor>}
                      {more.linkedinUrl && <ExternalAnchor href={more.linkedinUrl}>LinkedIn</ExternalAnchor>}
                    </span>
                  ) : null
                }
              />
            </dl>
          </DrawerSection>

          {more?.description && (
            <DrawerSection title="A qué se dedica" icon={MessageSquareText} tone="neutral">
              <p className="whitespace-pre-line break-words text-sm leading-relaxed text-foreground">{more.description}</p>
            </DrawerSection>
          )}

          {more && more.evidenceUrls.length > 0 && (
            <DrawerSection title="Evidencia del descarte" icon={ExternalLink} tone="neutral">
              <ul className="space-y-1.5">
                {more.evidenceUrls.map((url) => (
                  <li key={url} className="min-w-0 truncate">
                    <ExternalAnchor href={url}>{url.replace(/^https:\/\//, '')}</ExternalAnchor>
                  </li>
                ))}
              </ul>
            </DrawerSection>
          )}
          {extras.status === 'loading' && <p className="text-xs text-muted-foreground">Cargando más datos de la empresa…</p>}
        </TabsContent>

        <TabsContent value="hubspot">
          <DiscardedProspectHubSpotTab item={item} extras={extras} active={tab === 'hubspot'} />
        </TabsContent>
      </Tabs>
    </DrawerShell>
  );
}

function ExternalAnchor({ href, icon, children }: { href: string; icon?: React.ReactNode; children: React.ReactNode }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className="inline-flex max-w-full items-center gap-1 rounded-sm text-sm font-normal text-primary hover:underline focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/40"
    >
      {icon}
      <span className="truncate">{children}</span>
    </a>
  );
}
