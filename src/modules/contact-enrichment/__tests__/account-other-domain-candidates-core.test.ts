// Propuesta 01-12 — «Posibles contactos con otros dominios» (núcleo puro).
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  OTHER_DOMAIN_COPY,
  classifyOtherDomainEmailSearch,
  groupOtherDomainCandidatesByDomain,
  isOtherDomainCandidateMetadata,
  markOtherDomainEmailNotFound,
  readOtherDomainInfo,
  readRecoveredFrom,
  selectAccountOtherDomainCandidates,
} from '../account-other-domain-candidates-core';
import type { ContactCandidateStatus } from '../types';

function cand(id: string, domain: string, opts: { status?: ContactCandidateStatus; account?: string; created?: string; company?: string } = {}) {
  return {
    id,
    status: opts.status ?? ('other_domain_pending' as ContactCandidateStatus),
    account_id: opts.account ?? 'acc-1',
    created_at: opts.created ?? '2026-12-01T00:00:00Z',
    enrichment_metadata: { other_domain: { domain, lusha_company_name: opts.company ?? null, found_at: '2026-12-01T00:00:00Z' } },
  };
}

describe('selección y agrupación', () => {
  it('sólo `other_domain_pending` de la empresa, sin repetidos, lo más reciente primero', () => {
    const rows = [
      cand('a', 'x.com', { created: '2026-12-01T00:00:00Z' }),
      cand('b', 'x.com', { created: '2026-12-02T00:00:00Z' }),
      cand('a', 'x.com'),
      cand('c', 'y.com', { status: 'pending_review' }),
      cand('d', 'y.com', { account: 'acc-2' }),
    ];
    assert.deepEqual(selectAccountOtherDomainCandidates(rows, 'acc-1').map((c) => c.id), ['b', 'a']);
  });

  it('agrupa por dominio con la empresa según Lusha; el de más personas primero', () => {
    const groups = groupOtherDomainCandidatesByDomain([
      cand('a', 'castro.red', { company: 'Castro Red SpA' }),
      cand('b', 'otra.com'),
      cand('c', 'castro.red'),
    ]);
    assert.deepEqual(groups.map((g) => [g.domain, g.lushaCompanyName, g.candidates.length]), [
      ['castro.red', 'Castro Red SpA', 2],
      ['otra.com', null, 1],
    ]);
    assert.equal(OTHER_DOMAIN_COPY.groupLabel('castro.red', 'Castro Red SpA', 4), 'castro.red (Castro Red SpA, según Lusha) — 4 personas');
  });
});

describe('metadata', () => {
  it('lee el bloque y marca «Correo no encontrado» con fecha', () => {
    const meta = { other_domain: { domain: 'x.com' }, has_work_email: true };
    assert.equal(isOtherDomainCandidateMetadata(meta), true);
    assert.equal(isOtherDomainCandidateMetadata({}), false);
    const marked = markOtherDomainEmailNotFound(meta, '2026-12-02T10:00:00Z');
    const info = readOtherDomainInfo(marked);
    assert.equal(info?.emailNotFoundAt, '2026-12-02T10:00:00Z');
    assert.equal(info?.lushaHasEmail, true);
    assert.equal(info?.domain, 'x.com');
  });

  it('lee el registro recuperado (6.6)', () => {
    const r = readRecoveredFrom({
      recovered_from: { candidate_id: 'c1', account_name: 'Empresa A', discarded_at: '2026-11-20', recovered_fields: ['phone'], previous_email_secondary: 'a@a.com' },
    });
    assert.deepEqual(r, { candidateId: 'c1', accountName: 'Empresa A', discardedAt: '2026-11-20', recoveredFields: ['phone'], previousEmailSecondary: 'a@a.com' });
  });
});

describe('«Buscar correo»', () => {
  it('con correo → found (pasa a «Por revisar»); sin correo → not_found; error → failed', () => {
    assert.equal(classifyOtherDomainEmailSearch({ ok: true, status: 'completed', emailAvailable: true }), 'found');
    assert.equal(classifyOtherDomainEmailSearch({ ok: false, status: 'not_found', emailAvailable: false }), 'not_found');
    assert.equal(classifyOtherDomainEmailSearch({ ok: false, status: 'provider_error', emailAvailable: false }), 'failed');
  });
});

describe('readOtherDomainInfo — pedido B con correo de otra empresa (QA 02-12)', () => {
  it('marca el caso y trae la empresa de la página de LinkedIn', () => {
    const info = readOtherDomainInfo({
      other_domain: {
        domain: 'amarilo.com',
        lusha_company_name: null,
        linkedin_company_name: 'Hunter Douglas Colombia',
        reason: 'linkedin_fallback_email_other_company',
        found_at: '2026-12-02T15:09:39Z',
        email_search: { status: 'found', at: '2026-12-02T15:09:39Z' },
      },
    });
    assert.equal(info?.emailFromOtherCompany, true);
    assert.equal(info?.linkedinCompanyName, 'Hunter Douglas Colombia');
    assert.equal(info?.emailNotFoundAt, null);
    assert.match(OTHER_DOMAIN_COPY.noticeEmailOtherCompany(info!.domain, info!.linkedinCompanyName), /amarilo\.com.*ya no trabaje aquí/);
  });

  it('un otro-dominio normal (pedido A) no se marca', () => {
    const info = readOtherDomainInfo({ other_domain: { domain: 'castro.red', lusha_company_name: 'Castro Red' } });
    assert.equal(info?.emailFromOtherCompany, false);
  });
});
