'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import {
  Loader2,
  Building2,
  Briefcase,
  Hash,
  MapPin,
  User,
  X,
} from "@/icons";
import { DrawerShell } from '@/components/shared/drawer-shell';
import { SurfaceCard } from '@/components/shared/surface-card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectTrigger,
  SelectValue,
  SelectContent,
  SelectItem,
} from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { Textarea } from '@/components/ui/textarea';
import { toast } from 'sonner';
import { getAccountById, getAccountProfileEditContext, saveAccountProfileEdit } from '@/modules/accounts/actions';
import {
  HUBSPOT_HAS_VALUE_NOTE,
  describeDomainReject,
  normalizeAdditionalDomainsInput,
  normalizeLinkedInCompanyInput,
  sameLinkedInCompany,
  type AccountEditFocusField,
} from '@/modules/accounts/account-profile-edit';
import { Badge } from '@/components/ui/badge';
import {
  LATAM_COUNTRIES,
  COMPANY_SIZES,
  TAX_IDENTIFIER_TYPE_LABELS,
  type TaxIdentifierType,
  type InternalUserOption,
  type AccountProfileEditContext,
} from '@/modules/accounts/types';
import { Field } from '@/components/forms/field';
import { DrawerSection } from '@/components/shared/drawer-section';
import { SearchableSelect } from '@/components/forms/searchable-select';
import { getFlagEmoji } from './account-form-helpers';
import { buildIndustryOptions } from './industry-options';

interface AccountEditDrawerProps {
  accountId: string;
  users: InternalUserOption[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Ficha de empresa (02-12): «Agregar» abre el editor con el foco en ese dato. */
  focusField?: AccountEditFocusField | null;
}

/** Lo que SellUp tenía al abrir: para saber qué cambió el usuario y avisar a tiempo. */
interface LoadedProfile {
  linkedin: string;
  domain: string | null;
  additionalDomains: string[];
  industry: string;
  company_size: string;
  country_code: string;
}

const EMPTY_LOADED: LoadedProfile = {
  linkedin: '',
  domain: null,
  additionalDomains: [],
  industry: '',
  company_size: '',
  country_code: '',
};

/** Enfoca el primer control del campo pedido (inputs, selects y buscadores por igual). */
function focusEditField(field: AccountEditFocusField) {
  const wrapper = document.querySelector<HTMLElement>(`[data-edit-field="${field}"]`);
  const target = wrapper?.querySelector<HTMLElement>('input, button, textarea, [tabindex]:not([tabindex="-1"])');
  target?.focus();
  wrapper?.scrollIntoView({ block: 'center' });
}

const EMPTY_FORM = {
  name: '',
  legal_name: '',
  website: '',
  country_code: '',
  city: '',
  region: '',
  industry: '',
  company_size: '',
  tax_identifier: '',
  tax_identifier_type: '' as TaxIdentifierType | '',
  owner_id: '',
  notes: '',
};

export function AccountEditDrawer({
  accountId,
  users,
  open,
  onOpenChange,
  focusField = null,
}: AccountEditDrawerProps) {
  const router = useRouter();
  const [loading, setLoading] = React.useState(false);
  const [pending, setPending] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [form, setForm] = React.useState(EMPTY_FORM);
  const [linkedin, setLinkedin] = React.useState('');
  const [newDomains, setNewDomains] = React.useState<string[]>([]);
  const [domainDraft, setDomainDraft] = React.useState('');
  const [domainError, setDomainError] = React.useState<string | null>(null);
  const [loaded, setLoaded] = React.useState<LoadedProfile>(EMPTY_LOADED);
  const [context, setContext] = React.useState<AccountProfileEditContext | null>(null);

  function set(field: keyof typeof form, value: string) {
    setForm((prev) => ({ ...prev, [field]: value }));
  }

  React.useEffect(() => {
    if (!open) return;
    let cancelled = false;

    const load = async () => {
      setLoading(true);
      setError(null);
      try {
        const [account, editContext] = await Promise.all([
          getAccountById(accountId),
          getAccountProfileEditContext(accountId).catch(() => null),
        ]);
        if (cancelled) return;
        setContext(editContext);
        if (!account) {
          setError('No encontramos esta empresa.');
          return;
        }
        setForm({
          name: account.name ?? '',
          legal_name: account.legal_name ?? '',
          website: account.website ?? '',
          country_code: account.country_code ?? '',
          city: account.city ?? '',
          region: account.region ?? '',
          industry: account.industry ?? '',
          company_size: account.company_size ?? '',
          tax_identifier: account.tax_identifier ?? '',
          tax_identifier_type: (account.tax_identifier_type as TaxIdentifierType) ?? '',
          owner_id: account.owner_id ?? '',
          notes: account.notes ?? '',
        });
        setLinkedin(account.linkedin_url ?? '');
        setNewDomains([]);
        setDomainDraft('');
        setDomainError(null);
        setLoaded({
          linkedin: account.linkedin_url ?? '',
          domain: account.domain ?? null,
          additionalDomains: account.additional_domains ?? [],
          industry: account.industry ?? '',
          company_size: account.company_size ?? '',
          country_code: account.country_code ?? '',
        });
      } finally {
        if (!cancelled) setLoading(false);
      }
    };

    void load();
    return () => { cancelled = true; };
  }, [open, accountId]);

  // «Agregar»: con el formulario cargado, el foco va al dato pedido.
  React.useEffect(() => {
    if (!open || loading || !focusField) return undefined;
    const timer = window.setTimeout(() => focusEditField(focusField), 50);
    return () => window.clearTimeout(timer);
  }, [open, loading, focusField]);

  function handleClose() {
    onOpenChange(false);
    setError(null);
  }

  const linkedinCheck = normalizeLinkedInCompanyInput(linkedin);
  const linkedinError = linkedinCheck.ok ? undefined : linkedinCheck.error;
  // Ya tenía otro LinkedIn: avisar ANTES de guardar que se reemplaza (en SellUp y en HubSpot).
  const linkedinReplaces =
    linkedinCheck.ok && linkedinCheck.url && loaded.linkedin.trim() && !sameLinkedInCompany(linkedinCheck.url, loaded.linkedin)
      ? loaded.linkedin.replace(/^https?:\/\/(www\.)?/i, '')
      : null;

  /** Nota bajo un dato cambiado cuando HubSpot ya tiene valor: el cambio queda sólo en SellUp. */
  function hubspotNote(field: 'company_size' | 'industry' | 'country'): string | undefined {
    if (!context?.hubspotFilled?.[field]) return undefined;
    const now = field === 'country' ? form.country_code : form[field];
    const before = field === 'country' ? loaded.country_code : loaded[field];
    return now && now !== before ? HUBSPOT_HAS_VALUE_NOTE : undefined;
  }

  /** Suma lo escrito a la lista de dominios nuevos. Devuelve la lista (o `null` si no es válido). */
  function addDraftDomains(): string[] | null {
    const values = domainDraft.split(/[\s,;]+/).filter(Boolean);
    if (values.length === 0) return newDomains;
    const known = [...loaded.additionalDomains, ...newDomains];
    const result = normalizeAdditionalDomainsInput([...known, ...values], form.website || loaded.domain);
    const reject = result.rejected.find((r) => values.includes(r.value));
    if (reject) {
      setDomainError(
        reject.reason === 'duplicate' ? `${reject.value} ya está en la lista.` : describeDomainReject(reject.value, reject.reason),
      );
      return null;
    }
    const added = result.domains.filter((d) => !known.includes(d));
    const next = [...newDomains, ...added];
    setNewDomains(next);
    setDomainDraft('');
    setDomainError(null);
    return next;
  }

  const selectedCountry = LATAM_COUNTRIES.find((c) => c.code === form.country_code);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (!form.name.trim()) {
      setError('El nombre de la empresa es requerido');
      return;
    }
    if (linkedinError) {
      setError(linkedinError);
      return;
    }
    const domainsToAdd = addDraftDomains();
    if (domainsToAdd === null) return;
    setPending(true);
    try {
      const result = await saveAccountProfileEdit(accountId, {
        name: form.name,
        legal_name: form.legal_name || undefined,
        website: form.website || undefined,
        country: selectedCountry?.name,
        country_code: form.country_code || undefined,
        city: form.city || undefined,
        region: form.region || undefined,
        industry: form.industry || undefined,
        company_size: form.company_size || undefined,
        tax_identifier: form.tax_identifier || undefined,
        tax_identifier_type: (form.tax_identifier_type as TaxIdentifierType) || undefined,
        owner_id: form.owner_id || undefined,
        // Propuesta 03-12: vacío BORRA las notas (antes `|| undefined` no dejaba quitarlas).
        notes: form.notes,
        linkedin_url: linkedin,
        new_additional_domains: domainsToAdd,
      });
      if (!result.success) {
        setError(result.error);
        return;
      }
      handleClose();
      router.refresh();
      if (result.notices.length > 0) {
        toast.warning('Empresa actualizada, con avisos', { description: result.notices.join('\n'), duration: 12000 });
      } else {
        toast.success('Empresa actualizada');
      }
    } finally {
      setPending(false);
    }
  }

  return (
    <DrawerShell
      open={open}
      onOpenChange={(v) => !v && handleClose()}
      title="Editar empresa"
      description="Modifica los datos de la empresa. Los cambios quedan registrados en auditoría y los datos de la empresa viajan a HubSpot."
      icon={<Building2 className="h-4 w-4" />}
      size="xl"
      actions={
        <>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={handleClose}
            disabled={pending}
          >
            Cancelar
          </Button>
          {error && (
            <p role="alert" className="min-w-0 flex-1 rounded-lg bg-destructive/10 px-3 py-1.5 text-xs font-medium text-destructive">
              {error}
            </p>
          )}
          <Button
            type="submit"
            form="edit-account-form"
            size="sm"
            disabled={pending || loading || !form.name.trim()}
          >
            {pending ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                Guardando…
              </>
            ) : (
              'Guardar cambios'
            )}
          </Button>
        </>
      }
    >
      {/* ── Loading skeleton ── */}
      {loading ? (
        <div className="space-y-4" aria-busy="true">
          {Array.from({ length: 3 }).map((_, i) => (
            <SurfaceCard key={i} className="space-y-6">
              <Skeleton className="h-5 w-28" />
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Skeleton className="h-3 w-20" />
                  <Skeleton className="h-10 w-full" />
                </div>
                <div className="space-y-1.5">
                  <Skeleton className="h-3 w-20" />
                  <Skeleton className="h-10 w-full" />
                </div>
              </div>
            </SurfaceCard>
          ))}
        </div>
      ) : (
        /* ── Form ── */
        <form
          id="edit-account-form"
          onSubmit={handleSubmit}
          className="space-y-4"
        >
          {/* Identificación */}
          <DrawerSection title="Identificación" icon={Building2} contentClassName="space-y-4">
            <Field label="Nombre de empresa / prospecto" required>
              <Input
                id="edit-name"
                placeholder="Ej. Bancolombia, Rappi, Nubank…"
                value={form.name}
                onChange={(e) => set('name', e.target.value)}
                autoFocus={!focusField}
              />
            </Field>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <Field label="Razón social">
                <Input
                  id="edit-legal_name"
                  placeholder="Nombre legal registrado"
                  value={form.legal_name}
                  onChange={(e) => set('legal_name', e.target.value)}
                />
              </Field>
              <Field label="Sitio web" data-edit-field="website">
                <Input
                  id="edit-website"
                  type="url"
                  placeholder="https://ejemplo.com"
                  value={form.website}
                  onChange={(e) => set('website', e.target.value)}
                />
              </Field>
            </div>
            <Field
              label="LinkedIn de la empresa"
              data-edit-field="linkedin"
              error={linkedinError}
              description={
                linkedinReplaces
                  ? `Esta empresa ya tiene el LinkedIn ${linkedinReplaces}. Si guardas, se reemplazará por el nuevo.`
                  : 'La página de la empresa en LinkedIn. Mejora la búsqueda de contactos.'
              }
            >
              <Input
                id="edit-linkedin"
                placeholder="https://www.linkedin.com/company/ejemplo"
                value={linkedin}
                onChange={(e) => setLinkedin(e.target.value)}
              />
            </Field>
            <Field
              label="Otros dominios"
              data-edit-field="additional_domains"
              error={domainError ?? undefined}
              description="Otros dominios con los que la empresa tiene correos (por ejemplo, de una fusión). Se suman en HubSpot."
            >
              <div className="space-y-2">
                {loaded.additionalDomains.length + newDomains.length > 0 && (
                  <ul className="flex flex-wrap gap-1.5" aria-label="Dominios de la empresa">
                    {loaded.additionalDomains.map((d) => (
                      <li key={d}>
                        <Badge variant="neutral">{d}</Badge>
                      </li>
                    ))}
                    {newDomains.map((d) => (
                      <li key={d}>
                        <Badge variant="outline" className="gap-1 pr-0.5">
                          {d}
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-xs"
                            aria-label={`Quitar ${d}`}
                            onClick={() => setNewDomains((prev) => prev.filter((x) => x !== d))}
                          >
                            <X className="size-3" />
                          </Button>
                        </Badge>
                      </li>
                    ))}
                  </ul>
                )}
                <div className="flex gap-2">
                  <Input
                    id="edit-additional-domain"
                    placeholder="otrodominio.com"
                    value={domainDraft}
                    onChange={(e) => {
                      setDomainDraft(e.target.value);
                      setDomainError(null);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        addDraftDomains();
                      }
                    }}
                  />
                  <Button type="button" variant="outline" size="sm" onClick={() => addDraftDomains()} disabled={!domainDraft.trim()}>
                    Agregar
                  </Button>
                </div>
              </div>
            </Field>
          </DrawerSection>

          {/* Empresa */}
          <DrawerSection title="Empresa" icon={Briefcase} contentClassName="space-y-4">
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <Field label="Industria" data-edit-field="industry" description={hubspotNote('industry')}>
                <SearchableSelect
                  options={buildIndustryOptions(form.industry)}
                  value={form.industry}
                  onValueChange={(v) => set('industry', v)}
                  placeholder="Seleccionar industria"
                  searchPlaceholder="Buscar industria…"
                  emptyMessage="No hay industrias con ese nombre."
                  compact
                  />
              </Field>
              <Field label="Tamaño de empresa" data-edit-field="company_size" description={hubspotNote('company_size')}>
                <Select
                  value={form.company_size}
                  onValueChange={(v) => set('company_size', v ?? '')}
                >
                  <SelectTrigger className="w-full">
                    <SelectValue placeholder="Número de empleados" />
                  </SelectTrigger>
                  <SelectContent className="!w-auto min-w-[var(--anchor-width)]">
                    {COMPANY_SIZES.map((s) => (
                      <SelectItem key={s} value={s}>
                        {s}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Field>
            </div>
          </DrawerSection>

          {/* Ubicación */}
          <DrawerSection title="Ubicación" icon={MapPin} contentClassName="space-y-4">
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <Field label="País" data-edit-field="country" description={hubspotNote('country')}>
                <Select
                  value={form.country_code}
                  onValueChange={(v) => set('country_code', v ?? '')}
                >
                  <SelectTrigger className="w-full">
                    {form.country_code ? (
                      <span className="flex items-center gap-2 text-sm">
                        <span className="text-base leading-none">
                          {getFlagEmoji(form.country_code)}
                        </span>
                        <span>{selectedCountry?.name}</span>
                      </span>
                    ) : (
                      <SelectValue placeholder="Seleccionar país" />
                    )}
                  </SelectTrigger>
                  <SelectContent className="!w-auto min-w-[var(--anchor-width)]">
                    {LATAM_COUNTRIES.map((c) => (
                      <SelectItem key={c.code} value={c.code}>
                        <span className="flex items-center gap-2">
                          <span className="text-base leading-none">
                            {getFlagEmoji(c.code)}
                          </span>
                          <span>{c.name}</span>
                        </span>
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Field>
              <Field label="Ciudad">
                <Input
                  id="edit-city"
                  placeholder="Bogotá, CDMX, São Paulo…"
                  value={form.city}
                  onChange={(e) => set('city', e.target.value)}
                />
              </Field>
            </div>
            <Field label="Departamento / Estado / Provincia">
              <Input
                id="edit-region"
                placeholder="Cundinamarca, Jalisco, São Paulo…"
                value={form.region}
                onChange={(e) => set('region', e.target.value)}
              />
            </Field>
          </DrawerSection>

          {/* Identificación fiscal */}
          <DrawerSection title="Identificación fiscal" icon={Hash} contentClassName="space-y-4">
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <Field label="Tipo de identificador">
                <Select
                  value={form.tax_identifier_type}
                  onValueChange={(v) => set('tax_identifier_type', v ?? '')}
                >
                  <SelectTrigger className="w-full">
                    <SelectValue placeholder="NIT, RFC, RUT…" />
                  </SelectTrigger>
                  <SelectContent className="!w-auto min-w-[var(--anchor-width)]">
                    {(
                      Object.entries(TAX_IDENTIFIER_TYPE_LABELS) as [
                        TaxIdentifierType,
                        string,
                      ][]
                    ).map(([key, label]) => (
                      <SelectItem key={key} value={key}>
                        {label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Field>
              <Field label="Número" data-edit-field="tax_identifier">
                <Input
                  id="edit-tax-number"
                  placeholder="Número de identificación"
                  value={form.tax_identifier}
                  onChange={(e) => set('tax_identifier', e.target.value)}
                />
              </Field>
            </div>
          </DrawerSection>

          {/* Asignación */}
          <DrawerSection title="Asignación" icon={User} contentClassName="space-y-4">
            {users.length > 0 && (
              <Field label="Responsable">
                <Select
                  value={form.owner_id}
                  onValueChange={(v) => set('owner_id', v ?? '')}
                >
                  <SelectTrigger className="w-full">
                    {form.owner_id ? (
                      <span className="flex items-center gap-2 text-sm">
                        <span className="flex h-5 w-5 items-center justify-center rounded-full bg-primary/10 text-xs font-semibold text-primary">
                          {(
                            users.find((u) => u.id === form.owner_id)?.full_name ?? 'U'
                          )
                            .charAt(0)
                            .toUpperCase()}
                        </span>
                        <span>
                          {users.find((u) => u.id === form.owner_id)?.full_name ??
                            users.find((u) => u.id === form.owner_id)?.email}
                        </span>
                      </span>
                    ) : (
                      <SelectValue placeholder="Sin asignar" />
                    )}
                  </SelectTrigger>
                  <SelectContent className="!w-auto min-w-[var(--anchor-width)]">
                    {users.map((u) => (
                      <SelectItem key={u.id} value={u.id}>
                        <span className="flex items-center gap-2">
                          <span className="flex h-5 w-5 items-center justify-center rounded-full bg-muted text-xs font-semibold">
                            {(u.full_name ?? u.email).charAt(0).toUpperCase()}
                          </span>
                          <span>{u.full_name ?? u.email}</span>
                        </span>
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Field>
            )}
            <Field label="Notas">
              <Textarea
                id="edit-notes"
                placeholder="Contexto, señales de compra, próximos pasos…"
                value={form.notes}
                onChange={(e) => set('notes', e.target.value)}
                rows={3}
              />
            </Field>
          </DrawerSection>
        </form>
      )}
    </DrawerShell>
  );
}
