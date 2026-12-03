import { AccountOwnerHubSpotNotice } from '@/components/accounts/account-owner-hubspot-notice';
import { formatInAppZone } from '@/lib/format-date';
import { notFound } from 'next/navigation';
import {
  Building2,
  Users,
  Activity,
  Globe,
  Link2,
  MapPin,
  Tag,
  Hash,
  Calendar,
  User,
  Briefcase,
} from "@/icons";
import { PageHeader } from '@/components/shared/page-header';
import { SurfaceCard, SurfaceCardHeader } from '@/components/shared/surface-card';
import { DetailItem, DetailList } from '@/components/shared/detail-list';
import { Heading } from '@/components/typography/heading';
import { Badge } from '@/components/ui/badge';
import { EmptyState } from '@/components/ui/empty-state';
import { Breadcrumbs } from '@/components/navigation/breadcrumbs';
import { UrlTabs, type UrlTab } from '@/components/navigation/url-tabs';
import {
  StatusBadge,
  Timeline,
  TimelineItem,
  type StatusType,
  type TimelineTone,
} from '@/components/data-display';
import { TabsContent } from '@/components/ui/tabs';
import { getAccountById, getAccountAudit, getActiveUsers, refreshAccountFromHubSpot } from '@/modules/accounts/actions';
import { getContactsByAccount, getContactsSummary } from '@/modules/contacts/actions';
import { AccountContactsTabClient, AccountOtherDomainContactsClient } from '@/components/contacts/account-contacts-tab-client';
import { getContactEnrichmentRunsByAccountId } from '@/modules/contact-enrichment/account-run-history-actions';
import { AccountAgentsRunHistory } from '@/components/contact-enrichment/account-agents-run-history';
import {
  PIPELINE_STATUS_LABELS,
  SOURCE_LABELS,
  type PipelineStatus,
  type AccountSource,
  type AccountAuditAction,
} from '@/modules/accounts/types';
import { AccountDetailActions } from '@/components/accounts/account-detail-actions';
import { parseAccountEditParam } from '@/modules/accounts/account-edit-request-link';
import { AccountEnrichContactsButton } from '@/components/accounts/account-enrich-contacts-button';
import { AccountPageBackLink, AccountPageRumboSync } from '@/components/accounts/account-page-rumbo-sync';
import { ViewCompanyInHubSpotButton } from '@/components/hubspot/view-in-hubspot-button';
import { RollbackBanner } from '@/components/accounts/rollback-banner';
import { readPendingHubSpotMatch } from '@/modules/accounts/hubspot-company-resolution-state';
import { HubSpotCompanyMatchReviewBanner } from '@/components/accounts/hubspot-company-match-review-banner';
import { resolveHubSpotPresentation } from '@/modules/accounts/hubspot-company-sync-presentation';
import { getFirstCallState } from '@/modules/speech/actions';
import { FirstCallLauncher } from '@/components/first-call/first-call-launcher';
import { FirstCallTab } from '@/components/first-call/first-call-tab';
// Funciones puras desde sus módulos: esta página corre en el servidor y no puede llamar
// funciones de un archivo 'use client' (Prod 19-10: «Attempted to call
// toFirstCallContactOptions() from the server», la ficha de cualquier empresa caía).
import { toFirstCallContactOptions } from '@/modules/speech/first-call-contacts';
import { isBriefFreshNow } from '@/modules/speech/first-call-state';
import { currentPacks } from '@/modules/speech/first-contact-tab-view';
import { FIRST_CALL_TAB_ID, normalizeAccountTab } from '@/modules/speech/first-call-links';
import { FirstCallActivity } from '@/components/first-call/first-call-activity';
import { buildFirstCallEvents } from '@/modules/speech/first-call-activity';
import {
  AccountHubSpotActivity,
  AccountHubSpotContacts,
  AccountHubSpotData,
} from '@/components/hubspot/hubspot-page-panels';

interface AccountDetailPageProps {
  params: Promise<{ accountId: string }>;
  searchParams: Promise<{ tab?: string | string[]; contacto?: string | string[]; editar?: string | string[] }>;
}

const PIPELINE_STATUS_TYPE: Record<PipelineStatus, StatusType> = {
  new: 'neutral',
  ready_for_research: 'info',
  research_in_progress: 'pending',
  ready_for_outreach: 'active',
  archived: 'inactive',
};

const LINK_CLASSES =
  'rounded-sm text-primary hover:underline focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/40';

function formatDate(iso: string): string {
  return formatInAppZone(iso, {
    day: '2-digit',
    month: 'long',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }, 'es-CO');
}

function formatShortDate(iso: string): string {
  return formatInAppZone(iso, {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  }, 'es-CO');
}

interface AuditPresentation {
  title: string;
  icon: typeof Activity;
  tone: TimelineTone;
}

const AUDIT_PRESENTATION: Record<AccountAuditAction, AuditPresentation> = {
  account_created: { title: 'Empresa creada', icon: Building2, tone: 'positive' },
  account_updated: { title: 'Datos actualizados', icon: Briefcase, tone: 'default' },
  account_status_changed: { title: 'Cambio de estado', icon: Tag, tone: 'primary' },
  account_archived: { title: 'Empresa archivada', icon: Building2, tone: 'warning' },
  account_owner_changed: { title: 'Cambio de responsable', icon: User, tone: 'info' },
};

const FALLBACK_AUDIT: AuditPresentation = { title: 'Cambio registrado', icon: Activity, tone: 'default' };

export default async function AccountDetailPage({ params, searchParams }: AccountDetailPageProps) {
  const [{ accountId }, { tab, contacto, editar }] = await Promise.all([params, searchParams]);
  // Bryan 02-12: antes de leer la empresa, completa sus vacíos con HubSpot (como mucho cada 10 min).
  await refreshAccountFromHubSpot(accountId);

  const [account, auditLog, users, contacts, contactsSummary, contactEnrichmentRuns, firstCall] = await Promise.all([
    getAccountById(accountId),
    getAccountAudit(accountId),
    getActiveUsers(),
    getContactsByAccount(accountId),
    getContactsSummary(accountId),
    getContactEnrichmentRunsByAccountId(accountId),
    getFirstCallState(accountId),
  ]);

  if (!account) notFound();

  const safeMetadata =
    account.metadata !== null &&
    typeof account.metadata === 'object' &&
    !Array.isArray(account.metadata)
      ? (account.metadata as Record<string, unknown>)
      : {};

  const isRolledBack = safeMetadata.rollback_logical === true;
  const pendingHubSpotMatch = readPendingHubSpotMatch(safeMetadata);
  const hubspot = resolveHubSpotPresentation(account.hubspot_company_id, safeMetadata);
  const location = [account.city, account.region, account.country].filter(Boolean).join(', ');
  const ownerName = account.owner?.full_name ?? account.owner?.email ?? null;

  const isArchived = account.pipeline_status === 'archived';
  const hubspotCompanyId = /^\d{1,20}$/.test(account.hubspot_company_id ?? '') ? account.hubspot_company_id : null;
  const firstCallContacts = toFirstCallContactOptions(contacts);
  const firstCallEnabled = firstCall.enabled && !isArchived;
  // Desde la ficha de un contacto («Preparar primer contacto») llega ya elegido.
  const preselectedContactId =
    typeof contacto === 'string' && firstCallContacts.some((c) => c.id === contacto) ? contacto : null;
  const firstCallLauncher = firstCallEnabled ? (
    <FirstCallLauncher
      accountId={account.id}
      accountName={account.name}
      contacts={firstCallContacts}
      hasFreshBrief={isBriefFreshNow(firstCall.brief)}
      defaultContactId={preselectedContactId}
    />
  ) : null;
  // La pestaña «Agentes» cuenta también lo que el Agente 3 investigó y preparó.
  const agent3RunsCount = buildFirstCallEvents(firstCall.brief, firstCall.packs).filter((e) => e.kind === 'run').length;
  const activePacks = currentPacks(firstCall.packs).length;

  const tabs: UrlTab[] = [
    { id: 'resumen', label: 'Resumen' },
    { id: 'contactos', label: 'Contactos', count: contacts.length },
    { id: FIRST_CALL_TAB_ID, label: 'Primer contacto', count: activePacks },
    { id: 'actividad', label: 'Actividad' },
    { id: 'agentes', label: 'Rumbo', count: contactEnrichmentRuns.length + agent3RunsCount },
  ];

  return (
    <div className="space-y-6">
      <PageHeader
        className="pb-0"
        title={account.name}
        description={account.legal_name ?? undefined}
        backHref="/accounts"
        // Bryan 01-12 — vuelve a la lista con sus filtros, página y scroll si se vino de ella.
        backAction={<AccountPageBackLink />}
        breadcrumbs={
          <Breadcrumbs items={[{ label: 'Empresas', href: '/accounts' }, account.name]} />
        }
        meta={
          <>
            <StatusBadge
              status={PIPELINE_STATUS_TYPE[account.pipeline_status]}
              label={PIPELINE_STATUS_LABELS[account.pipeline_status]}
            />
            {isRolledBack && <StatusBadge status="warning" label="No operativa" />}
            {/* «Ver en HubSpot» junto al nombre y el estado (Bryan 01-12), también en archivadas. */}
            <ViewCompanyInHubSpotButton hubspotCompanyId={hubspotCompanyId} />
          </>
        }
        // Bryan 01-12 — el mismo orden que la ficha: «⋯» · Preparar primer contacto (principal) ·
        // Buscar contactos (secundaria). Sin el Agente 3, buscar es la principal.
        actions={
          <>
            <AccountDetailActions
              accountId={account.id}
              users={users}
              archived={Boolean(account.archived_at)}
              canEdit={account.can_edit === true}
              // Ficha de empresa (02-12): «Agregar» del aviso de una búsqueda llega con `?editar=`.
              initialEditField={parseAccountEditParam(editar)}
            />
            {firstCallLauncher}
            <AccountEnrichContactsButton
              variant={firstCallLauncher ? 'outline' : 'default'}
              preloadedCompany={{
                name: account.name,
                domain: account.domain,
                country: account.country,
                countryCode: account.country_code,
                sellupAccountId: account.id,
                hubspotCompanyId: account.hubspot_company_id,
              }}
              disabled={account.pipeline_status === 'archived'}
            />
          </>
        }
      />

      {/* Rumbo terminó de buscar contactos de esta empresa, o pidió «Revisar en empresa». */}
      <AccountPageRumboSync accountId={account.id} />

      <AccountOwnerHubSpotNotice ownerId={account.owner_id ?? null} metadata={safeMetadata} />

      {isRolledBack && (
        <RollbackBanner
          metadata={safeMetadata}
          hubspotCompanyId={account.hubspot_company_id}
        />
      )}

      <HubSpotCompanyMatchReviewBanner
        accountId={account.id}
        pendingMatch={
          pendingHubSpotMatch
            ? {
                hubspotCompanyId: pendingHubSpotMatch.hubspotCompanyId,
                name: pendingHubSpotMatch.name,
                domain: pendingHubSpotMatch.domain,
                matchMethod: pendingHubSpotMatch.matchMethod,
                confidence: pendingHubSpotMatch.confidence,
                reason: pendingHubSpotMatch.reason,
              }
            : null
        }
      />

      {/* Lo esencial de la empresa, de un vistazo y antes de las pestañas. */}
      <SurfaceCard className="p-5">
        <DetailList columns={4} aria-label="Datos clave">
          <DetailItem icon={User} label="Responsable" emptyLabel="Sin asignar">
            {ownerName}
          </DetailItem>
          <DetailItem icon={Briefcase} label="Industria">
            {account.industry}
          </DetailItem>
          <DetailItem icon={MapPin} label="Ubicación">
            {location}
          </DetailItem>
          <DetailItem icon={Users} label="Contactos" emptyLabel="Sin contactos todavía">
            {contactsSummary.total > 0 && (
              <span className="tabular-nums">
                {contactsSummary.total}
                {contactsSummary.decision_makers > 0 && (
                  <span className="text-muted-foreground">
                    {' '}· {contactsSummary.decision_makers}{' '}
                    {contactsSummary.decision_makers === 1 ? 'decisor' : 'decisores'}
                  </span>
                )}
              </span>
            )}
          </DetailItem>
        </DetailList>
      </SurfaceCard>

      <UrlTabs
        ariaLabel="Secciones de la empresa"
        tabs={tabs}
        initialTab={normalizeAccountTab(typeof tab === 'string' ? tab : undefined)}
      >
        {/* ── Resumen ─────────────────────────────────────────── */}
        <TabsContent value="resumen">
          <div className="grid gap-4 lg:grid-cols-2">
            <SurfaceCard>
              <SurfaceCardHeader title="Datos de la empresa" />
              <DetailList>
                {account.website && (
                  <DetailItem icon={Globe} label="Sitio web">
                    <a
                      href={account.website}
                      target="_blank"
                      rel="noopener noreferrer"
                      className={LINK_CLASSES}
                    >
                      {account.domain ?? account.website}
                    </a>
                  </DetailItem>
                )}
                {account.linkedin_url && (
                  <DetailItem icon={Link2} label="LinkedIn">
                    <a
                      href={account.linkedin_url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className={`break-all ${LINK_CLASSES}`}
                    >
                      {account.linkedin_url.replace(/^https?:\/\/(www\.)?/i, '')}
                    </a>
                  </DetailItem>
                )}
                <DetailItem icon={MapPin} label="Ubicación">
                  {location}
                </DetailItem>
                <DetailItem icon={Briefcase} label="Industria">
                  {account.industry}
                </DetailItem>
                <DetailItem icon={Users} label="Tamaño">
                  {account.company_size}
                </DetailItem>
                {account.tax_identifier && (
                  <DetailItem icon={Hash} label={account.tax_identifier_type ?? 'ID fiscal'}>
                    <span className="tabular-nums">{account.tax_identifier}</span>
                  </DetailItem>
                )}
              </DetailList>
            </SurfaceCard>

            <SurfaceCard>
              <SurfaceCardHeader title="Seguimiento" />
              <DetailList>
                <DetailItem icon={User} label="Responsable" emptyLabel="Sin asignar">
                  {ownerName}
                </DetailItem>
                <DetailItem icon={Globe} label="HubSpot">
                  <StatusBadge status={hubspot.status} label={hubspot.label} />
                  {account.hubspot_company_id && (
                    <p className="mt-1 text-xs tabular-nums text-muted-foreground">
                      Ficha n.º {account.hubspot_company_id}
                    </p>
                  )}
                </DetailItem>
                <DetailItem icon={Tag} label="Cómo llegó">
                  <Badge variant="outline">
                    {SOURCE_LABELS[account.source as AccountSource]}
                  </Badge>
                </DetailItem>
                <DetailItem icon={Calendar} label="Creada">
                  {formatShortDate(account.created_at)}
                </DetailItem>
              </DetailList>

              <section className="mt-4 border-t border-border/60 pt-4">
                <Heading level={6} as="h3" weight="medium" className="mb-1 text-xs leading-normal text-muted-foreground">
                  Notas
                </Heading>
                {account.notes ? (
                  <p className="whitespace-pre-line text-sm leading-relaxed text-foreground">{account.notes}</p>
                ) : (
                  <p className="text-sm text-text-muted">
                    Sin notas. Añádelas con «Editar empresa», en el menú de acciones.
                  </p>
                )}
              </section>
            </SurfaceCard>
          </div>
          {/* Todos sus datos de HubSpot, plegados (la pestaña ya no cabía, dueña 17-11) */}
          {hubspotCompanyId && (
            <div className="mt-4">
              <AccountHubSpotData hubspotCompanyId={hubspotCompanyId} />
            </div>
          )}
        </TabsContent>

        {/* ── Contactos ────────────────────────────────────────── */}
        <TabsContent value="contactos">
          {/* AGENT2A-CONTACT-PAGE-ACTIONS — el nombre del contacto abre su panel lateral. */}
          {/* Orden fijo (Bryan 25-11): Contactos → resumen → otras fuentes → HubSpot → otros dominios al final. */}
          <AccountContactsTabClient
            accountId={account.id}
            contacts={contacts}
            summary={contactsSummary}
            hasHubSpotCompany={!!hubspotCompanyId}
            archived={isArchived}
          />
          {hubspotCompanyId && (
            <div className="mt-4">
              <AccountHubSpotContacts accountId={account.id} hubspotCompanyId={hubspotCompanyId} archived={isArchived} />
            </div>
          )}
          {/* Propuesta 01-12 — «Posibles contactos con otros dominios», última sección. */}
          <div className="mt-4">
            <AccountOtherDomainContactsClient accountId={account.id} />
          </div>
        </TabsContent>

        {/* ── Primer contacto (Agente 3): investigación y preparaciones ── */}
        <TabsContent value={FIRST_CALL_TAB_ID}>
          <FirstCallTab
            accountId={account.id}
            accountName={account.name}
            state={firstCall}
            contacts={firstCallContacts}
            archived={isArchived}
            defaultContactId={preselectedContactId}
            canMoveToReady={account.pipeline_status !== 'ready_for_outreach'}
            countryCode={account.country_code}
          />
        </TabsContent>

        {/* ── Actividad ────────────────────────────────────────── */}
        <TabsContent value="actividad">
          <SurfaceCard>
            <SurfaceCardHeader
              title="Historial"
              description="Quién cambió qué en esta empresa, de lo más reciente a lo más antiguo."
            />
            {auditLog.length === 0 ? (
              <EmptyState
                variant="plain"
                icon={Activity}
                title="Aún no hay cambios registrados"
                description="Cuando alguien cambie el estado, el responsable o los datos de la empresa, quedará anotado aquí."
              />
            ) : (
              <Timeline>
                {auditLog.map((entry) => {
                  const presentation = AUDIT_PRESENTATION[entry.action_type] ?? FALLBACK_AUDIT;
                  const Icon = presentation.icon;
                  return (
                    <TimelineItem
                      key={entry.id}
                      icon={<Icon />}
                      tone={presentation.tone}
                      title={presentation.title}
                      time={formatDate(entry.created_at)}
                      description={
                        entry.actor
                          ? `Por ${entry.actor.full_name ?? entry.actor.email}`
                          : undefined
                      }
                    />
                  );
                })}
              </Timeline>
            )}
          </SurfaceCard>
          {hubspotCompanyId && (
            <div className="mt-4">
              <AccountHubSpotActivity hubspotCompanyId={hubspotCompanyId} />
            </div>
          )}
          <div className="mt-4">
            <FirstCallActivity state={firstCall} kind="events" />
          </div>
        </TabsContent>

        {/* ── Agentes ──────────────────────────────────────────── */}
        <TabsContent value="agentes" className="space-y-4">
          <AccountAgentsRunHistory runs={contactEnrichmentRuns} />
          <FirstCallActivity state={firstCall} kind="runs" />
        </TabsContent>


      </UrlTabs>
    </div>
  );
}
