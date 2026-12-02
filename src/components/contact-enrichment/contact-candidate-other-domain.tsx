'use client';

/**
 * Propuesta 01-12 — la ficha de revisión en modo «otro dominio» («Posibles contactos con otros
 * dominios»). Es la MISMA ficha del candidato; el contacto NO entra a «Por revisar» por abrirla.
 *
 *  - Aviso arriba: dónde lo encontró Lusha y que ese dominio no está en la ficha de la empresa.
 *  - Nombre, cargo, área, rango, empresa y dominio según Lusha, y la búsqueda y fecha.
 *  - LinkedIn como enlace (pestaña nueva) para confirmar si la persona sirve.
 *  - «Correo: no buscado todavía» (o «Correo no encontrado (fecha)»).
 *  - Sin las secciones de correo y teléfono mientras no haya correo.
 *
 * Acciones: Abrir LinkedIn · Buscar correo · Aprobar · Descartar. También el aviso de 6.6
 * («descartada antes en otra empresa») para cualquier candidato recuperado.
 */

import * as React from 'react';
import { toast } from 'sonner';
import { ExternalLink, Globe, History, Mail, Search, UserCheck, UserX } from '@/icons';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { DrawerSection } from '@/components/shared/drawer-section';
import { DetailList } from '@/components/shared/detail-list';
import { Spinner } from '@/components/feedback/spinner';
import { CandidateDetailItem } from './contact-candidate-detail-sections';
import { formatInAppZone } from '@/lib/format-date';
import {
  OTHER_DOMAIN_COPY,
  readOtherDomainInfo,
  readRecoveredFrom,
} from '@/modules/contact-enrichment/account-other-domain-candidates-core';
import {
  approveOtherDomainCandidate,
  discardContactCandidate,
  searchOtherDomainCandidateEmail,
} from '@/modules/contact-enrichment/actions';
import type { PendingContactCandidate } from '@/modules/contact-enrichment/types';

function day(iso: string | null | undefined): string | null {
  if (!iso) return null;
  return formatInAppZone(iso, { day: 'numeric', month: 'short', year: 'numeric' }, undefined, '') || null;
}

function metaString(candidate: PendingContactCandidate, key: string): string | null {
  const value = (candidate.enrichment_metadata as Record<string, unknown> | null | undefined)?.[key];
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function linkedinHref(url: string | null | undefined): string | null {
  const value = url?.trim();
  if (!value) return null;
  return /^https?:\/\//i.test(value) ? value : `https://${value}`;
}

/** 6.6 — «Esta persona fue descartada antes en <empresa A>…». */
export function RecoveredCandidateNotice({ candidate }: { candidate: PendingContactCandidate }) {
  const recovered = readRecoveredFrom(candidate.enrichment_metadata);
  if (!recovered) return null;
  return (
    <Alert variant="info" role="note" className="p-3" data-recovered-candidate-notice="">
      <span className="text-xs leading-relaxed">
        {OTHER_DOMAIN_COPY.recoveredNotice(recovered.accountName, day(recovered.discardedAt))}
        {recovered.recoveredFields.length > 0 && (
          <span className="mt-1 block">{`Datos del registro anterior: ${recovered.recoveredFields.join(', ')}.`}</span>
        )}
        {recovered.previousEmailSecondary && (
          <span className="mt-1 block">{OTHER_DOMAIN_COPY.previousEmail(recovered.accountName, recovered.previousEmailSecondary)}</span>
        )}
      </span>
    </Alert>
  );
}

/** El cuerpo de la ficha en modo «otro dominio». */
export function OtherDomainCandidateBody({ candidate }: { candidate: PendingContactCandidate }) {
  const info = readOtherDomainInfo(candidate.enrichment_metadata);
  const href = linkedinHref(candidate.linkedin_url);
  const department = metaString(candidate, 'prospecting_department');
  const seniority = metaString(candidate, 'prospecting_seniority');
  return (
    <div className="space-y-4" data-other-domain-body="">
      <Alert variant="warning" role="note" className="p-3">
        <span className="text-xs leading-relaxed">
          {info?.emailFromOtherCompany
            ? OTHER_DOMAIN_COPY.noticeEmailOtherCompany(info.domain, info.linkedinCompanyName)
            : OTHER_DOMAIN_COPY.notice(info?.domain ?? null, info?.lushaCompanyName ?? null)}
        </span>
      </Alert>
      <RecoveredCandidateNotice candidate={candidate} />
      <DrawerSection icon={Globe} title="Información según Lusha">
        <DetailList>
          <CandidateDetailItem label="Nombre">{candidate.full_name}</CandidateDetailItem>
          <CandidateDetailItem label="Cargo">{candidate.title}</CandidateDetailItem>
          <CandidateDetailItem label="Área">{department}</CandidateDetailItem>
          <CandidateDetailItem label="Rango">{seniority}</CandidateDetailItem>
          <CandidateDetailItem label="Empresa según Lusha">{info?.lushaCompanyName ?? null}</CandidateDetailItem>
          <CandidateDetailItem label="Dominio según Lusha">{info?.domain ?? null}</CandidateDetailItem>
          <CandidateDetailItem label="LinkedIn" icon={ExternalLink}>
            {href ? (
              <a href={href} target="_blank" rel="noopener noreferrer" className="break-all text-primary underline-offset-4 hover:underline">
                {candidate.linkedin_url}
              </a>
            ) : null}
          </CandidateDetailItem>
          <CandidateDetailItem label="Correo" icon={Mail}>
            {candidate.email
              ? candidate.email
              : info?.emailNotFoundAt
                ? OTHER_DOMAIN_COPY.emailNotFound(day(info.emailNotFoundAt))
                : `${OTHER_DOMAIN_COPY.emailNotSearched}${info?.lushaHasEmail ? ` · ${OTHER_DOMAIN_COPY.lushaHasEmail}` : ''}`}
          </CandidateDetailItem>
          <CandidateDetailItem label="Llegó" icon={History}>
            {day(info?.foundAt ?? candidate.created_at)}
          </CandidateDetailItem>
        </DetailList>
      </DrawerSection>
    </div>
  );
}

/** La barra de la ficha en modo «otro dominio». */
export function OtherDomainCandidateActions({
  candidate,
  onChanged,
  onClose,
}: {
  candidate: PendingContactCandidate;
  /** Algo cambió pero la ficha sigue abierta (p. ej. «Correo no encontrado»). */
  onChanged: () => void;
  onClose: () => void;
}) {
  const [busy, setBusy] = React.useState<null | 'email' | 'approve' | 'discard'>(null);
  const href = linkedinHref(candidate.linkedin_url);

  async function searchEmail() {
    setBusy('email');
    try {
      const result = await searchOtherDomainCandidateEmail(candidate.id);
      if (result.outcome === 'found') {
        toast.success(result.message);
        onClose();
      } else if (result.outcome === 'not_found') {
        toast.info(result.message);
        onChanged();
      } else {
        toast.error(result.message);
      }
    } finally {
      setBusy(null);
    }
  }

  async function approve() {
    setBusy('approve');
    try {
      const result = await approveOtherDomainCandidate(candidate.id);
      if (result.ok) {
        toast.success(OTHER_DOMAIN_COPY.approved(candidate.full_name), { description: result.message });
        onClose();
      } else {
        toast.error(result.error ?? 'No fue posible aprobar el candidato.');
        onChanged();
      }
    } finally {
      setBusy(null);
    }
  }

  async function discard() {
    setBusy('discard');
    try {
      const result = await discardContactCandidate(candidate.id, 'Otro dominio: no corresponde a esta empresa');
      if (result.ok) {
        toast.success(OTHER_DOMAIN_COPY.discarded);
        onClose();
      } else {
        toast.error(result.error ?? 'No fue posible descartar el candidato.');
      }
    } finally {
      setBusy(null);
    }
  }

  const disabled = busy !== null;
  // Con el correo ya revelado no se ofrece «Buscar correo»: sería pagarlo otra vez.
  const hasEmail = !!candidate.email?.trim();
  return (
    <div className="flex flex-wrap items-center justify-end gap-2" data-other-domain-actions="">
      {href ? (
        <Button variant="outline" size="sm" asChild>
          <a href={href} target="_blank" rel="noopener noreferrer">
            <ExternalLink aria-hidden="true" />
            {OTHER_DOMAIN_COPY.openLinkedin}
          </a>
        </Button>
      ) : null}
      <Button variant="outline" size="sm" disabled={disabled} onClick={() => void discard()}>
        {busy === 'discard' ? <Spinner size="xs" decorative /> : <UserX aria-hidden="true" />}
        {OTHER_DOMAIN_COPY.discard}
      </Button>
      {hasEmail ? null : (
        <Button variant="outline" size="sm" disabled={disabled} onClick={() => void searchEmail()}>
          {busy === 'email' ? <Spinner size="xs" decorative /> : <Search aria-hidden="true" />}
          {OTHER_DOMAIN_COPY.searchEmail}
        </Button>
      )}
      <Button size="sm" disabled={disabled} onClick={() => void approve()}>
        {busy === 'approve' ? <Spinner size="xs" decorative /> : <UserCheck aria-hidden="true" />}
        {OTHER_DOMAIN_COPY.approve}
      </Button>
    </div>
  );
}
