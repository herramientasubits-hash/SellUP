import { AccountSalesStatusChip } from '@/components/accounts/sales-status/account-sales-status-chip';
import { AccountOwnerHubSpotNotice } from '@/components/accounts/account-owner-hubspot-notice';
import { AccountLlamatonNotice } from '@/components/accounts/account-llamaton-notice';
import { readLlamatonPreviousOwner } from '@/modules/llamaton/llamaton-account-notice';
import { formatInAppZone } from '@/lib/format-date';
import { notFound } from 'next/navigation';
import {
  Building2,
  Activity,
  Globe,
  Tag,
  Calendar,
  User,
  Briefcase,
} from "@/icons";
import { PageHeader } from '@/components/shared/page-header';
import { SurfaceCard, SurfaceCardHeader } from '@/components/shared/surface-card';
import { DetailItem, DetailList } from '@/components/shared/detail-list';
import { Badge } from '@/components/ui/badge';
import { EmptyState } from '@/components/ui/empty-state';
import { Breadcrumbs } from '@/components/navigation/breadcrumbs';
import type { UrlTab } from '@/components/navigation/url-tabs';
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
import { AccountRumboActions } from '@/components/accounts/account-rumbo-actions';
import { AccountPageBackLink, AccountPageRumboSync } from '@/components/accounts/account-page-rumbo-sync';
import { ViewCompanyInHubSpotButton } from '@/components/hubspot/view-in-hubspot-button';
import { RollbackBanner } from '@/components/accounts/rollback-banner';
import { readPendingHubSpotMatch } from '@/modules/accounts/hubspot-company-resolution-state';
import { HubSpotCompanyMatchReviewBanner } from '@/components/accounts/hubspot-company-match-review-banner';
import { resolveHubSpotPresentation } from '@/modules/accounts/hubspot-company-sync-presentation';
import { getFirstCallState } from '@/modules/speech/actions';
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
// Propuesta 03-12: las mismas piezas que la ficha lateral.
import { AccountCommentsProvider } from '@/components/accounts/account-profile/account-comments-context';
import { AccountKeyFacts } from '@/components/accounts/account-profile/account-key-facts';
import { AccountCompanyDataCard } from '@/components/accounts/account-profile/account-company-data-card';
import { AccountPageNotesCard } from '@/components/accounts/account-profile/account-notes-card';
import { AccountPageRecentActivity } from '@/components/accounts/account-profile/account-recent-activity';
import { AccountLegalValidation } from '@/components/accounts/account-profile/account-legal-validation';
import { AccountPageTabs } from '@/components/accounts/account-profile/account-page-tabs';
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
  account_sales_status_changed: { title: 'Cambio de estado comercial', icon: Tag, tone: 'primary' },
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
  // LLAMATON-2 (decisión 5): lo que dejó quien la tenía antes del llamatón va marcado «De X».
  const llamatonPreviousOwner = readLlamatonPreviousOwner(safeMetadata);

  const isArchived = account.pipeline_status === 'archived';
  const hubspotCompanyId = /^\d{1,20}$/.test(account.hubspot_company_id ?? '') ? account.hubspot_company_id : null;
  const firstCallContacts = toFirstCallContactOptions(contacts);
  const firstCallEnabled = firstCall.enabled && !isArchived;
  // Desde la ficha de un contacto («Preparar primer contacto») llega ya elegido.
  const preselectedContactId =
    typeof contacto === 'string' && firstCallContacts.some((c) => c.id === contacto) ? contacto : null;
  // La pestaña «Agentes» cuenta también lo que el Agente 3 investigó y preparó.
  const agent3RunsCount = buildFirstCallEvents(firstCall.brief, firstCall.packs).filter((e) => e.kind === 'run').length;
  const activePacks = currentPacks(firstCall.packs).length;

  const tabs: UrlTab[] = [
    { id: 'resumen', label: 'Resumen' },
    { id: 'contactos', label: 'Contactos', count: contacts.length },
    { id: FIRST_CALL_TAB_ID, label: 'Primer contacto', count: activePacks },
    { id: 'actividad', label: 'Actividad' },
    { id: 'agentes', label: 'Rumbo', count: contactEnrichmentRuns.length + agent3RunsCount },
    // Propuesta 03-12: como en la ficha. «Comentarios» y «Árbol» los agrega `AccountPageTabs`
    // («Árbol» sólo si hay empresas relacionadas, dueña 04-12).
  ];

  return (
    <AccountCommentsProvider accountId={account.id}>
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
              {/* Propuesta 03-12: el estado comercial, con clic para cambiarlo o mover a una vista tuya. */}
              {!account.archived_at ? <AccountSalesStatusChip accountId={account.id} accountName={account.name} /> : null}
              <AccountDetailActions
                accountId={account.id}
                users={users}
                archived={Boolean(account.archived_at)}
                canEdit={account.can_edit === true}
                // Ficha de empresa (02-12): «Agregar» del aviso de una búsqueda llega con `?editar=`.
                initialEditField={parseAccountEditParam(editar)}
              />
              {/* Feedback 04-12: un solo «Buscar con Rumbo IA» con contactos, primer contacto,
                  árbol, competidores y proveedores, y el estado de lo que corre. */}
              <AccountRumboActions
                company={{
                  name: account.name,
                  domain: account.domain,
                  country: account.country,
                  countryCode: account.country_code,
                  sellupAccountId: account.id,
                  hubspotCompanyId: account.hubspot_company_id,
                }}
                archived={isArchived}
                firstCallEnabled={firstCallEnabled}
                contacts={firstCallContacts}
                hasFreshBrief={isBriefFreshNow(firstCall.brief)}
                defaultContactId={preselectedContactId}
              />
            </>
          }
        />

        {/* Rumbo terminó de buscar contactos de esta empresa, o pidió «Revisar en empresa». */}
        <AccountPageRumboSync accountId={account.id} />

        <AccountOwnerHubSpotNotice ownerId={account.owner_id ?? null} metadata={safeMetadata} />
        <AccountLlamatonNotice metadata={safeMetadata} />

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

        {/* Lo esencial de la empresa, de un vistazo y antes de las pestañas (pieza compartida con la ficha). */}
        <AccountKeyFacts
          account={account}
          contactsCount={contactsSummary.total}
          decisionMakers={contactsSummary.decision_makers}
          columns={3}
          className="p-5"
        />

        <AccountPageTabs
          accountId={account.id}
          company={{ name: account.name, domain: account.domain, countryCode: account.country_code }}
          tabs={tabs}
          initialTab={normalizeAccountTab(typeof tab === 'string' ? tab : undefined)}
        >
          {/* ── Resumen ─────────────────────────────────────────── */}
          <TabsContent value="resumen" className="space-y-4">
            <AccountLegalValidation countryCode={account.country_code} metadata={safeMetadata} />
            <div className="grid gap-4 lg:grid-cols-2">
              {/* Industria · Tamaño · ID fiscal; Fuente, HubSpot y Creada van en «Seguimiento». */}
              <AccountCompanyDataCard account={account} surface="page" showTracking={false} />

              <SurfaceCard>
                <SurfaceCardHeader title="Seguimiento" />
                {/* Sin Responsable: ya está en la franja de arriba. */}
                <DetailList>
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
              </SurfaceCard>
            </div>
            <AccountPageNotesCard accountId={account.id} notes={account.notes} canEdit={account.can_edit === true} />
            <AccountPageRecentActivity auditLog={auditLog} hubspotCompanyId={hubspotCompanyId} />
            {/* Todos sus datos de HubSpot, plegados (la pestaña ya no cabía, dueña 17-11) */}
            {hubspotCompanyId && <AccountHubSpotData hubspotCompanyId={hubspotCompanyId} />}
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
              previousOwner={llamatonPreviousOwner}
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
              previousOwner={llamatonPreviousOwner}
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

        </AccountPageTabs>
      </div>
    </AccountCommentsProvider>
  );
}
