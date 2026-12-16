'use client';

import { formatInAppZone } from '@/lib/format-date';
import * as React from 'react';
import { useExclusivePanel } from '@/lib/exclusive-panels';
import {
  Building2,
  Users,
  Activity,
  Tag,
  User,
  Briefcase,
  GitBranch,
  PhoneCall,
  Rumbo,
  MessageSquare,
  PackageOpen,
  Target,
} from "@/icons";
import { DrawerShell } from '@/components/shared/drawer-shell';
import type { ComponentProps } from 'react';
import { Badge } from '@/components/ui/badge';
import { EmptyState } from '@/components/ui/empty-state';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Button } from '@/components/ui/button';
import { DrawerSection } from '@/components/shared/drawer-section';
import { Timeline, TimelineItem } from '@/components/data-display';
import { getAccountById, getAccountAudit, getActiveUsers, refreshAccountFromHubSpot } from '@/modules/accounts/actions';
import { getContactsByAccount, getContactsSummary } from '@/modules/contacts/actions';
import { getContactEnrichmentRunsByAccountId } from '@/modules/contact-enrichment/account-run-history-actions';
import { AccountAgentsRunHistory } from '@/components/contact-enrichment/account-agents-run-history';
import { CorporateTreeTabContent, useCorporateTreeTab } from '@/components/prospect-batches/corporate-tree/candidate-corporate-tree-tab';
import { TreeBackButton, useTreeCompanyNav, type TreeBackTo } from '@/components/prospect-batches/corporate-tree/tree-company-nav';
import type { TreeCompanyOpenRequest } from '@/modules/prospect-batches/corporate-tree/tree-company-view';
import { useAccountCorporateTreeSearch } from '@/components/prospect-batches/corporate-tree/account-corporate-tree-search';
import {
  CompanySearchesTabContent,
  useCompanyRelatedSearches,
  type CompanySearchesState,
} from '@/components/prospect-batches/rumbo-bulk/company-searches-tab';
import type { AccountContactEnrichmentRun } from '@/modules/contact-enrichment/account-run-history-types';
import {
  PIPELINE_STATUS_LABELS,
  AUDIT_ACTION_LABELS,
  type PipelineStatus,
  type AccountAuditAction,
  type AccountWithOwner,
  type AccountAuditEntry,
  type InternalUserOption,
} from '@/modules/accounts/types';
import type { Contact, ContactsSummary } from '@/modules/contacts/types';
import { AccountDetailActions } from './account-detail-actions';
import { AccountSalesStatusChip } from './sales-status/account-sales-status-chip';
import { AccountOwnerHubSpotNotice } from './account-owner-hubspot-notice';
import { AccountRumboActions } from './account-rumbo-actions';
import type { ContactEnrichmentInitialCompany } from '@/components/contact-enrichment/contact-enrichment-drawer';
import { ContactsTab } from '@/components/contacts/contacts-tab';
import { ContactDetailSheet } from '@/components/contacts/contact-detail-sheet';
import { getFirstCallState, type FirstCallState } from '@/modules/speech/actions';
import { FIRST_CONTACT_RUN_SETTLED_EVENT } from '@/modules/speech/first-contact-runs-client';
import { FirstCallTab, hasFreshBrief, toFirstCallContactOptions } from '@/components/first-call/first-call-tab';
import type { FirstContactLaunchRequest } from '@/components/first-call/first-call-launcher';
import { FIRST_CALL_TAB_ID, normalizeAccountTab } from '@/modules/speech/first-call-links';
import { FirstCallActivity } from '@/components/first-call/first-call-activity';
import { hubspotCompanyUrl } from '@/components/contact-enrichment/hubspot-company-url';
import {
  HubSpotActivitySection,
  useHubSpotActivity,
} from '@/components/hubspot/hubspot-activity';
import { useHubSpotPortalId } from '@/components/hubspot/use-hubspot-portal-id';
import { ViewCompanyInHubSpotButton } from '@/components/hubspot/view-in-hubspot-button';
import { drawerBesideAgentProps, shouldKeepDrawerBesideAgent } from '@/components/ai/agent-panel-companion';
import { CONTACT_SEARCH_SETTLED_EVENT } from '@/modules/contact-enrichment/contact-search-runs-client';
import { ACCOUNT_CONTACTS_TAB_ID, onAccountReviewContacts } from '@/modules/accounts/account-contacts-review-link';
import { AccountOtherSourcesContacts } from './account-other-sources-contacts-section';
import { AccountHubSpotContactsReview } from './account-hubspot-contacts-review';
import { AccountOtherDomainContacts } from './account-other-domain-contacts-section';
import { HubSpotPropertiesDisclosure } from '@/components/hubspot/hubspot-properties-section';
// Comentarios y alertas (168): los de la empresa y los de sus contactos, en un solo hilo.
import { useRecordComments } from '@/components/record-comments/use-record-comments';
import {
  RecordCommentsPanel,
  type CommentComposerPreset,
} from '@/components/record-comments/record-comments-panel';
import { FieldCommentMarker } from '@/components/record-comments/field-comment-marker';
// Propuesta 03-12: piezas compartidas con la página de la empresa.
import { AccountKeyFacts } from './account-profile/account-key-facts';
import { AccountCompanyDataCard } from './account-profile/account-company-data-card';
import { AccountNotesCard } from './account-profile/account-notes-card';
import { AccountRecentActivity } from './account-profile/account-recent-activity';
import { AccountLegalValidation } from './account-profile/account-legal-validation';
import { useAccountNotesLeaveGuard } from './account-profile/account-notes-unsaved';
import type { RecordCommentFieldKey } from '@/modules/record-comments/types';

type BadgeVariant = NonNullable<ComponentProps<typeof Badge>['variant']>;

const STATUS_VARIANT: Record<PipelineStatus, BadgeVariant> = {
  new: 'neutral',
  ready_for_research: 'brand',
  research_in_progress: 'warning',
  ready_for_outreach: 'positive',
  archived: 'neutral',
};

const AUDIT_ICONS: Partial<Record<AccountAuditAction, React.ComponentType<{ className?: string }>>> = {
  account_created: Building2,
  account_updated: Briefcase,
  account_status_changed: Tag,
  account_archived: Building2,
  account_owner_changed: User,
  account_sales_status_changed: Tag,
};

function formatDate(iso: string) {
  return formatInAppZone(iso, {
    day: '2-digit',
    month: 'long',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }, 'es-CO');
}

interface AccountDetailSheetProps {
  accountId: string | null;
  open: boolean;
  onClose: () => void;
  /**
   * When provided, clicking "Buscar contactos con Rumbo IA" inside the sheet delegates
   * the open action to the parent instead of opening a nested drawer. Bryan 01-12: la ficha
   * ya no se cierra; Rumbo se abre a su lado (`agentPanelOpen`).
   */
  onRequestEnrich?: (company: ContactEnrichmentInitialCompany) => void;
  /** Abre el Agente 3 fuera del panel, al lado de la ficha (Bryan 01-12: la ficha sigue abierta). */
  onRequestFirstContact?: (request: FirstContactLaunchRequest) => void;
  /**
   * Bryan 01-12 — el panel de Rumbo está abierto a la derecha: la ficha se corre a la izquierda,
   * deja de ser modal (se usan las dos a la vez) y no se cierra por lo que pase en el panel.
   */
  agentPanelOpen?: boolean;
  /** Pestaña con la que se abre el panel (p. ej. «primer-contacto» desde el menú de la fila). */
  initialTab?: string;
  /** Propuesta 09-12 (árbol → ficha) — «← Volver a [empresa anterior]» si se abrió desde un árbol. */
  backTo?: TreeBackTo | null;
}

interface SheetData {
  account: AccountWithOwner;
  auditLog: AccountAuditEntry[];
  contacts: Contact[];
  contactsSummary: ContactsSummary;
  users: InternalUserOption[];
  contactEnrichmentRuns: AccountContactEnrichmentRun[];
  /** Agente 3: investigación y preparaciones del primer contacto (apagado si la bandera lo está). */
  firstCall: FirstCallState;
  /** ¿La investigación sigue vigente? Se calcula al cargar, no al pintar. */
  freshBrief: boolean;
}

/** «Competidores (2)»: cuántas búsquedas tiene. */
function companySearchesTabLabel(label: string, state: CompanySearchesState): string {
  return state.kind === 'ready' && state.searches.length > 0 ? `${label} (${state.searches.length})` : label;
}

/** «Proveedores» sólo con la búsqueda de proveedores encendida (la misma bandera de hoy). */
function suppliersTabVisible(state: CompanySearchesState): boolean {
  return state.kind === 'ready' && state.suppliersEnabled;
}

/** Pestaña «Comentarios» (sólo existe con la migración 168 aplicada). */
const COMMENTS_TAB_ID = 'comentarios';

/** Si el Agente 3 no se puede leer (p. ej. migración sin aplicar), el panel sigue sirviendo. */
const FIRST_CALL_UNAVAILABLE: FirstCallState = { enabled: false, brief: null, packs: [] };

export function AccountDetailSheet({
  accountId,
  open,
  onClose,
  onRequestEnrich,
  onRequestFirstContact,
  initialTab = 'resumen',
  agentPanelOpen = false,
  backTo = null,
}: AccountDetailSheetProps) {
  // Un solo panel abierto: si se abre un panel de IA, esta ficha se cierra. Bryan 01-12: salvo
  // Rumbo abierto desde la lista de empresas (`agent-side`), que convive con ella.
  useExclusivePanel('detail', open, onClose);
  const [data, setData] = React.useState<SheetData | null>(null);
  const [loading, setLoading] = React.useState(false);
  // Antes, si la empresa no se podía leer, el panel se quedaba girando para
  // siempre. Ahora lo dice y ofrece reintentar.
  const [loadFailed, setLoadFailed] = React.useState(false);
  const [contactSheetId, setContactSheetId] = React.useState<string | null>(null);
  const [contactSheetOpen, setContactSheetOpen] = React.useState(false);
  const [tab, setTab] = React.useState(normalizeAccountTab(initialTab) ?? 'resumen');
  // Propuesta 03-12: con notas sin guardar, cambiar de pestaña o cerrar la ficha pregunta antes.
  const { guard: guardNotes, dialog: notesDialog } = useAccountNotesLeaveGuard();
  const changeTab = React.useCallback(
    (next: string) => guardNotes(() => setTab(next)),
    [guardNotes],
  );
  // Comentarios: complementarios. Sin la 168 aplicada, `available` es falso y
  // el panel queda como antes.
  const comments = useRecordComments('account', open ? accountId : null);
  // «Árbol»: búsquedas en árbol y asociadas en HubSpot. Propuesta 08-12: la pestaña sale siempre
  // y trae «Buscar árbol» (Rumbo se abre al lado, ya buscando; la ficha no se cierra).
  const corporateTree = useCorporateTreeTab({ accountId: open ? accountId : null });
  // Propuesta 09-12 — el nombre de una empresa del árbol abre su ficha encima, con «Volver».
  const treeNav = useTreeCompanyNav();
  const reloadTree = corporateTree.reload;
  const accountName = data?.account.name ?? '';
  const openTreeCompany = React.useMemo(
    () =>
      treeNav
        ? (request: TreeCompanyOpenRequest) => treeNav.open(request, { fromName: accountName || 'la empresa', onClosed: reloadTree })
        : null,
    [treeNav, accountName, reloadTree],
  );
  const treeAccount = data?.account ?? null;
  const treeRoot = React.useMemo(
    () =>
      treeAccount
        ? {
            name: treeAccount.name,
            website: treeAccount.domain ?? undefined,
            countryCode: treeAccount.country_code ?? undefined,
            accountId: treeAccount.id,
          }
        : null,
    [treeAccount],
  );
  const treeSearch = useAccountCorporateTreeSearch({ root: treeRoot, reload: corporateTree.reload, besideDetail: true });
  // Propuesta 15-12 (sección 9) — «Competidores» y «Proveedores», junto a «Árbol».
  const competitorSearches = useCompanyRelatedSearches({ accountId: open ? accountId : null, mode: 'competitors' });
  const supplierSearches = useCompanyRelatedSearches({ accountId: open ? accountId : null, mode: 'suppliers' });
  const rumboCompany = React.useMemo(
    () =>
      treeAccount
        ? { name: treeAccount.name, domain: treeAccount.domain ?? null, countryCode: treeAccount.country_code ?? null, accountId: treeAccount.id }
        : null,
    [treeAccount],
  );
  const besideAgent = agentPanelOpen || treeSearch.panelOpen;
  const [commentPreset, setCommentPreset] = React.useState<CommentComposerPreset | null>(null);
  const openComments = React.useCallback(
    (fieldKey: RecordCommentFieldKey, fieldValue?: string | null) => {
      guardNotes(() => {
        setCommentPreset({ fieldKey, fieldValue: fieldValue ?? null, nonce: Date.now() });
        setTab(COMMENTS_TAB_ID);
      });
    },
    [guardNotes],
  );
  const openAlertCount = comments.comments.filter((c) => c.kind === 'alert' && !c.resolvedAt).length;
  const marker = (fieldKey: RecordCommentFieldKey) =>
    comments.available ? (
      <FieldCommentMarker comments={comments.comments} fieldKey={fieldKey} onOpen={openComments} />
    ) : null;
  // Otra empresa en el mismo panel abierto (p. ej. terminó la preparación de otra): empieza
  // en la pestaña pedida, no en la que tenía la anterior (ajuste durante el render).
  const [shownAccountId, setShownAccountId] = React.useState(accountId);
  if (accountId !== shownAccountId) {
    setShownAccountId(accountId);
    setTab(normalizeAccountTab(initialTab) ?? 'resumen');
  }

  const loadData = React.useCallback(async (id: string) => {
    setLoading(true);
    setLoadFailed(false);
    try {
      const account = await getAccountById(id);
      if (!account) {
        // Pudo pasar a otra persona mientras estaba abierta: no se dejan los datos viejos.
        setData(null);
        setLoadFailed(true);
        return;
      }
      const [auditLog, contacts, contactsSummary, users, contactEnrichmentRuns, firstCall] = await Promise.all([
        getAccountAudit(id),
        getContactsByAccount(id),
        getContactsSummary(id),
        getActiveUsers(),
        getContactEnrichmentRunsByAccountId(id),
        getFirstCallState(id).catch(() => FIRST_CALL_UNAVAILABLE),
      ]);
      setData({
        account,
        auditLog,
        contacts,
        contactsSummary,
        users,
        contactEnrichmentRuns,
        firstCall,
        freshBrief: hasFreshBrief(firstCall),
      });
    } catch {
      setLoadFailed(true);
    } finally {
      setLoading(false);
    }
  }, []);

  React.useEffect(() => {
    if (open && accountId) {
      let cancelled = false;
      (async () => {
        await loadData(accountId);
        if (cancelled) return;
        // Bryan 02-12: lo que HubSpot tiene y SellUp no (p. ej. la Macro industria) se completa
        // al abrir la ficha; si llenó algo, se relee.
        const filled = await refreshAccountFromHubSpot(accountId).catch(() => false);
        if (filled && !cancelled) await loadData(accountId);
      })();
      return () => { cancelled = true; };
    } else if (!open) {
      queueMicrotask(() => {
        setData(null);
        setLoadFailed(false);
        setTab(normalizeAccountTab(initialTab) ?? 'resumen');
      });
    }
  }, [open, accountId, loadData, initialTab]);

  /** Tras preparar o cambiar una preparación: recarga el panel y lleva a «Primer contacto». */
  function afterFirstCall(id: string, goToTab: boolean) {
    void loadData(id);
    if (goToTab) setTab(FIRST_CALL_TAB_ID);
  }

  function openContactDetail(cId: string) {
    setContactSheetId(cId);
    setContactSheetOpen(true);
  }

  // Una preparación que terminó con el panel cerrado: si es de esta empresa, recarga.
  React.useEffect(() => {
    const onSettled = (event: Event) => {
      const settledId = (event as CustomEvent<{ accountId: string }>).detail?.accountId;
      if (open && accountId && settledId === accountId) {
        void loadData(accountId);
        // Terminó la de esta empresa: se ve el resultado (dueña 19-10).
        setTab(FIRST_CALL_TAB_ID);
      }
    };
    window.addEventListener(FIRST_CONTACT_RUN_SETTLED_EVENT, onSettled);
    return () => window.removeEventListener(FIRST_CONTACT_RUN_SETTLED_EVENT, onSettled);
  }, [open, accountId, loadData]);

  // Bryan 01-12 — terminó una búsqueda de contactos de esta empresa: se relee la ficha (el
  // contador de Contactos). «Contactos de otras fuentes» se relee solo con el mismo aviso.
  React.useEffect(() => {
    if (!open || !accountId) return;
    const onSettled = (event: Event) => {
      const settledId = (event as CustomEvent<{ accountId?: string | null }>).detail?.accountId;
      if (settledId === accountId) void loadData(accountId);
    };
    window.addEventListener(CONTACT_SEARCH_SETTLED_EVENT, onSettled);
    return () => window.removeEventListener(CONTACT_SEARCH_SETTLED_EVENT, onSettled);
  }, [open, accountId, loadData]);

  // Bryan 01-12 — «Revisar en empresa» de Rumbo con esta ficha abierta: a la pestaña Contactos.
  React.useEffect(() => {
    if (!open || !accountId) return;
    return onAccountReviewContacts(accountId, () => setTab(ACCOUNT_CONTACTS_TAB_ID));
  }, [open, accountId]);

  // HubSpot (dueña 17-11): la actividad de la empresa en HubSpot (Resumen y Actividad) y
  // sus contactos de HubSpot que aún no están en SellUp (pestaña Contactos, al abrirla).
  const hubspotCompanyId = open && data?.account.id === accountId ? data?.account.hubspot_company_id ?? null : null;
  const hubspotActivity = useHubSpotActivity('company', hubspotCompanyId);
  // HUBSPOT-RECORD-LINKS — portal para los enlaces a HubSpot de esta ficha.
  const hubspotPortalId = useHubSpotPortalId();

  // Con el Agente 3 disponible, preparar el contacto es la acción principal del pie.
  const firstCallOffered = !!data && data.firstCall.enabled && data.account.pipeline_status !== 'archived';

  // Ficha de empresa (02-12): editar sólo si es suya, de su equipo o es admin. El lápiz y los
  // «Agregar» piden el editor al menú de acciones del pie (que es quien lo abre).
  const canEdit = data?.account.can_edit === true;

  return (
    <>
      <DrawerShell
        open={open}
        onOpenChange={(v, details) => {
          if (v) return;
          // Bryan 01-12 — con Rumbo al lado, escribir o hacer clic en él no cierra la ficha.
          if (shouldKeepDrawerBesideAgent(besideAgent, details?.reason, details?.event?.target)) {
            details?.cancel?.();
            return;
          }
          guardNotes(onClose);
        }}
        {...drawerBesideAgentProps(besideAgent)}
        side="right"
        className="w-full sm:w-[58vw] sm:min-w-[660px] sm:!max-w-[900px]"
        icon={<Building2 className="h-4 w-4" />}
        headerActions={backTo ? <TreeBackButton backTo={backTo} /> : undefined}
        title={data ? data.account.name : loadFailed ? 'Empresa no disponible' : 'Cargando empresa…'}
        description={data ? (data.account.legal_name || undefined) : undefined}
        titleBadge={
          data ? (
            // «Ver en HubSpot» junto al nombre y el estado (Bryan 01-12), también en archivadas.
            <span className="inline-flex items-center gap-2">
              <Badge
                variant={STATUS_VARIANT[data.account.pipeline_status]}
              >
                {PIPELINE_STATUS_LABELS[data.account.pipeline_status]}
              </Badge>
              <ViewCompanyInHubSpotButton hubspotCompanyId={data.account.hubspot_company_id} />
            </span>
          ) : undefined
        }
        loading={loading && !data}
        // Pie (Bryan 01-12, igual que la página): «⋯» · Preparar primer contacto (principal) ·
        // Buscar contactos (secundaria), todo a la derecha. Sin el Agente 3, buscar es la principal.
        actions={
          data ? (
            <div className="ml-auto flex flex-wrap items-center justify-end gap-2" data-testid="account-sheet-actions">
              {!data.account.archived_at ? (
                <AccountSalesStatusChip
                  accountId={data.account.id}
                  accountName={data.account.name}
                  onChanged={() => loadData(data.account.id)}
                />
              ) : null}
              <AccountDetailActions
                accountId={data.account.id}
                users={data.users}
                onChanged={() => loadData(data.account.id)}
                onArchived={onClose}
                archived={Boolean(data.account.archived_at)}
                canEdit={canEdit}
              />
              {/* Feedback 04-12: un solo «Buscar con Rumbo IA» (contactos, primer contacto,
                  árbol, competidores, proveedores) con el estado de lo que corre. */}
              <AccountRumboActions
                company={{
                  name: data.account.name,
                  domain: data.account.domain,
                  country: data.account.country,
                  countryCode: data.account.country_code,
                  sellupAccountId: data.account.id,
                  hubspotCompanyId: data.account.hubspot_company_id,
                }}
                archived={data.account.pipeline_status === 'archived'}
                firstCallEnabled={firstCallOffered}
                contacts={toFirstCallContactOptions(data.contacts)}
                hasFreshBrief={data.freshBrief}
                prepared={data.firstCall.packs.some((p) => p.status !== 'failed' && p.status !== 'discarded')}
                onFirstCallDone={() => afterFirstCall(data.account.id, true)}
                onViewFirstCallResult={() => setTab(FIRST_CALL_TAB_ID)}
                onRequestEnrich={onRequestEnrich}
                onRequestFirstContact={onRequestFirstContact}
              />
            </div>
          ) : undefined
        }
      >
        {!data ? (
          loadFailed ? (
            <EmptyState
              variant="plain"
              icon={Building2}
              title="No pudimos cargar esta empresa"
              description="Puede que ya no exista o que no tengas acceso a ella. Si crees que es un error, inténtalo de nuevo."
              action={
                accountId ? (
                  <Button type="button" variant="outline" size="sm" onClick={() => loadData(accountId)}>
                    Reintentar
                  </Button>
                ) : undefined
              }
            />
          ) : null
        ) : (
          <div className="space-y-4">
            {/* Lo esencial, antes de las pestañas: quién la lleva, dónde está,
                cómo se llega a ella y cuánta gente conocemos dentro (pieza compartida con la página). */}
            <AccountKeyFacts account={data.account} contactsCount={data.contacts.length} marker={marker} />
            <AccountOwnerHubSpotNotice ownerId={data.account.owner_id ?? null} metadata={data.account.metadata} />

          {/* Design Refresh v3: tabs alineados con el contenido (antes mx-7 mt-4
              sumaban al px-7 del cuerpo del drawer y quedaban indentados 28px más). */}
          <Tabs value={tab} onValueChange={changeTab}>
                  <TabsList variant="segmented" className="mb-2 max-w-full overflow-x-auto">
                    <TabsTrigger value="resumen"><Building2 className="h-4 w-4" /> Resumen</TabsTrigger>
                    <TabsTrigger value="contactos"><Users className="h-4 w-4" /> Contactos</TabsTrigger>
                    <TabsTrigger value={FIRST_CALL_TAB_ID}><PhoneCall className="h-4 w-4" /> Primer contacto</TabsTrigger>
                    <TabsTrigger value="actividad"><Activity className="h-4 w-4" /> Actividad</TabsTrigger>
                    <TabsTrigger value="agentes"><Rumbo className="h-4 w-4" /> Rumbo</TabsTrigger>
                    <TabsTrigger value="asociaciones"><GitBranch className="h-4 w-4" /> Árbol</TabsTrigger>
                    <TabsTrigger value="competidores"><Target className="h-4 w-4" /> {companySearchesTabLabel('Competidores', competitorSearches.state)}</TabsTrigger>
                    {suppliersTabVisible(supplierSearches.state) && (
                      <TabsTrigger value="proveedores"><PackageOpen className="h-4 w-4" /> {companySearchesTabLabel('Proveedores', supplierSearches.state)}</TabsTrigger>
                    )}
                    {comments.available && (
                      <TabsTrigger value={COMMENTS_TAB_ID}>
                        <MessageSquare className="h-4 w-4" /> Comentarios
                        {openAlertCount > 0 && (
                          <Badge variant="warning" className="ml-1 tabular-nums">{openAlertCount}</Badge>
                        )}
                      </TabsTrigger>
                    )}
                  </TabsList>

                  {/* Resumen */}
                  <TabsContent value="resumen" className="space-y-4">
                    {/* Validación legal Perú (SUNAT y Migo) */}
                    <AccountLegalValidation
                      countryCode={data.account.country_code}
                      metadata={data.account.metadata as Record<string, unknown> | null | undefined}
                    />
                    <div className="grid gap-4 md:grid-cols-2">
                      {/* Sitio web, ubicación, responsable y contactos ya van en
                          el resumen de arriba: aquí no se repiten. */}
                      <AccountCompanyDataCard account={data.account} surface="sheet" marker={marker} />
                      <AccountNotesCard
                        accountId={data.account.id}
                        notes={data.account.notes}
                        canEdit={canEdit}
                        surface="sheet"
                        onSaved={(notes) =>
                          setData((prev) => (prev ? { ...prev, account: { ...prev.account, notes } } : prev))
                        }
                      />
                    </div>

                    {/* Actividad reciente — llena el Resumen y da contexto sin
                        cambiar de tab. Usa el mismo auditLog del tab Actividad. */}
                    <AccountRecentActivity auditLog={data.auditLog} hubspotState={hubspotActivity.state} surface="sheet" />
                    {/* Todos sus datos de HubSpot, plegados (la pestaña ya no cabía, dueña 17-11) */}
                    <HubSpotPropertiesDisclosure
                      kind="company"
                      hubspotId={hubspotCompanyId}
                      hubspotUrl={hubspotCompanyId ? hubspotCompanyUrl(hubspotCompanyId, hubspotPortalId) : null}
                    />
                  </TabsContent>

                  {/* Contactos */}
                  <TabsContent value="contactos">
                    {(() => {
                      // Orden fijo (Bryan 25-11): Contactos → resumen → otras fuentes → HubSpot
                      // → posibles contactos con otros dominios (propuesta 01-12).
                      // «Contactos en HubSpot» con revisar / aprobar / rechazar (Bryan 01-12).
                      const hubspotBlock = data.account.hubspot_company_id && (
                        <div className="mt-4">
                          <AccountHubSpotContactsReview
                            accountId={data.account.id}
                            hubspotCompanyId={data.account.hubspot_company_id}
                            archived={data.account.pipeline_status === 'archived'}
                            enabled={tab === 'contactos'}
                            onContactsChanged={() => loadData(data.account.id)}
                            onOpenContact={openContactDetail}
                          />
                        </div>
                      );
                      return (
                        <>
                          <ContactsTab
                            accountId={data.account.id}
                            contacts={data.contacts}
                            summary={data.contactsSummary}
                            onViewContact={openContactDetail}
                            onContactsChanged={() => loadData(data.account.id)}
                            hasHubSpotCompany={!!data.account.hubspot_company_id}
                          />
                          {/* Agente 1 (Bryan 25-11) — lo de Apollo, Lusha y otras fuentes que espera decisión. */}
                          <div className="mt-4">
                            <AccountOtherSourcesContacts
                              accountId={data.account.id}
                              archived={data.account.pipeline_status === 'archived'}
                              enabled={tab === 'contactos'}
                              onContactsChanged={() => loadData(data.account.id)}
                              onOpenContact={openContactDetail}
                            />
                          </div>
                          {hubspotBlock}
                          {/* Propuesta 01-12 — «Posibles contactos con otros dominios», al final. */}
                          <div className="mt-4">
                            <AccountOtherDomainContacts
                              accountId={data.account.id}
                              enabled={tab === 'contactos'}
                              onContactsChanged={() => loadData(data.account.id)}
                            />
                          </div>
                        </>
                      );
                    })()}
                  </TabsContent>

                  {/* Primer contacto (Agente 3): la investigación y las preparaciones juntas */}
                  <TabsContent value={FIRST_CALL_TAB_ID}>
                    <FirstCallTab
                      accountId={data.account.id}
                      accountName={data.account.name}
                      state={data.firstCall}
                      contacts={toFirstCallContactOptions(data.contacts)}
                      archived={Boolean(data.account.archived_at)}
                      canMoveToReady={data.account.pipeline_status !== 'ready_for_outreach'}
                      onChanged={() => afterFirstCall(data.account.id, false)}
                      onRequestFirstContact={onRequestFirstContact}
                      countryCode={data.account.country_code}
                    />
                  </TabsContent>

                  {/* Actividad */}
                  <TabsContent value="actividad">
                    <DrawerSection title="Registro de actividad" icon={Activity} hint="Cambios y eventos de auditoría de esta empresa.">
                      {data.auditLog.length === 0 ? (
                        <EmptyState
                          variant="plain"
                          icon={Activity}
                          title="Sin actividad todavía"
                          description="Los cambios de estado, de responsable y las ediciones de esta empresa aparecerán aquí."
                        />
                      ) : (
                        <Timeline>
                          {data.auditLog.map((entry) => {
                            const Icon = AUDIT_ICONS[entry.action_type] ?? Activity;
                            return (
                              <TimelineItem
                                key={entry.id}
                                icon={<Icon />}
                                title={AUDIT_ACTION_LABELS[entry.action_type]}
                                description={formatDate(entry.created_at)}
                              >
                                {entry.actor && (
                                  <p className="text-xs text-muted-foreground">
                                    por {entry.actor.full_name ?? entry.actor.email}
                                  </p>
                                )}
                              </TimelineItem>
                            );
                          })}
                        </Timeline>
                      )}
                    </DrawerSection>
                    <div className="mt-4">
                      <HubSpotActivitySection
                        state={hubspotActivity.state}
                        onRetry={hubspotActivity.retry}
                        hubspotUrl={data.account.hubspot_company_id ? hubspotCompanyUrl(data.account.hubspot_company_id, hubspotPortalId) : null}
                        notLinkedHint="Esta empresa todavía no está vinculada a HubSpot: cuando lo esté, su actividad aparecerá aquí."
                      />
                    </div>
                    <div className="mt-4">
                      <FirstCallActivity state={data.firstCall} kind="events" />
                    </div>
                  </TabsContent>

                  {/* Rumbo (el historial de los agentes; antes «Agentes») */}
                  <TabsContent value="agentes" className="space-y-4">
                    <AccountAgentsRunHistory runs={data.contactEnrichmentRuns} />
                    <FirstCallActivity state={data.firstCall} kind="runs" />
                  </TabsContent>

                  {/* AGENT1-CORPORATE-TREE-4 — su árbol: grupo, filiales y otros países. */}
                  <TabsContent value="asociaciones">
                    <CorporateTreeTabContent state={corporateTree.state} search={treeSearch.search} onOpenCompany={openTreeCompany} />
                  </TabsContent>

                  {/* Propuesta 15-12 — lo que Rumbo buscó de esta empresa, la haya buscado quien sea. */}
                  <TabsContent value="competidores">
                    <CompanySearchesTabContent mode="competitors" state={competitorSearches.state} company={rumboCompany} onOpenCompany={openTreeCompany} />
                  </TabsContent>
                  {suppliersTabVisible(supplierSearches.state) && (
                    <TabsContent value="proveedores">
                      <CompanySearchesTabContent mode="suppliers" state={supplierSearches.state} company={rumboCompany} onOpenCompany={openTreeCompany} />
                    </TabsContent>
                  )}

                  {/* Comentarios y alertas (168): de la empresa y de sus contactos */}
                  {comments.available && (
                    <TabsContent value={COMMENTS_TAB_ID}>
                      <RecordCommentsPanel target="account" state={comments} preset={commentPreset} />
                    </TabsContent>
                  )}
                </Tabs>
          </div>
        )}
      </DrawerShell>

      {notesDialog}
      {treeSearch.panel}

      {/* Nested contact detail sheet */}
      <ContactDetailSheet
        contactId={contactSheetId}
        open={contactSheetOpen}
        onClose={() => {
          setContactSheetOpen(false);
          // Lo comentado en el contacto también se ve en el hilo de la empresa.
          void comments.reload();
        }}
      />
    </>
  );
}
