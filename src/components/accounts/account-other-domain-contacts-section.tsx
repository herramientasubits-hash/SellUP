'use client';

/**
 * «Posibles contactos con otros dominios» en la pestaña Contactos de la empresa (panel y página),
 * propuesta 01-12. Última sección, debajo de «Contactos en HubSpot».
 *
 * Personas que Lusha ya trajo (y cuya búsqueda ya se pagó) con un dominio que no está en la ficha
 * de la empresa y que cumplen el perfil. Se agrupan por dominio («castro.red (Castro Red SpA,
 * según Lusha) — 4 personas»); cada fila muestra nombre, cargo, rango y el ícono de LinkedIn.
 * El clic abre la MISMA ficha de revisión en modo «otro dominio», sin pasar por «Por revisar».
 */

import * as React from 'react';
import { CONTACT_SEARCH_SETTLED_EVENT } from '@/modules/contact-enrichment/contact-search-runs-client';
import { ExternalLink, Globe, RefreshCw } from '@/icons';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { Spinner } from '@/components/feedback/spinner';
import { DrawerSection } from '@/components/shared/drawer-section';
import { ListItem, ListItemGroup } from '@/components/data-display';
import {
  getAccountOtherDomainCandidates,
  getContactCandidateSheetFlags,
  type AccountOtherSourcesSheetFlags,
} from '@/modules/contact-enrichment/actions';
import {
  OTHER_DOMAIN_COPY,
  groupOtherDomainCandidatesByDomain,
  type AccountOtherDomainCandidatesResult,
} from '@/modules/contact-enrichment/account-other-domain-candidates-core';
import type { PendingContactCandidate } from '@/modules/contact-enrichment/types';

const ContactCandidateDetailSheet = React.lazy(() =>
  import('@/components/contact-enrichment/contact-candidate-detail-sheet').then((m) => ({
    default: m.ContactCandidateDetailSheet,
  })),
);

type State = { status: 'loading' } | AccountOtherDomainCandidatesResult<PendingContactCandidate>;

function useAccountOtherDomainCandidates(accountId: string, enabled: boolean) {
  const [attempt, setAttempt] = React.useState(0);
  const key = enabled ? `${accountId}:${attempt}` : null;
  const [loaded, setLoaded] = React.useState<{ key: string; state: AccountOtherDomainCandidatesResult<PendingContactCandidate> } | null>(null);

  React.useEffect(() => {
    if (!key) return;
    let cancelled = false;
    getAccountOtherDomainCandidates(accountId)
      .then((state) => {
        if (!cancelled) setLoaded({ key, state });
      })
      .catch(() => {
        if (!cancelled) setLoaded({ key, state: { status: 'error' } });
      });
    return () => {
      cancelled = true;
    };
  }, [key, accountId]);

  const state: State | null = !key ? null : loaded?.key === key ? loaded.state : loaded?.state ?? { status: 'loading' };
  const reload = React.useCallback(() => setAttempt((n) => n + 1), []);

  // Al terminar una búsqueda de esta empresa, lo nuevo aparece sin recargar.
  React.useEffect(() => {
    if (!enabled) return;
    const onSettled = (event: Event) => {
      const settledId = (event as CustomEvent<{ accountId?: string | null }>).detail?.accountId;
      if (settledId === accountId) reload();
    };
    window.addEventListener(CONTACT_SEARCH_SETTLED_EVENT, onSettled);
    return () => window.removeEventListener(CONTACT_SEARCH_SETTLED_EVENT, onSettled);
  }, [accountId, enabled, reload]);

  return { state, reload };
}

function seniorityOf(candidate: PendingContactCandidate): string | null {
  const value = (candidate.enrichment_metadata as Record<string, unknown> | null | undefined)?.prospecting_seniority;
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function linkedinHref(url: string | null | undefined): string | null {
  const value = url?.trim();
  if (!value) return null;
  return /^https?:\/\//i.test(value) ? value : `https://${value}`;
}

export function AccountOtherDomainContacts({
  accountId,
  enabled = true,
  onContactsChanged,
}: {
  accountId: string;
  /** Se lee al abrir la pestaña Contactos. Por defecto, de una vez. */
  enabled?: boolean;
  /** Tras aprobar o descartar desde la ficha: «Contactos» y «Por revisar» cambiaron. */
  onContactsChanged?: () => void;
}) {
  const { state, reload } = useAccountOtherDomainCandidates(accountId, enabled);
  const [openCandidateId, setOpenCandidateId] = React.useState<string | null>(null);
  const [flags, setFlags] = React.useState<AccountOtherSourcesSheetFlags | null>(null);

  const open = React.useCallback((candidateId: string) => {
    setOpenCandidateId(candidateId);
    if (!flags) {
      getContactCandidateSheetFlags()
        .then(setFlags)
        .catch(() => setFlags(null));
    }
  }, [flags]);

  if (!state) return null;
  const candidates = state.status === 'ok' ? state.candidates : [];
  const groups = groupOtherDomainCandidatesByDomain(candidates);

  return (
    <>
      <DrawerSection
        title={OTHER_DOMAIN_COPY.title}
        icon={Globe}
        badge={state.status === 'ok' ? <span className="text-xs tabular-nums text-muted-foreground">{candidates.length}</span> : undefined}
        hint={OTHER_DOMAIN_COPY.hint}
      >
        {state.status === 'loading' ? (
          <div role="status" className="flex items-center gap-2 py-6 text-sm text-muted-foreground">
            <Spinner size="xs" decorative />
            {OTHER_DOMAIN_COPY.loading}
          </div>
        ) : state.status === 'error' ? (
          <EmptyState
            variant="compact"
            className="px-0"
            icon={Globe}
            title={OTHER_DOMAIN_COPY.errorTitle}
            action={
              <Button type="button" variant="outline" size="sm" onClick={reload}>
                <RefreshCw className="h-3.5 w-3.5" /> Reintentar
              </Button>
            }
          />
        ) : candidates.length === 0 ? (
          <EmptyState variant="compact" className="px-0" icon={Globe} title={OTHER_DOMAIN_COPY.emptyTitle} />
        ) : (
          <div className="flex flex-col gap-4" data-other-domain-groups="">
            {groups.map((group) => (
              <div key={group.domain} className="flex flex-col gap-2" data-other-domain-group={group.domain}>
                <p className="text-xs font-medium text-muted-foreground">
                  {OTHER_DOMAIN_COPY.groupLabel(group.domain, group.lushaCompanyName, group.candidates.length)}
                </p>
                <ListItemGroup>
                  {group.candidates.map((candidate) => {
                    const href = linkedinHref(candidate.linkedin_url);
                    const seniority = seniorityOf(candidate);
                    return (
                      <ListItem
                        key={candidate.id}
                        size="sm"
                        title={candidate.full_name || 'Sin nombre'}
                        description={[candidate.title, seniority].filter(Boolean).join(' · ') || undefined}
                        onClick={() => open(candidate.id)}
                        actions={
                          href ? (
                            <Button variant="ghost" size="icon-sm" asChild aria-label={`LinkedIn de ${candidate.full_name}`}>
                              <a href={href} target="_blank" rel="noopener noreferrer" onClick={(event) => event.stopPropagation()}>
                                <ExternalLink className="h-3.5 w-3.5" />
                              </a>
                            </Button>
                          ) : undefined
                        }
                      />
                    );
                  })}
                </ListItemGroup>
              </div>
            ))}
          </div>
        )}
      </DrawerSection>

      {openCandidateId && (
        <React.Suspense fallback={null}>
          <ContactCandidateDetailSheet
            candidateId={openCandidateId}
            open
            onClose={() => {
              setOpenCandidateId(null);
              reload();
              onContactsChanged?.();
            }}
            {...(flags ?? {})}
          />
        </React.Suspense>
      )}
    </>
  );
}
