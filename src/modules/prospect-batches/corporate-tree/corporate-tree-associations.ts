/**
 * Agente 1 · Búsqueda en árbol — cómo se ve el árbol de una empresa en la ficha
 * (puro; compartido entre la ruta y la pestaña «Asociaciones»).
 */

import {
  CORPORATE_TREE_RELATION_LABELS,
  CORPORATE_TREE_RELATION_ORDER,
  isCorporateTreeRelation,
  normalizeTreeName,
  type CorporateTreeRelation,
} from './corporate-tree-types';
import type { CorporateTreeHubSpotFamily } from './corporate-tree-hubspot-family';

export type CorporateTreeRelationshipRecord = {
  batch_id: string;
  root_name: string;
  root_candidate_id: string | null;
  /** La cuenta desde la que se buscó el árbol, si se buscó desde una cuenta. */
  root_account_id?: string | null;
  related_candidate_id: string | null;
  related_name: string;
  related_country_code: string | null;
  relation_type: string;
  relation_detail: string | null;
  evidence_url: string | null;
  matched_hubspot_company_id: string | null;
  created_at: string;
};

export type CorporateTreeAssociationItem = {
  name: string;
  countryCode: string | null;
  candidateId: string | null;
  /** Estado del candidato en SellUp; `null` si no entró al lote. */
  status: string | null;
  hubspotCompanyId: string | null;
  /**
   * El Company ID de HubSpot para «Ver en HubSpot» (Bryan 09-12): el de la asociación, el de la
   * empresa del lote o el de su cuenta. Sólo lo usa el botón; la etiqueta sigue con `hubspotCompanyId`.
   */
  hubspotLinkId: string | null;
  relationDetail: string | null;
  evidenceUrl: string | null;
  /** Es la empresa cuya ficha se está mirando. */
  isSelf: boolean;
  /**
   * Propuesta 09-12 (árbol → ficha) — la cuenta de SellUp de esa empresa (en la que se convirtió
   * o de la que es duplicada): su nombre abre la ficha de cuenta.
   */
  accountId?: string | null;
};

export type CorporateTreeAssociationGroup = {
  relation: CorporateTreeRelation;
  label: string;
  items: CorporateTreeAssociationItem[];
};

export type CorporateTreeView = {
  batchId: string;
  rootName: string;
  /** Qué es esta empresa dentro del árbol. */
  selfRelation: CorporateTreeRelation | null;
  groups: CorporateTreeAssociationGroup[];
  createdAt: string;
};

export type CorporateTreeAssociationsResponse =
  | { available: true; trees: CorporateTreeView[]; hubspot?: CorporateTreeHubSpotFamily }
  /** La tabla no está (migración 148 sin aplicar) o no se pudo leer. */
  | { available: false; trees: []; hubspot?: CorporateTreeHubSpotFamily };

/** Una empresa del lote del árbol, para vincularla con su asociación. */
export type CorporateTreeBatchCandidateRef = {
  id: string;
  batch_id: string;
  name: string;
  country_code: string | null;
};

/**
 * Una asociación guardada sin empresa (no tenía web y quedó en «Descartadas»)
 * se vincula con la empresa que el rescate trajo después al MISMO lote con el
 * mismo nombre y país. Puro; no cambia las filas recibidas.
 */
export function linkTreeRecordsToCandidates<T extends CorporateTreeRelationshipRecord>(
  records: readonly T[],
  candidates: readonly CorporateTreeBatchCandidateRef[],
): T[] {
  const keyOf = (batchId: string, name: string, countryCode: string | null) =>
    `${batchId}|${normalizeTreeName(name)}|${(countryCode ?? '').toUpperCase()}`;
  const linked = new Set(records.map((r) => r.related_candidate_id).filter((id): id is string => !!id));
  const byKey = new Map<string, string>();
  for (const c of candidates) {
    const key = keyOf(c.batch_id, c.name, c.country_code);
    if (!linked.has(c.id) && !byKey.has(key)) byKey.set(key, c.id);
  }
  const taken = new Set<string>();
  return records.map((r) => {
    if (r.related_candidate_id || r.relation_type === 'root') return r;
    const id = byKey.get(keyOf(r.batch_id, r.related_name, r.related_country_code));
    if (!id || taken.has(id)) return r;
    taken.add(id);
    return { ...r, related_candidate_id: id };
  });
}

/**
 * Quién es «esta empresa» en el árbol: una ficha de «Por revisar» (su id) o una cuenta
 * (sus fichas convertidas, su HubSpot y los árboles que se buscaron desde ella).
 */
export type CorporateTreeSelf = {
  candidateIds: ReadonlySet<string>;
  hubspotCompanyId?: string | null;
  accountId?: string | null;
};

/** Un Company ID de HubSpot válido: sólo dígitos (hasta 20). */
const HUBSPOT_COMPANY_ID_RE = /^\d{1,20}$/;

/**
 * «Ver en HubSpot» (Bryan 09-12): el primer Company ID válido de los que se pasan, en orden
 * (asociación → empresa del lote → su cuenta). `null` si ninguno sirve.
 */
export function pickHubSpotLinkId(...ids: ReadonlyArray<string | number | null | undefined>): string | null {
  for (const raw of ids) {
    const id = raw === null || raw === undefined ? '' : String(raw).trim();
    if (HUBSPOT_COMPANY_ID_RE.test(id)) return id;
  }
  return null;
}

/**
 * Agrupa las filas por árbol (lote) y por rama, en el orden de siempre.
 * `hubspotIdByCandidateId`: el Company ID de HubSpot de cada empresa del lote (el suyo o el de su
 * cuenta), para el botón «Ver en HubSpot» de las filas que la asociación no trae con ID.
 */
export function buildCorporateTreeViews(
  records: readonly CorporateTreeRelationshipRecord[],
  selfOrCandidateId: string | CorporateTreeSelf,
  statusById: ReadonlyMap<string, string>,
  hubspotIdByCandidateId: ReadonlyMap<string, string> = new Map(),
  accountIdByCandidateId: ReadonlyMap<string, string> = new Map(),
): CorporateTreeView[] {
  const self: CorporateTreeSelf =
    typeof selfOrCandidateId === 'string' ? { candidateIds: new Set([selfOrCandidateId]) } : selfOrCandidateId;
  const isSelfRow = (r: CorporateTreeRelationshipRecord) =>
    (!!r.related_candidate_id && self.candidateIds.has(r.related_candidate_id)) ||
    (!!self.hubspotCompanyId && r.matched_hubspot_company_id === self.hubspotCompanyId);
  const byBatch = new Map<string, CorporateTreeRelationshipRecord[]>();
  for (const record of records) {
    if (!isCorporateTreeRelation(record.relation_type)) continue;
    byBatch.set(record.batch_id, [...(byBatch.get(record.batch_id) ?? []), record]);
  }

  const views: CorporateTreeView[] = [];
  for (const [batchId, rows] of byBatch) {
    const first = rows[0];
    const isRootSelf =
      (!!first.root_candidate_id && self.candidateIds.has(first.root_candidate_id)) ||
      (!!self.accountId && first.root_account_id === self.accountId);
    const selfRow = rows.find(isSelfRow);
    const groups = CORPORATE_TREE_RELATION_ORDER.map((relation) => ({
      relation,
      label: CORPORATE_TREE_RELATION_LABELS[relation],
      items: rows
        .filter((r) => r.relation_type === relation)
        .map((r) => ({
          name: r.related_name,
          countryCode: r.related_country_code,
          candidateId: r.related_candidate_id,
          status: r.related_candidate_id ? statusById.get(r.related_candidate_id) ?? null : null,
          hubspotCompanyId: r.matched_hubspot_company_id,
          hubspotLinkId: pickHubSpotLinkId(
            r.matched_hubspot_company_id,
            r.related_candidate_id ? hubspotIdByCandidateId.get(r.related_candidate_id) : null,
          ),
          relationDetail: r.relation_detail,
          evidenceUrl: r.evidence_url,
          isSelf: isSelfRow(r),
          accountId: r.related_candidate_id ? (accountIdByCandidateId.get(r.related_candidate_id) ?? null) : null,
        }))
        .sort((a, b) => a.name.localeCompare(b.name, 'es')),
    })).filter((g) => g.items.length > 0);
    views.push({
      batchId,
      rootName: first.root_name,
      selfRelation: isRootSelf ? 'root' : selfRow && isCorporateTreeRelation(selfRow.relation_type) ? selfRow.relation_type : null,
      groups,
      createdAt: rows.reduce((latest, r) => (r.created_at > latest ? r.created_at : latest), first.created_at),
    });
  }
  return views.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

/** Texto corto del estado de una empresa del árbol. */
export function describeCorporateTreeItemStatus(item: Pick<CorporateTreeAssociationItem, 'status' | 'hubspotCompanyId'>): string {
  if (item.hubspotCompanyId) return 'Ya en HubSpot';
  switch (item.status) {
    case 'needs_review':
      return 'Por revisar';
    case 'approved':
    case 'converted_to_account':
      return 'Aprobada';
    case 'discarded':
      return 'Descartada';
    case 'duplicate':
      return 'Ya en SellUp';
    case null:
      return 'No entró al lote';
    default:
      return 'En revisión';
  }
}
