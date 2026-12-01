/**
 * AGENT1-HUBSPOT-CONTACTS-REVIEW + HUBSPOT-RECORD-LINKS (Bryan 01-12).
 *
 * Empresa › Contactos › «Contactos en HubSpot» con la misma interacción que «Contactos de otras
 * fuentes»:
 *  - el nombre abre la ficha del 2A: usa el candidato abierto que ya existía o crea uno, sin
 *    duplicar (ni con dos clics a la vez);
 *  - «Aprobar» es el «Traer» de siempre;
 *  - «Rechazar» pide motivo, usa el rechazo de siempre y saca el contacto del bloque;
 *  - «Primero HubSpot» no vuelve a ofrecer a quien se rechazó en esa empresa.
 * Y los enlaces a HubSpot usan `/contacts/{portal}/record/0-1|0-2/{id}`; sin portal no hay enlace.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';

import {
  HUBSPOT_REVIEW_MESSAGES,
  buildHubSpotReviewCandidateRow,
  openCandidatesFor,
  runOpenHubSpotContactForReview,
  runRejectHubSpotContact,
  summarizeHubSpotReviewStatuses,
  type HubSpotContactReviewDeps,
  type HubSpotReviewCandidateRow,
} from '../hubspot-contact-review-core';
import { HUBSPOT_LOOKUP_IMPORT_ENTRY_MODE, type HubSpotContactToImport } from '../hubspot-contact-import-core';
import { hubspotCompanyUrl, hubspotContactUrl } from '../../../components/contact-enrichment/hubspot-company-url';
import { selectHubSpotFirstCandidates } from '../../../server/agents/contact-enrichment-toolkit/hubspot-first-core';
import type { ExistingContactSnapshot } from '../types';

const ROOT = path.resolve(__dirname, '../../../..');
const read = (rel: string) => readFileSync(path.join(ROOT, rel), 'utf8');

const ACC = '11111111-1111-4111-8111-111111111111';
const OTHER_ACC = '22222222-2222-4222-8222-222222222222';
const HS = '35207251';

function row(overrides: Partial<HubSpotReviewCandidateRow> & { id: string }): HubSpotReviewCandidateRow {
  return {
    status: 'pending_review',
    hubspotContactId: HS,
    runAccountId: ACC,
    enrichmentMetadata: {},
    createdAt: '2026-12-01T10:00:00Z',
    ...overrides,
  };
}

const HS_CONTACT: HubSpotContactToImport = {
  hubspotContactId: HS,
  firstName: 'Carolina',
  lastName: 'Temprano',
  fullName: 'Carolina Temprano',
  email: 'carolina.temprano@citi.com',
  linkedinUrl: null,
  jobTitle: 'CHRO',
};

interface Calls {
  runs: number;
  inserted: Array<ReturnType<typeof buildHubSpotReviewCandidateRow>>;
  discarded: Array<{ runId: string | null; candidateId: string | null }>;
  rejected: Array<{ id: string; reason: string }>;
  hubspotReads: number;
}

function deps(opts: {
  contactId?: string | null;
  rows?: HubSpotReviewCandidateRow[];
  /** Lo que devuelve la segunda lectura (tras crear). Por defecto: las filas + la creada. */
  rowsAfterCreate?: (created: string) => HubSpotReviewCandidateRow[];
  rejectOk?: boolean;
  hubspotContact?: HubSpotContactToImport | null;
}): { deps: HubSpotContactReviewDeps; calls: Calls } {
  const calls: Calls = { runs: 0, inserted: [], discarded: [], rejected: [], hubspotReads: 0 };
  let createdId: string | null = null;
  const d: HubSpotContactReviewDeps = {
    findAccountContactId: async () => opts.contactId ?? null,
    loadCandidates: async () => {
      const base = opts.rows ?? [];
      if (!createdId) return base;
      return opts.rowsAfterCreate
        ? opts.rowsAfterCreate(createdId)
        : [...base, row({ id: createdId, createdAt: '2026-12-01T12:00:00Z' })];
    },
    loadAccount: async (id) => ({ id, name: 'Citigroup Inc', domain: 'citi.com', countryCode: 'CO', hubspotCompanyId: '999' }),
    readHubSpotContact: async () => {
      calls.hubspotReads += 1;
      return opts.hubspotContact === undefined ? HS_CONTACT : opts.hubspotContact;
    },
    createRun: async () => {
      calls.runs += 1;
      return 'run-new';
    },
    insertCandidate: async (candidateRow) => {
      calls.inserted.push(candidateRow);
      createdId = 'cand-new';
      return createdId;
    },
    discardCreated: async (input) => {
      calls.discarded.push(input);
    },
    rejectCandidate: async (id, reason) => {
      calls.rejected.push({ id, reason });
      return opts.rejectOk === false ? { ok: false, error: 'boom' } : { ok: true };
    },
  };
  return { deps: d, calls };
}

const INPUT = { accountId: ACC, triggeredBy: 'user-1', hubspotContactId: HS };

describe('Contactos en HubSpot — abrir para revisar', () => {
  it('ya está en SellUp en la empresa: abre el contacto, no crea candidato', async () => {
    const { deps: d, calls } = deps({ contactId: 'contact-1' });
    const result = await runOpenHubSpotContactForReview(INPUT, d);
    assert.deepEqual(result, { status: 'contact', contactId: 'contact-1' });
    assert.equal(calls.runs, 0);
    assert.equal(calls.inserted.length, 0);
  });

  it('ya hay un candidato «Por revisar» de esa persona en la empresa: abre ése (sin duplicar)', async () => {
    const { deps: d, calls } = deps({ rows: [row({ id: 'cand-old' })] });
    const result = await runOpenHubSpotContactForReview(INPUT, d);
    assert.deepEqual(result, { status: 'candidate', candidateId: 'cand-old', created: false });
    assert.equal(calls.inserted.length, 0);
    assert.equal(calls.hubspotReads, 0, 'no lee HubSpot si no hay que crear');
  });

  it('un «Posible duplicado» también cuenta como abierto', async () => {
    const { deps: d, calls } = deps({ rows: [row({ id: 'cand-dup', status: 'duplicate' })] });
    const result = await runOpenHubSpotContactForReview(INPUT, d);
    assert.equal(result.status === 'candidate' && result.candidateId, 'cand-dup');
    assert.equal(calls.inserted.length, 0);
  });

  it('candidatos de OTRA empresa o reasignados fuera no cuentan; reasignados a ésta, sí', async () => {
    const elsewhere = row({ id: 'cand-other', runAccountId: OTHER_ACC });
    const moved = (accountId: string) => ({
      company_reassignment: { version: 1, account_id: accountId, company_name: 'Otra empresa' },
    });
    const movedOut = row({ id: 'cand-out', enrichmentMetadata: moved(OTHER_ACC) });
    const movedIn = row({ id: 'cand-in', runAccountId: OTHER_ACC, enrichmentMetadata: moved(ACC) });
    assert.deepEqual(
      openCandidatesFor([elsewhere, movedOut], ACC, HS).map((r) => r.id),
      [],
    );
    assert.deepEqual(
      openCandidatesFor([elsewhere, movedOut, movedIn], ACC, HS).map((r) => r.id),
      ['cand-in'],
    );
  });

  it('sin candidato: crea la corrida interna oculta y un candidato «Por revisar» de HubSpot', async () => {
    const { deps: d, calls } = deps({ rows: [] });
    const result = await runOpenHubSpotContactForReview(INPUT, d);
    assert.deepEqual(result, { status: 'candidate', candidateId: 'cand-new', created: true });
    assert.equal(calls.runs, 1);
    const inserted = calls.inserted[0];
    assert.equal(inserted.status, 'pending_review');
    assert.equal(inserted.source, 'hubspot');
    assert.equal(inserted.source_contact_id, HS);
    assert.equal(inserted.matched_hubspot_contact_id, HS);
    assert.equal(inserted.enrichment_metadata.hubspot_account_review, true);
    assert.equal(calls.discarded.length, 0);
  });

  it('un rechazado no se reabre: se crea uno nuevo «Por revisar»', async () => {
    const { deps: d, calls } = deps({ rows: [row({ id: 'cand-rej', status: 'discarded' })] });
    const result = await runOpenHubSpotContactForReview(INPUT, d);
    assert.equal(result.status === 'candidate' && result.candidateId, 'cand-new');
    assert.equal(calls.inserted.length, 1);
  });

  it('dos a la vez: gana el más antiguo y el recién creado se borra', async () => {
    const { deps: d, calls } = deps({
      rows: [],
      rowsAfterCreate: (created) => [
        row({ id: created, createdAt: '2026-12-01T12:00:00.500Z' }),
        row({ id: 'cand-first', createdAt: '2026-12-01T12:00:00.100Z' }),
      ],
    });
    const result = await runOpenHubSpotContactForReview(INPUT, d);
    assert.deepEqual(result, { status: 'candidate', candidateId: 'cand-first', created: false });
    assert.deepEqual(calls.discarded, [{ runId: 'run-new', candidateId: 'cand-new' }]);
  });

  it('el contacto ya no existe en HubSpot: error claro, nada creado', async () => {
    const { deps: d, calls } = deps({ rows: [], hubspotContact: null });
    const result = await runOpenHubSpotContactForReview(INPUT, d);
    assert.deepEqual(result, { status: 'error', error: HUBSPOT_REVIEW_MESSAGES.notFound });
    assert.equal(calls.runs, 0);
  });
});

describe('Contactos en HubSpot — rechazar', () => {
  it('con candidatos abiertos: rechaza ésos con el motivo (rechazo de siempre)', async () => {
    const { deps: d, calls } = deps({ rows: [row({ id: 'a' }), row({ id: 'b', status: 'duplicate' })] });
    const result = await runRejectHubSpotContact({ ...INPUT, reason: 'No es el cargo' }, d);
    assert.equal(result.ok, true);
    assert.deepEqual(calls.rejected, [
      { id: 'a', reason: 'No es el cargo' },
      { id: 'b', reason: 'No es el cargo' },
    ]);
    assert.equal(calls.inserted.length, 0);
  });

  it('sin candidato: lo crea y lo rechaza (queda en «Rechazados» del 2A)', async () => {
    const { deps: d, calls } = deps({ rows: [] });
    const result = await runRejectHubSpotContact({ ...INPUT, reason: 'No es el cargo' }, d);
    assert.equal(result.ok, true);
    assert.equal(calls.inserted.length, 1);
    assert.deepEqual(calls.rejected, [{ id: 'cand-new', reason: 'No es el cargo' }]);
    assert.equal(calls.discarded.length, 0);
  });

  it('ya estaba rechazado: no crea otro', async () => {
    const { deps: d, calls } = deps({ rows: [row({ id: 'r', status: 'discarded' })] });
    const result = await runRejectHubSpotContact({ ...INPUT, reason: 'Otro' }, d);
    assert.deepEqual(result, { ok: true, message: HUBSPOT_REVIEW_MESSAGES.alreadyRejected, rejected: 0 });
    assert.equal(calls.inserted.length, 0);
    assert.equal(calls.rejected.length, 0);
  });

  it('si el rechazo falla, no deja un «Por revisar» a medias', async () => {
    const { deps: d, calls } = deps({ rows: [], rejectOk: false });
    const result = await runRejectHubSpotContact({ ...INPUT, reason: 'Otro' }, d);
    assert.equal(result.ok, false);
    assert.deepEqual(calls.discarded, [{ runId: 'run-new', candidateId: 'cand-new' }]);
  });
});

describe('Contactos en HubSpot — estado en el bloque', () => {
  it('abierto gana sobre rechazado; duplicado sobre por revisar; otras empresas no cuentan', () => {
    const statuses = summarizeHubSpotReviewStatuses(
      [
        row({ id: '1', hubspotContactId: 'h1', status: 'discarded' }),
        row({ id: '2', hubspotContactId: 'h1', status: 'pending_review' }),
        row({ id: '3', hubspotContactId: 'h2', status: 'discarded' }),
        row({ id: '4', hubspotContactId: 'h3', status: 'pending_review' }),
        row({ id: '5', hubspotContactId: 'h3', status: 'duplicate' }),
        row({ id: '6', hubspotContactId: 'h4', status: 'discarded', runAccountId: OTHER_ACC }),
        row({ id: '7', hubspotContactId: 'h5', status: 'approved' }),
      ],
      ACC,
    );
    assert.deepEqual(statuses, { h1: 'pending_review', h2: 'rejected', h3: 'duplicate' });
  });

  it('la corrida interna es la de «Traer» (oculta en el historial)', () => {
    const src = read('src/modules/contact-enrichment/hubspot-contact-review-core.ts');
    assert.match(src, /buildHubSpotLookupImportRunRow/);
    assert.equal(HUBSPOT_LOOKUP_IMPORT_ENTRY_MODE, 'hubspot_lookup_import');
  });
});

describe('Primero HubSpot — no vuelve a ofrecer a quien se rechazó en la empresa', () => {
  const contact = (id: string): ExistingContactSnapshot => ({
    id,
    source: 'hubspot',
    fullName: 'Ana Pérez',
    firstName: 'Ana',
    lastName: 'Pérez',
    email: `${id}@empresa.com`,
    phone: null,
    linkedinUrl: null,
    title: 'Gerente de Recursos Humanos',
    completeness: { hasEmail: true, hasPhone: false, hasLinkedin: false },
  });

  it('salta los IDs rechazados y los cuenta aparte', () => {
    const result = selectHubSpotFirstCandidates({
      hubspotContacts: [contact('h1'), contact('h2')],
      sellupContacts: [],
      alreadyInRunHubspotIds: new Set(),
      rejectedHubspotIds: new Set(['h1']),
    });
    assert.deepEqual(result.rows.map((r) => r.source_contact_id), ['h2']);
    assert.equal(result.skippedRejected, 1);
  });

  it('la etapa lee los rechazados de la empresa y el desglose sólo lo menciona si hubo', () => {
    const src = read('src/server/agents/contact-enrichment-toolkit/hubspot-first-stage.server.ts');
    assert.match(src, /loadRejectedHubspotIdsForAccount/);
    assert.match(src, /\.eq\('status', 'discarded'\)/);
    assert.match(src, /skippedRejected > 0 \? \{ rejected: selection\.skippedRejected \} : \{\}/);
  });
});

describe('HUBSPOT-RECORD-LINKS — enlaces a HubSpot', () => {
  it('contacto: /contacts/{portal}/record/0-1/{id} (caso Carolina Temprano)', () => {
    assert.equal(hubspotContactUrl('35207251', '3296735'), 'https://app.hubspot.com/contacts/3296735/record/0-1/35207251');
  });
  it('empresa: /contacts/{portal}/record/0-2/{id}', () => {
    assert.equal(hubspotCompanyUrl('111', '3296735'), 'https://app.hubspot.com/contacts/3296735/record/0-2/111');
  });
  it('sin portal o sin id no hay enlace (la ruta sin portal no abre nada)', () => {
    assert.equal(hubspotContactUrl('35207251', null), null);
    assert.equal(hubspotContactUrl('35207251', '  '), null);
    assert.equal(hubspotContactUrl('  ', '3296735'), null);
    assert.equal(hubspotCompanyUrl('111', undefined), null);
  });

  it('ningún enlace a HubSpot se arma con portal null ni con la ruta vieja', () => {
    const files = [
      'src/components/contacts/contact-detail-sheet.tsx',
      'src/components/accounts/account-detail-sheet.tsx',
      'src/components/hubspot/hubspot-page-panels.tsx',
      'src/components/prospect-batches/duplicate-match-link.ts',
      'src/server/prospect-batches/tax-identifier-lookup.ts',
      'src/server/agents/prospecting-toolkit/hubspot-duplicate-checker.ts',
    ];
    for (const file of files) {
      const src = read(file);
      assert.doesNotMatch(src, /hubspot(Contact|Company)Url\([^)]*,\s*null\)/, file);
      assert.doesNotMatch(src, /app\.hubspot\.com\/contacts\/(contacts|companies)\//, file);
      assert.doesNotMatch(src, /app\.hubspot\.com\/contacts\/\$\{[^}]+\}\/(contact|company)\//, file);
    }
  });

  it('el portal se pide una vez por la ruta de consulta (no por una acción del servidor)', () => {
    assert.match(read('src/app/api/hubspot-lookup/route.ts'), /case 'portal':/);
    assert.match(read('src/modules/hubspot-lookup/client.ts'), /op: 'portal'/);
  });
});

describe('Cableado de la pantalla', () => {
  it('«Contactos en HubSpot» de la empresa: Aprobar, Rechazar con motivo y clic en el nombre', () => {
    const section = read('src/components/hubspot/hubspot-contacts-section.tsx');
    assert.match(section, /approve: 'Aprobar'/);
    assert.match(section, /reject: 'Rechazar'/);
    assert.match(section, /review\.onReject\?\.\(contact, reason\)/);
    assert.match(section, /review\.onOpen\?\.\(contact\)/);
    const container = read('src/components/accounts/account-hubspot-contacts-review.tsx');
    assert.match(container, /openHubSpotContactForReview\(accountId, contact\.id\)/);
    assert.match(container, /rejectHubSpotContactFromAccount\(accountId, contact\.id, reason\)/);
    assert.match(container, /importHubSpotContact\(contact\.id, hubspotCompanyId, accountId\)/);
    assert.match(container, /ContactCandidateDetailSheet/);
    assert.match(container, /BAR_REJECTION_REASONS/);
  });

  it('el panel y la página de la empresa montan la misma pieza', () => {
    assert.match(read('src/components/accounts/account-detail-sheet.tsx'), /<AccountHubSpotContactsReview/);
    assert.match(read('src/components/hubspot/hubspot-page-panels.tsx'), /<AccountHubSpotContactsReview/);
  });

  it('el bloque recibe el estado en el 2A desde la lectura de contactos de la empresa', () => {
    assert.match(read('src/modules/hubspot-lookup/lookup.server.ts'), /readAccountHubSpotReviewStatuses\(accountId\)/);
  });

  it('«Ver en HubSpot» junto a los datos de contacto: panel lateral y página', () => {
    assert.match(
      read('src/components/contacts/contact-detail-sheet.tsx'),
      /action=\{<ViewContactInHubSpotButton hubspotContactId=\{contact\.hubspot_contact_id\} \/>\}/,
    );
    assert.match(
      read('src/app/(sellup)/contacts/[contactId]/page.tsx'),
      /actions=\{<ViewContactInHubSpotButton hubspotContactId=\{contact\.hubspot_contact_id\} \/>\}/,
    );
    const button = read('src/components/hubspot/view-in-hubspot-button.tsx');
    assert.match(button, /VIEW_IN_HUBSPOT_LABEL = 'Ver en HubSpot'/);
    assert.match(button, /variant="outline"/);
    assert.match(button, /if \(!href\) return null;/);
  });
});
