/**
 * Pestaña «Árbol» · las asociaciones que la empresa YA tiene en HubSpot (dueña 04-12).
 *
 * Si la empresa está en HubSpot, su ficha puede tener empresas asociadas: su matriz, sus
 * filiales u otras con una etiqueta propia. Se leen de HubSpot (sólo lectura) y se muestran
 * en la pestaña «Árbol» junto a lo que encontró la búsqueda en árbol.
 *
 * Quién es matriz y quién filial se decide por `hs_parent_company_id` de cada ficha (es la
 * relación padre/hija de HubSpot, sin ambigüedad); lo demás queda como «asociada», con su
 * etiqueta si la tiene. Puro: sin red ni base de datos.
 */

export type CorporateTreeHubSpotRelation = 'parent' | 'child' | 'associated';

export type CorporateTreeHubSpotItem = {
  hubspotCompanyId: string;
  name: string;
  domain: string | null;
  country: string | null;
  relation: CorporateTreeHubSpotRelation;
  /** Etiqueta propia de la asociación en HubSpot («Socio», «Distribuidor»…), si la tiene. */
  label: string | null;
  /** Etapa del ciclo de vida en HubSpot («Cliente», «Lead»…). */
  lifecycle: string | null;
  ownerName: string | null;
  /** La empresa de SellUp con esa ficha, si la persona puede verla. */
  sellupAccountId: string | null;
};

export type CorporateTreeHubSpotFamily =
  /** La empresa no está en HubSpot (o no se sabe su ficha). */
  | { status: 'none' }
  /** HubSpot no respondió. */
  | { status: 'unavailable' }
  | { status: 'ok'; hubspotCompanyId: string; items: CorporateTreeHubSpotItem[] };

/** Una asociación tal como la devuelve HubSpot (v4): a qué empresa y con qué etiquetas. */
export type HubSpotCompanyAssociationRaw = {
  toObjectId: string;
  labels: string[];
};

/** Lo leído de cada ficha asociada. */
export type HubSpotAssociatedCompanyRaw = {
  id: string;
  name: string;
  domain: string | null;
  country: string | null;
  lifecycle: string | null;
  ownerId: string | null;
  parentCompanyId: string | null;
};

export const CORPORATE_TREE_HUBSPOT_RELATION_LABELS: Record<CorporateTreeHubSpotRelation, string> = {
  parent: 'Matriz en HubSpot',
  child: 'Filiales en HubSpot',
  associated: 'Otras asociadas en HubSpot',
};

const RELATION_ORDER: readonly CorporateTreeHubSpotRelation[] = ['parent', 'child', 'associated'];

/** Etiquetas de HubSpot que sólo repiten la relación padre/hija (ya se muestra como rama). */
const PARENT_CHILD_LABEL = /^(parent|child)( company)?$|^(empresa )?(matriz|principal|filial|secundaria|madre|hija)$/i;

/** Una línea de asociación v4 → id y etiquetas legibles (sin las de padre/hija). */
export function readHubSpotCompanyAssociations(body: unknown): HubSpotCompanyAssociationRaw[] {
  const results = (body as { results?: unknown } | null)?.results;
  if (!Array.isArray(results)) return [];
  const out = new Map<string, Set<string>>();
  for (const row of results as Array<{ toObjectId?: unknown; associationTypes?: unknown }>) {
    const id = row?.toObjectId !== undefined ? String(row.toObjectId) : '';
    if (!/^\d{1,20}$/.test(id)) continue;
    const labels = out.get(id) ?? new Set<string>();
    const types = Array.isArray(row.associationTypes) ? (row.associationTypes as Array<{ label?: unknown }>) : [];
    for (const type of types) {
      const label = typeof type?.label === 'string' ? type.label.trim() : '';
      if (label && !PARENT_CHILD_LABEL.test(label)) labels.add(label);
    }
    out.set(id, labels);
  }
  return [...out].map(([toObjectId, labels]) => ({ toObjectId, labels: [...labels] }));
}

/**
 * Las asociadas de la empresa `selfId`, clasificadas: su matriz (la que ella apunta como
 * padre), sus filiales (las que la apuntan a ella) y el resto. Ordenadas por rama y nombre.
 */
export function buildCorporateTreeHubSpotItems(input: {
  selfId: string;
  selfParentId: string | null;
  associations: readonly HubSpotCompanyAssociationRaw[];
  companies: readonly HubSpotAssociatedCompanyRaw[];
  ownerNames: ReadonlyMap<string, string>;
  sellupAccountIds: ReadonlyMap<string, string>;
}): CorporateTreeHubSpotItem[] {
  const labelsById = new Map(input.associations.map((a) => [a.toObjectId, a.labels]));
  const items: CorporateTreeHubSpotItem[] = [];
  const seen = new Set<string>();
  for (const company of input.companies) {
    if (company.id === input.selfId || seen.has(company.id)) continue;
    seen.add(company.id);
    const relation: CorporateTreeHubSpotRelation =
      input.selfParentId === company.id ? 'parent' : company.parentCompanyId === input.selfId ? 'child' : 'associated';
    const labels = labelsById.get(company.id) ?? [];
    items.push({
      hubspotCompanyId: company.id,
      name: company.name,
      domain: company.domain,
      country: company.country,
      relation,
      label: labels.length > 0 ? labels.join(', ') : null,
      lifecycle: company.lifecycle,
      ownerName: company.ownerId ? input.ownerNames.get(company.ownerId) ?? null : null,
      sellupAccountId: input.sellupAccountIds.get(company.id) ?? null,
    });
  }
  return items.sort(
    (a, b) => RELATION_ORDER.indexOf(a.relation) - RELATION_ORDER.indexOf(b.relation) || a.name.localeCompare(b.name, 'es'),
  );
}

/** Las asociadas de HubSpot agrupadas por rama, en orden (matriz, filiales, otras). */
export function groupCorporateTreeHubSpotItems(
  items: readonly CorporateTreeHubSpotItem[],
): Array<{ relation: CorporateTreeHubSpotRelation; label: string; items: CorporateTreeHubSpotItem[] }> {
  return RELATION_ORDER.map((relation) => ({
    relation,
    label: CORPORATE_TREE_HUBSPOT_RELATION_LABELS[relation],
    items: items.filter((i) => i.relation === relation),
  })).filter((g) => g.items.length > 0);
}

/** ¿Hay algo que mostrar en la pestaña «Árbol»? Sin árboles ni asociadas en HubSpot, no se muestra. */
export function hasCorporateTreeContent(data: {
  trees: readonly unknown[];
  hubspot?: CorporateTreeHubSpotFamily | null;
}): boolean {
  return data.trees.length > 0 || (data.hubspot?.status === 'ok' && data.hubspot.items.length > 0);
}
