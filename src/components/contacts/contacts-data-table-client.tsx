'use client';

import * as React from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { type ColumnDef } from '@tanstack/react-table';
import { toast } from 'sonner';
import { Mail, Phone, Building2, Info, Pencil, Star, RefreshCw, Archive, Crown, Target, Users, Globe, Link2, MapPin } from "@/icons";
import { RumboIcon } from '@/components/chat/chat-mark';
import { RUMBO_ACTION_LABELS } from '@/components/ai/rumbo-labels';
import { firstCallHref } from '@/modules/speech/first-call-links';
import { FirstContactPanelHost, type FirstContactTarget } from '@/components/first-call/first-contact-panel-host';
import { HubSpotContactPreviewSheet } from '@/components/hubspot/hubspot-contact-preview-sheet';
import { onHubSpotOpen, readHubSpotParam } from '@/modules/hubspot-lookup/types';
import { onOpenRecord, readOpenRecordParam } from '@/modules/global-search/open-record-link';
import { MAX_CONTACTS_PER_RUN } from '@/server/agents/first-call/types';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import {
  DataTable,
  DataTableColumnHeader,
  compareDateCells,
  presenceFilter,
  type DataTableContextMenuItem,
  type DataTableBulkAction,
  type DataTableHandle,
  type DataTableListRowState,
} from '@/components/data-table';
import { ListItem } from '@/components/data-display/list-item';
import {
  QuickFilterChips,
  QuickFilterEmptyState,
  QuickFilterStrip,
  useQuickFilter,
  useWideViewport,
  type QuickFilterDefinition,
} from '@/components/filters/quick-filter-strip';
import { ConfirmDialog } from '@/components/shared/confirm-dialog';
import { EmptyCell, ExternalLinkCell, RowTitleButton } from '@/components/shared/table-cells';
import { formatInAppZone } from '@/lib/format-date';
import {
  ROLE_LABELS,
  CONTACT_STATUS_LABELS,
  CONTACT_SOURCE_LABELS,
  SENIORITY_LABELS,
  type ContactStatus,
  type ContactRole,
  type ContactSeniority,
  type ContactSource,
} from '@/modules/contacts/types';
import {
  hubspotCompanyUrl,
  hubspotContactUrl,
} from '@/components/contact-enrichment/hubspot-company-url';
import type { ContactListItem } from '@/modules/contacts/actions';
import { useNavAccess } from '@/components/layout/nav-access-context';
import type { ScopeFilterOptions } from '@/modules/access/commercial-scope-filter-options';
import {
  EMPTY_SCOPE_FILTER,
  TeamFilterButton,
  resolveScopeOwnerIds,
  type ScopeFilterState,
} from '@/components/shared/scope-filters-client';
import { ContactDetailSheet } from './contact-detail-sheet';
import { EditContactDrawer } from './edit-contact-drawer';
import { setPrimaryContact, changeContactStatus, archiveContact } from '@/modules/contacts/actions';

// ── Badge styles ───────────────────────────────────────────────

type ContactBadgeVariant = 'positive' | 'neutral' | 'warning' | 'negative' | 'brand';

const STATUS_VARIANT: Record<ContactStatus, ContactBadgeVariant> = {
  active: 'positive',
  inactive: 'neutral',
  left_company: 'warning',
  do_not_contact: 'negative',
  archived: 'neutral',
};

// ── Indicadores que filtran ────────────────────────────────────
// Eran tarjetas de métricas en la cabecera. Ahora son botones: pulsar uno deja
// en la tabla solo esos contactos, y el número es exactamente lo que se ve.
const CONTACT_QUICK_FILTERS: readonly QuickFilterDefinition<ContactListItem>[] = [
  {
    id: 'decision_makers',
    label: 'Decisores',
    icon: Crown,
    tone: 'brand',
    predicate: (contact) => contact.role_in_account === 'decision_maker',
  },
  {
    id: 'champions',
    label: 'Champions',
    icon: Target,
    tone: 'positive',
    predicate: (contact) => contact.role_in_account === 'champion',
  },
  {
    id: 'primary',
    label: 'Primarios',
    icon: Star,
    tone: 'warning',
    predicate: (contact) => contact.is_primary,
  },
];

/** Los estados a los que se puede pasar un contacto desde su menú. */
const SELECTABLE_STATUSES: ContactStatus[] = ['active', 'inactive', 'left_company', 'do_not_contact'];

const INTERNAL_LINK =
  'rounded-sm text-xs text-primary underline-offset-4 outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/40';

// ── Filter option arrays ───────────────────────────────────────

const STATUS_FILTER_OPTIONS = Object.entries(CONTACT_STATUS_LABELS).map(([value, label]) => ({
  value,
  label,
}));

const ROLE_FILTER_OPTIONS = Object.entries(ROLE_LABELS).map(([value, label]) => ({
  value,
  label,
}));

const SOURCE_FILTER_OPTIONS = Object.entries(CONTACT_SOURCE_LABELS).map(([value, label]) => ({
  value,
  label,
}));

const CONTACT_HUBSPOT_FILTER = presenceFilter('Está en HubSpot', 'No está en HubSpot');
const COMPANY_HUBSPOT_FILTER = presenceFilter('Está en HubSpot', 'No existe en HubSpot');
const LINKEDIN_FILTER = presenceFilter('Con LinkedIn', 'Sin LinkedIn');

const SENIORITY_FILTER_OPTIONS = Object.entries(SENIORITY_LABELS).map(([value, label]) => ({
  value,
  label,
}));

// ── Columnas por objeto (Contacto / Empresa) ───────────────────
// AGENT2-CONTACTS-TABLE-COLUMNS: las mismas que ofrece «Por revisar», más las que sólo tiene
// el contacto oficial (departamento, seniority). Salen ocultas y se piden desde «Configurar
// tabla», agrupadas por el objeto al que pertenece el dato. La excepción es «Contacto en
// HubSpot», que se ve de entrada. La empresa es la cuenta SellUp del contacto.

const CONTACT_GROUP = 'Contacto';
const COMPANY_GROUP = 'Empresa';

/** Quita protocolo, `www.` y barra final: lo que se lee de una página web. */
function displayWebsite(value: string): string {
  return value.trim().replace(/^https?:\/\//i, '').replace(/^www\./i, '').replace(/\/+$/, '');
}

function formatDate(dateStr: string): string {
  return formatInAppZone(new Date(dateStr), { day: '2-digit', month: 'short', year: 'numeric' }, 'es-CO');
}

// ── Types ──────────────────────────────────────────────────────

type Row = ContactListItem;

// ── Main Component ─────────────────────────────────────────────

interface ContactsDataTableClientProps {
  contacts: ContactListItem[];
  /** owner_id keyed by account_id — used for scope pre-filtering (contact → account → owner). */
  accountOwners?: Map<string, string>;
  scopeFilterOptions?: ScopeFilterOptions;
  /** Agente 3 encendido: la fila ofrece «Preparar primer contacto» a ese decisor. */
  firstCallEnabled?: boolean;
  /** Portal de HubSpot: para abrir el contacto y la empresa allí desde la tabla. */
  hubspotPortalId?: string | null;
}

export function ContactsDataTableClient({
  contacts,
  accountOwners,
  scopeFilterOptions,
  firstCallEnabled = false,
  hubspotPortalId = null,
}: ContactsDataTableClientProps) {
  const router = useRouter();
  // Archivar contactos es sólo de admin (el servidor lo niega a los demás): ni se ofrece.
  const { isAdmin } = useNavAccess();
  // Agente 3: el panel del agente para la empresa de los decisores elegidos.
  const [firstContact, setFirstContact] = React.useState<FirstContactTarget | null>(null);
  const closeFirstContact = React.useCallback(() => setFirstContact(null), []);
  const [detailContactId, setDetailContactId] = React.useState<string | null>(null);
  const [detailOpen, setDetailOpen] = React.useState(false);
  const [editingContact, setEditingContact] = React.useState<ContactListItem | null>(null);
  const [editOpen, setEditOpen] = React.useState(false);

  const [archiving, setArchiving] = React.useState<ContactListItem | null>(null);
  const [archivePending, setArchivePending] = React.useState(false);
  const dataTableRef = React.useRef<DataTableHandle>(null);

  const [scopeFilter, setScopeFilter] = React.useState<ScopeFilterState>(EMPTY_SCOPE_FILTER);

  // «Equipo»: los registros cuyas empresas lleva alguien del grupo o la persona elegida.
  const filteredContacts = React.useMemo(() => {
    const ownerIds = resolveScopeOwnerIds(scopeFilterOptions, scopeFilter);
    if (!ownerIds || !accountOwners) return contacts;
    return contacts.filter((c) => {
      const ownerId = c.account_id ? accountOwners.get(c.account_id) : undefined;
      return ownerId != null && ownerIds.has(ownerId);
    });
  }, [contacts, scopeFilter, scopeFilterOptions, accountOwners]);

  const quick = useQuickFilter(filteredContacts, CONTACT_QUICK_FILTERS);
  const toggleQuickFilter = React.useCallback(
    (id: string) => {
      // Cambiar de indicador cambia la lista: lo marcado deja de tener sentido.
      dataTableRef.current?.clearSelection();
      quick.toggle(id);
    },
    [quick],
  );
  // En pantalla ancha los indicadores van dentro de la barra de la tabla (no
  // gastan un renglón); en estrecha, en su franja encima.
  const isWide = useWideViewport();
  const quickFilterGroup = {
    label: 'Indicadores de contactos',
    options: quick.options,
    value: quick.activeId,
    onToggle: toggleQuickFilter,
  };

  // Contacto de HubSpot abierto en modo consulta (búsqueda general: `?hubspot=<id>`).
  const [hubspotPreviewId, setHubspotPreviewId] = React.useState<string | null>(null);
  React.useEffect(() => {
    const { hubspotId, rest } = readHubSpotParam(window.location.search);
    if (hubspotId) {
      window.history.replaceState(window.history.state, '', `${window.location.pathname}${rest}`);
      // Rationale: lee la dirección UNA vez al montar (no hay cascada de renders).
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setHubspotPreviewId(hubspotId);
    }
    return onHubSpotOpen('contact', (id) => {
      setDetailOpen(false);
      setHubspotPreviewId(id);
    });
  }, []);

  const openDetail = React.useCallback((contactId: string) => {
    setDetailContactId(contactId);
    setDetailOpen(true);
  }, []);

  // `/contacts?abrir=<id>` (búsqueda general): abre la ficha lateral del contacto, no su
  // página; estando ya en Contactos, la búsqueda avisa con un evento.
  React.useEffect(() => {
    const { id, rest } = readOpenRecordParam(window.location.search);
    if (id) {
      window.history.replaceState(window.history.state, '', `${window.location.pathname}${rest}`);
      // Rationale: lee la dirección UNA vez al montar (no hay cascada de renders).
      // eslint-disable-next-line react-hooks/set-state-in-effect
      openDetail(id);
    }
    return onOpenRecord('contact', (contactId) => openDetail(contactId));
  }, [openDetail]);

  const openEdit = React.useCallback((contact: ContactListItem) => {
    setEditingContact(contact);
    setEditOpen(true);
  }, []);

  async function handleSetPrimary(contact: ContactListItem) {
    if (contact.is_primary) return;
    const result = await setPrimaryContact(contact.account_id, contact.id);
    if (!result.success) {
      toast.error(result.error);
      return;
    }
    router.refresh();
    toast.success(`${contact.full_name} marcado como contacto primario`);
  }

  async function handleChangeStatus(contact: ContactListItem, status: ContactStatus) {
    if (status === contact.contact_status) return;
    const result = await changeContactStatus(contact.id, status);
    if (!result.success) {
      toast.error(result.error);
      return;
    }
    router.refresh();
    toast.success(`Estado actualizado: ${CONTACT_STATUS_LABELS[status]}`);
  }

  // Archivar pide confirmación en un diálogo del sistema (antes, un `confirm()`
  // del navegador): dice a quién y qué pasa, y espera a que termine.
  async function confirmArchive() {
    if (!archiving) return;
    setArchivePending(true);
    try {
      const result = await archiveContact(archiving.id);
      if (!result.success) {
        toast.error(result.error);
        return;
      }
      toast.success(`${archiving.full_name} archivado`);
      setArchiving(null);
      router.refresh();
    } finally {
      setArchivePending(false);
    }
  }

  // ── Column definitions ────────────────────────────────────────
  const columns: ColumnDef<Row, unknown>[] = React.useMemo(
    () => [
      {
        id: 'full_name',
        accessorKey: 'full_name',
        header: ({ column }) => (
          <DataTableColumnHeader column={column} title="Nombre" />
        ),
        cell: ({ row }) => {
          const c = row.original;
          return (
            <div className="flex min-w-0 items-center gap-2">
              <span
                aria-hidden
                className="flex size-5 shrink-0 items-center justify-center rounded-full bg-surface-muted text-xs font-semibold text-muted-foreground"
              >
                {c.full_name.charAt(0).toUpperCase()}
              </span>
              <RowTitleButton onClick={() => openDetail(c.id)}>{c.full_name}</RowTitleButton>
              {c.is_primary && (
                <span role="img" aria-label="Contacto primario" title="Contacto primario" className="shrink-0 text-warning">
                  <Star aria-hidden className="size-3.5" />
                </span>
              )}
            </div>
          );
        },
        size: 200,
        minSize: 160,
        enableHiding: false,
        // Texto libre: se ordena y se busca, no se filtra por valores.
        meta: { label: 'Nombre', popoverTitle: 'Nombre', filterVariant: 'text' },
      },
      {
        id: 'account_name',
        accessorKey: 'account_name',
        header: ({ column }) => (
          <DataTableColumnHeader column={column} title="Empresa" />
        ),
        cell: ({ row }) => {
          const c = row.original;
          return c.account_name ? (
            <Link
              href={`/accounts/${c.account_id}`}
              title={c.account_name}
              onClick={(event) => event.stopPropagation()}
              className={`block truncate ${INTERNAL_LINK}`}
            >
              {c.account_name}
            </Link>
          ) : (
            <EmptyCell label="Sin empresa" />
          );
        },
        size: 180,
        minSize: 140,
        meta: {
          // Enumerable: el embudo ofrece las empresas que aparecen en la lista.
          label: 'Empresa',
          popoverTitle: 'Empresa',
          // Es dato de la empresa asociada: su objeto es Empresa, no Contacto.
          group: COMPANY_GROUP,
          // Sin tope de 50: el embudo trae buscador.
          unboundedFacets: true,
        },
      },
      {
        id: 'job_title',
        accessorKey: 'job_title',
        header: ({ column }) => (
          <DataTableColumnHeader column={column} title="Cargo" />
        ),
        cell: ({ row }) =>
          row.original.job_title ? (
            <span className="block truncate text-xs text-foreground" title={row.original.job_title}>
              {row.original.job_title}
            </span>
          ) : (
            <EmptyCell label="Sin cargo" />
          ),
        size: 160,
        minSize: 120,
        meta: { label: 'Cargo', popoverTitle: 'Cargo', filterVariant: 'text' },
      },
      {
        id: 'email',
        accessorKey: 'email',
        header: ({ column }) => (
          <DataTableColumnHeader column={column} title="Email" />
        ),
        cell: ({ row }) => {
          const email = row.original.email;
          return email ? (
            <a
              href={`mailto:${email}`}
              title={email}
              onClick={(event) => event.stopPropagation()}
              className={`flex min-w-0 items-center gap-1 ${INTERNAL_LINK}`}
            >
              <Mail aria-hidden className="h-3 w-3 shrink-0" />
              <span className="truncate">{email}</span>
            </a>
          ) : (
            <EmptyCell label="Sin email" />
          );
        },
        size: 180,
        minSize: 140,
        meta: { label: 'Email', popoverTitle: 'Email', filterVariant: 'text' },
      },
      {
        id: 'phone_display',
        accessorFn: (row) => row.mobile_phone ?? row.phone ?? null,
        header: ({ column }) => (
          <DataTableColumnHeader column={column} title="Teléfono" />
        ),
        cell: ({ row }) => {
          const c = row.original;
          const phone = c.mobile_phone ?? c.phone;
          return phone ? (
            <a
              href={`tel:${phone}`}
              onClick={(event) => event.stopPropagation()}
              className="flex min-w-0 items-center gap-1 rounded-sm text-xs text-muted-foreground outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/40"
            >
              <Phone aria-hidden className="h-3 w-3 shrink-0" />
              <span className="truncate tabular-nums">{phone}</span>
            </a>
          ) : (
            <EmptyCell label="Sin teléfono" />
          );
        },
        size: 140,
        minSize: 110,
        meta: { label: 'Teléfono', popoverTitle: 'Teléfono', filterVariant: 'text' },
      },
      {
        id: 'contact_status',
        accessorKey: 'contact_status',
        header: ({ column }) => (
          <DataTableColumnHeader column={column} title="Estado" />
        ),
        cell: ({ row }) => {
          const status = row.original.contact_status;
          return (
            <Badge variant={STATUS_VARIANT[status]}>
              {CONTACT_STATUS_LABELS[status]}
            </Badge>
          );
        },
        size: 130,
        minSize: 110,
        filterFn: 'arrIncludesSome',
        meta: {
          label: 'Estado',
          popoverTitle: 'Estado',
          filterOptions: STATUS_FILTER_OPTIONS,
        },
      },
      {
        id: 'role_in_account',
        accessorKey: 'role_in_account',
        header: ({ column }) => (
          <DataTableColumnHeader column={column} title="Rol" />
        ),
        cell: ({ row }) => {
          const role = row.original.role_in_account;
          // Un solo chip de color por fila (el estado): el rol va en texto.
          return role ? (
            <span className="block truncate text-xs text-foreground">
              {ROLE_LABELS[role as ContactRole] ?? role}
            </span>
          ) : (
            <EmptyCell label="Sin rol" />
          );
        },
        size: 140,
        minSize: 110,
        meta: {
          label: 'Rol',
          popoverTitle: 'Rol',
          filterOptions: ROLE_FILTER_OPTIONS,
        },
      },
      // ── Contacto ──
      {
        id: 'contact_hubspot_id',
        accessorFn: (row) => row.hubspot_contact_id ?? '',
        header: ({ column }) => (
          <DataTableColumnHeader column={column} title="Contacto en HubSpot" />
        ),
        cell: ({ row }) => {
          const c = row.original;
          const hubspotId = c.hubspot_contact_id?.trim();
          if (!hubspotId) return <EmptyCell label="No está en HubSpot" />;
          return (
            <ExternalLinkCell
              href={hubspotContactUrl(hubspotId, hubspotPortalId)}
              label={`Abrir ${c.full_name} en HubSpot`}
              className="tabular-nums"
            >
              {hubspotId}
            </ExternalLinkCell>
          );
        },
        size: 160,
        minSize: 120,
        // Se ve de entrada: es el atajo al contacto en HubSpot.
        meta: {
          label: 'Contacto en HubSpot',
          popoverTitle: 'Contacto en HubSpot',
          group: CONTACT_GROUP,
          ...CONTACT_HUBSPOT_FILTER,
        },
      },
      {
        id: 'contact_linkedin',
        accessorFn: (row) => (row.linkedin_url ? 1 : 0),
        header: ({ column }) => (
          <DataTableColumnHeader column={column} title="LinkedIn" />
        ),
        cell: ({ row }) => {
          const c = row.original;
          return c.linkedin_url ? (
            <ExternalLinkCell
              href={c.linkedin_url}
              icon={Link2}
              label={`Abrir el LinkedIn de ${c.full_name}`}
            >
              Ver perfil
            </ExternalLinkCell>
          ) : (
            <EmptyCell label="Sin LinkedIn" />
          );
        },
        size: 110,
        minSize: 100,
        meta: { label: 'LinkedIn', popoverTitle: 'LinkedIn', group: CONTACT_GROUP, hiddenByDefault: true, ...LINKEDIN_FILTER },
      },
      {
        id: 'department',
        accessorFn: (row) => row.department ?? '',
        header: ({ column }) => (
          <DataTableColumnHeader column={column} title="Departamento" />
        ),
        cell: ({ row }) =>
          row.original.department ? (
            <span className="block truncate text-xs text-foreground" title={row.original.department}>
              {row.original.department}
            </span>
          ) : (
            <EmptyCell label="Sin departamento" />
          ),
        size: 160,
        minSize: 120,
        // Enumerable: el embudo ofrece los departamentos que aparecen en la lista.
        meta: { label: 'Departamento', popoverTitle: 'Departamento', group: CONTACT_GROUP, hiddenByDefault: true, unboundedFacets: true },
      },
      {
        id: 'seniority',
        accessorFn: (row) => row.seniority ?? '',
        header: ({ column }) => (
          <DataTableColumnHeader column={column} title="Seniority" />
        ),
        cell: ({ row }) => {
          const seniority = row.original.seniority;
          return seniority ? (
            <span className="block truncate text-xs text-foreground">
              {SENIORITY_LABELS[seniority as ContactSeniority] ?? seniority}
            </span>
          ) : (
            <EmptyCell label="Sin seniority" />
          );
        },
        size: 150,
        minSize: 110,
        meta: {
          label: 'Seniority',
          popoverTitle: 'Seniority',
          group: CONTACT_GROUP,
          hiddenByDefault: true,
          filterOptions: SENIORITY_FILTER_OPTIONS,
        },
      },
      {
        id: 'source',
        accessorKey: 'source',
        header: ({ column }) => (
          <DataTableColumnHeader column={column} title="Fuente" />
        ),
        cell: ({ row }) => {
          const source = row.original.source;
          return (
            <span className="block truncate text-xs text-foreground">
              {CONTACT_SOURCE_LABELS[source as ContactSource] ?? source}
            </span>
          );
        },
        size: 120,
        minSize: 100,
        filterFn: 'arrIncludesSome',
        meta: {
          label: 'Fuente',
          popoverTitle: 'Fuente',
          group: CONTACT_GROUP,
          hiddenByDefault: true,
          filterOptions: SOURCE_FILTER_OPTIONS,
        },
      },
      {
        id: 'created_at',
        accessorKey: 'created_at',
        header: ({ column }) => (
          <DataTableColumnHeader column={column} title="Creado" />
        ),
        cell: ({ row }) =>
          row.original.created_at ? (
            <span className="whitespace-nowrap text-xs text-muted-foreground">
              {formatDate(row.original.created_at)}
            </span>
          ) : (
            <EmptyCell label="Sin fecha" />
          ),
        size: 120,
        minSize: 110,
        sortingFn: (a, b, id) => compareDateCells(a.getValue(id), b.getValue(id)),
        meta: {
          label: 'Creado',
          popoverTitle: 'Fecha de creación',
          group: CONTACT_GROUP,
          hiddenByDefault: true,
          filterVariant: 'date',
        },
      },
      // ── Empresa ──
      {
        id: 'company_country',
        accessorFn: (row) => row.account_country ?? '',
        header: ({ column }) => (
          <DataTableColumnHeader column={column} title="País" />
        ),
        cell: ({ row }) => {
          const country = row.original.account_country;
          if (!country) return <EmptyCell label="Sin país" />;
          return (
            <span className="flex min-w-0 items-center gap-1.5 text-xs text-foreground" title={country}>
              <MapPin aria-hidden className="h-3 w-3 shrink-0 text-muted-foreground" />
              <span className="truncate">{country}</span>
            </span>
          );
        },
        size: 120,
        minSize: 100,
        // Enumerable: el embudo ofrece los países que aparecen en la lista.
        meta: { label: 'País', popoverTitle: 'País', group: COMPANY_GROUP, hiddenByDefault: true, unboundedFacets: true },
      },
      {
        id: 'company_domain',
        accessorFn: (row) => row.account_domain ?? '',
        header: ({ column }) => (
          <DataTableColumnHeader column={column} title="Dominio de la empresa" />
        ),
        cell: ({ row }) => {
          const domain = row.original.account_domain;
          return domain ? (
            <span className="block truncate text-xs text-muted-foreground" title={domain}>
              {domain}
            </span>
          ) : (
            <EmptyCell label="Sin dominio" />
          );
        },
        size: 170,
        minSize: 130,
        meta: {
          label: 'Dominio de la empresa',
          popoverTitle: 'Dominio de la empresa',
          group: COMPANY_GROUP,
          hiddenByDefault: true,
          filterVariant: 'text',
        },
      },
      {
        id: 'company_website',
        accessorFn: (row) => row.account_website ?? '',
        header: ({ column }) => (
          <DataTableColumnHeader column={column} title="Página web de la empresa" />
        ),
        cell: ({ row }) => {
          const c = row.original;
          const website = c.account_website;
          if (!website) return <EmptyCell label="Sin página web" />;
          return (
            <ExternalLinkCell
              href={website}
              icon={Globe}
              label={`Abrir la página web de ${c.account_name ?? 'la empresa'}`}
            >
              {displayWebsite(website)}
            </ExternalLinkCell>
          );
        },
        size: 190,
        minSize: 140,
        meta: {
          label: 'Página web de la empresa',
          popoverTitle: 'Página web de la empresa',
          group: COMPANY_GROUP,
          hiddenByDefault: true,
          filterVariant: 'text',
        },
      },
      {
        id: 'company_hubspot_id',
        accessorFn: (row) => row.account_hubspot_company_id ?? '',
        header: ({ column }) => (
          <DataTableColumnHeader column={column} title="Empresa en HubSpot" />
        ),
        cell: ({ row }) => {
          const c = row.original;
          const companyId = c.account_hubspot_company_id?.trim();
          if (!companyId) return <EmptyCell label="No existe en HubSpot" />;
          return (
            <ExternalLinkCell
              href={hubspotCompanyUrl(companyId, hubspotPortalId)}
              label={`Abrir ${c.account_name ?? 'la empresa'} en HubSpot`}
              className="tabular-nums"
            >
              {companyId}
            </ExternalLinkCell>
          );
        },
        size: 150,
        minSize: 120,
        meta: {
          label: 'Empresa en HubSpot',
          popoverTitle: 'Empresa en HubSpot',
          group: COMPANY_GROUP,
          hiddenByDefault: true,
          ...COMPANY_HUBSPOT_FILTER,
        },
      },
    ],
    [openDetail, hubspotPortalId],
  );

  // ── Context menu ──────────────────────────────────────────────
  const contextMenu = React.useMemo(
    () => ({
      items: (row: Row): DataTableContextMenuItem[] => {
        const items: DataTableContextMenuItem[] = [
          {
            id: 'view',
            label: 'Ver detalle',
            icon: Info,
            onClick: () => openDetail(row.id),
          },
          {
            id: 'edit',
            label: 'Editar contacto',
            icon: Pencil,
            onClick: () => openEdit(row),
          },
          ...(firstCallEnabled && row.contact_status === 'active' && row.account_id
            ? [
                {
                  id: 'first-call',
                  label: RUMBO_ACTION_LABELS.prepareFirstContact,
                  icon: RumboIcon,
                  variant: 'ai' as const,
                  // Lleva a la empresa con este contacto ya elegido como decisor.
                  onClick: () =>
                    setFirstContact({ kind: 'account', accountId: row.account_id!, initialSelection: { contactIds: [row.id] } }),
                },
              ]
            : []),
          {
            id: 'go-account',
            label: 'Abrir la empresa',
            icon: Building2,
            separator: true,
            onClick: () => {
              window.location.href = `/accounts/${row.account_id}`;
            },
          },
        ];

        if (!row.is_primary && row.contact_status === 'active') {
          items.push({
            id: 'set-primary',
            label: 'Marcar como primario',
            icon: Star,
            onClick: () => handleSetPrimary(row),
          });
        }

        // Antes había un único «Cambiar estado» que saltaba al siguiente sin
        // decir a cuál. Ahora cada estado posible es su propia entrada.
        SELECTABLE_STATUSES.filter((status) => status !== row.contact_status).forEach((status, index) => {
          items.push({
            id: `status-${status}`,
            label: `Marcar como «${CONTACT_STATUS_LABELS[status]}»`,
            icon: RefreshCw,
            separator: index === 0,
            onClick: () => handleChangeStatus(row, status),
          });
        });

        if (isAdmin) {
          items.push({
            id: 'archive',
            label: 'Archivar contacto',
            icon: Archive,
            variant: 'destructive' as const,
            separator: true,
            onClick: () => setArchiving(row),
          });
        }

        return items;
      },
    }),
    [openDetail, openEdit, firstCallEnabled, router, isAdmin],
  );

  // ── Bulk actions ──────────────────────────────────────────────
  const bulkActions = React.useMemo<DataTableBulkAction<Row>[]>(
    () => [
      {
        id: 'view-detail',
        // Solo tiene sentido sobre una fila: con varias marcadas sale de la barra.
        scope: ['single'],
        label: 'Ver detalle',
        icon: Info,
        disabled: (rows) => rows.length !== 1,
        onClick: (rows) => openDetail(rows[0].id),
      },
      {
        id: 'edit-contact',
        // Solo tiene sentido sobre una fila: con varias marcadas sale de la barra.
        scope: ['single'],
        label: 'Editar contacto',
        icon: Pencil,
        disabled: (rows) => rows.length !== 1,
        onClick: (rows) => openEdit(rows[0]),
      },
      ...(firstCallEnabled
        ? [
            {
              id: 'first-call',
              // Varios decisores de UNA misma empresa (hasta 5): una investigación, una
              // preparación por decisor. De empresas distintas no: cada una gasta la suya.
              label: RUMBO_ACTION_LABELS.prepareFirstContact,
              icon: RumboIcon,
              variant: 'ai' as const,
              disabled: (rows: Row[]) =>
                rows.length === 0 ||
                rows.length > MAX_CONTACTS_PER_RUN ||
                !rows[0].account_id ||
                rows.some((r) => r.contact_status !== 'active' || r.account_id !== rows[0].account_id),
              onClick: (rows: Row[]) =>
                setFirstContact({
                  kind: 'account',
                  accountId: rows[0].account_id!,
                  initialSelection: { contactIds: rows.map((r) => r.id) },
                }),
            },
          ]
        : []),
      {
        id: 'go-accounts',
        // Solo tiene sentido sobre una fila: con varias marcadas sale de la barra.
        scope: ['single'],
        label: 'Abrir la empresa',
        icon: Building2,
        disabled: (rows) => rows.length !== 1,
        onClick: (rows) => {
          window.location.href = `/accounts/${rows[0].account_id}`;
        },
      },
      {
        id: 'set-primary',
        // Solo tiene sentido sobre una fila: con varias marcadas sale de la barra.
        scope: ['single'],
        label: 'Marcar como primario',
        icon: Star,
        disabled: (rows) => rows.length !== 1 || rows[0].is_primary || rows[0].contact_status !== 'active',
        onClick: (rows) => handleSetPrimary(rows[0]),
      },
      ...(isAdmin
        ? [
            {
              id: 'archive',
              // Solo tiene sentido sobre una fila: con varias marcadas sale de la barra.
              scope: ['single'],
              label: 'Archivar contacto',
              icon: Archive,
              variant: 'destructive',
              disabled: (rows) => rows.length !== 1,
              onClick: (rows) => setArchiving(rows[0]),
            } satisfies DataTableBulkAction<Row>,
          ]
        : []),
    ],
    [openDetail, openEdit, firstCallEnabled, router, isAdmin],
  );

  // ── Vista de lista ────────────────────────────────────────────
  const renderListItem = React.useCallback(
    (row: Row, state: DataTableListRowState) => (
      <ListItem
        selected={state.selected}
        leading={state.checkbox}
        title={<RowTitleButton onClick={() => openDetail(row.id)}>{row.full_name}</RowTitleButton>}
        description={
          [row.job_title, row.account_name, row.email ?? row.mobile_phone ?? row.phone]
            .filter(Boolean)
            .join(' · ') || 'Sin cargo, empresa ni datos de contacto'
        }
        meta={
          <Badge variant={STATUS_VARIANT[row.contact_status]}>
            {CONTACT_STATUS_LABELS[row.contact_status]}
          </Badge>
        }
        actions={state.menu}
      />
    ),
    [openDetail],
  );

  // ── Vacíos: cada uno dice por qué no hay filas y qué hacer ────
  // Sin `emptyState`, la tabla pone su propio aviso de «nada coincide con
  // estos filtros» junto a los chips, que ya traen «Limpiar todo».
  let emptyState: React.ReactNode;
  if (contacts.length === 0) {
    emptyState = (
      <EmptyState
        variant="plain"
        icon={Users}
        title="Todavía no hay contactos"
        description="Busca contactos con IA para tus empresas o crea uno a mano desde las acciones de la pantalla. Los que apruebes en «Por revisar» también llegan aquí."
      />
    );
  } else if (filteredContacts.length === 0) {
    emptyState = (
      <EmptyState
        variant="plain"
        icon={Users}
        title="Ningún contacto en este equipo"
        description="El grupo o la persona elegidos no tienen contactos en sus empresas."
        action={
          <Button type="button" variant="outline" size="sm" onClick={() => setScopeFilter(EMPTY_SCOPE_FILTER)}>
            Quitar filtro de equipo
          </Button>
        }
      />
    );
  } else if (quick.rows.length === 0 && quick.activeLabel) {
    emptyState = (
      <QuickFilterEmptyState
        icon={Users}
        filterLabel={quick.activeLabel}
        noun="contactos"
        onClear={quick.clear}
      />
    );
  }

  return (
    <>
      <FirstContactPanelHost
        target={firstContact}
        onClose={closeFirstContact}
        onDone={() => router.refresh()}
        onViewResult={(accountId) => router.push(firstCallHref(accountId))}
      />
      <div className="flex min-h-0 flex-1 flex-col gap-3">
        {contacts.length > 0 && !isWide && (
          <QuickFilterStrip
            {...quickFilterGroup}
            icon={Users}
            total={quick.total}
            noun={['contacto', 'contactos']}
            className="shrink-0"
          />
        )}

        <DataTable
          ref={dataTableRef}
          tableId="contacts"
          noun="contactos"
          columnObject={CONTACT_GROUP}
          getRowLabel={(row) => row.full_name}
          columns={columns}
          data={quick.rows}
          getRowId={(row) => row.id}
          title={quick.activeLabel ? `Contactos · ${quick.activeLabel}` : 'Listado de contactos'}
          count={quick.rows.length}
          actions={
            <>
              {contacts.length > 0 && isWide && <QuickFilterChips {...quickFilterGroup} />}
              {scopeFilterOptions && (
                <TeamFilterButton
                  scopeFilterOptions={scopeFilterOptions}
                  value={scopeFilter}
                  onChange={setScopeFilter}
                />
              )}
            </>
          }
          enableRowSelection
          contextMenu={contextMenu}
          bulkActions={bulkActions}
          enableColumnReorder
          initialPageSize={20}
          fillHeight
          onRowClick={(row) => openDetail(row.id)}
          rowClickable
          renderListItem={renderListItem}
          emptyState={emptyState}
        />
      </div>

      <ConfirmDialog
        open={archiving !== null}
        onOpenChange={(open) => {
          if (!open && !archivePending) setArchiving(null);
        }}
        variant="destructive"
        icon={Archive}
        title="Archivar contacto"
        description={
          archiving
            ? `${archiving.full_name} dejará de aparecer en la lista. Solo un administrador puede archivar y queda registrado en auditoría.`
            : undefined
        }
        confirmLabel="Archivar contacto"
        loading={archivePending}
        onConfirm={() => void confirmArchive()}
      />

      <HubSpotContactPreviewSheet
        hubspotContactId={hubspotPreviewId}
        open={hubspotPreviewId !== null}
        onClose={() => setHubspotPreviewId(null)}
        firstContactAvailable={firstCallEnabled}
        onOpenContact={(contactId) => {
          setHubspotPreviewId(null);
          openDetail(contactId);
        }}
        onRequestFirstContact={(accountId, contactId) => {
          setHubspotPreviewId(null);
          setFirstContact({ kind: 'account', accountId, initialSelection: { contactIds: [contactId] } });
        }}
      />

      <ContactDetailSheet
        contactId={detailContactId}
        open={detailOpen}
        onClose={() => {
          setDetailOpen(false);
          setDetailContactId(null);
        }}
      />

      {editingContact && (
        <EditContactDrawer
          key={editingContact.id}
          contact={editingContact}
          open={editOpen}
          onClose={() => {
            setEditOpen(false);
            setEditingContact(null);
          }}
        />
      )}
    </>
  );
}
