/**
 * Tests — LinkedIn de la empresa verificado (AGENT1-CLAUDE-LINKEDIN-1). Sin red.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { verifyLinkedInCompany } from '../linkedin-verifier';

const base = {
  officialSiteLinks: [] as string[],
  searchResultUrls: [] as string[],
  companyName: 'Clínica San Felipe',
  companyDomain: 'clinicasanfelipe.com',
  countryCode: 'PE',
};

describe('verifyLinkedInCompany', () => {
  it('acepta la página que el sitio oficial enlaza', () => {
    const r = verifyLinkedInCompany({
      ...base,
      claimedUrl: 'https://pe.linkedin.com/company/clinica-san-felipe/',
      officialSiteLinks: ['https://www.linkedin.com/company/clinica-san-felipe'],
    });
    assert.equal(r.linkedin?.source, 'website_social_link');
    assert.equal(r.linkedin?.url, 'https://www.linkedin.com/company/clinica-san-felipe');
  });

  it('sin propuesta de Claude, usa el único enlace del sitio oficial (costo cero)', () => {
    const r = verifyLinkedInCompany({
      ...base,
      claimedUrl: null,
      officialSiteLinks: ['https://www.linkedin.com/company/clinica-san-felipe'],
    });
    assert.equal(r.linkedin?.slug, 'clinica-san-felipe');
  });

  it('acepta un resultado de búsqueda cuyo slug coincide con la empresa', () => {
    const r = verifyLinkedInCompany({
      ...base,
      claimedUrl: 'https://www.linkedin.com/company/clinica-san-felipe',
      searchResultUrls: ['https://pe.linkedin.com/company/clinica-san-felipe'],
    });
    assert.equal(r.linkedin?.source, 'provided_search_result');
  });

  it('descarta una URL que Claude escribió sin fuente', () => {
    const r = verifyLinkedInCompany({ ...base, claimedUrl: 'https://www.linkedin.com/company/clinica-san-felipe' });
    assert.equal(r.linkedin, null);
    assert.equal(r.rejected?.reason, 'linkedin_url_without_source');
  });

  it('descarta un perfil personal (/in/)', () => {
    const r = verifyLinkedInCompany({ ...base, claimedUrl: 'https://www.linkedin.com/in/juan-perez' });
    assert.equal(r.linkedin, null);
    assert.equal(r.rejected?.reason, 'not_a_linkedin_company_page');
  });

  it('descarta un resultado de búsqueda de OTRA empresa', () => {
    const r = verifyLinkedInCompany({
      ...base,
      claimedUrl: 'https://www.linkedin.com/company/banco-de-credito',
      searchResultUrls: ['https://www.linkedin.com/company/banco-de-credito'],
    });
    assert.equal(r.linkedin, null);
  });

  it('guarda la dirección rechazada para poder revisarla', () => {
    const r = verifyLinkedInCompany({
      ...base,
      claimedUrl: 'https://www.linkedin.com/company/banco-de-credito',
      searchResultUrls: ['https://www.linkedin.com/company/banco-de-credito'],
    });
    assert.equal(r.rejected?.url, 'https://www.linkedin.com/company/banco-de-credito');
  });
});

describe('verifyLinkedInCompany · nombre escrito de otra forma (Oasis, 10-12)', () => {
  const found = (companyName: string, companyDomain: string, url: string, extra: Record<string, unknown> = {}) =>
    verifyLinkedInCompany({
      officialSiteLinks: [],
      searchResultUrls: [url],
      companyName,
      companyDomain,
      countryCode: 'MX',
      claimedUrl: url,
      ...extra,
    });

  it('acepta el nombre escrito todo junto: «oasishotels» para «Oasis Hotels & Resorts»', () => {
    const r = found('Oasis Hotels & Resorts', 'oasishoteles.com', 'https://www.linkedin.com/company/oasishotels');
    assert.equal(r.linkedin?.slug, 'oasishotels');
  });

  it('acepta la dirección igual al dominio: «oasishoteles»', () => {
    const r = found('Oasis Hotels & Resorts', 'oasishoteles.com', 'https://www.linkedin.com/company/oasishoteles');
    assert.equal(r.linkedin?.slug, 'oasishoteles');
  });

  it('ignora palabras genéricas de la razón social: «agricola-cato» para «SOCIEDAD AGRICOLA CATO S.A.»', () => {
    const r = found('SOCIEDAD AGRICOLA CATO S.A.', 'agricolacato.com', 'https://www.linkedin.com/company/agricola-cato');
    assert.equal(r.linkedin?.slug, 'agricola-cato');
  });

  it('acepta el mismo usuario que el sitio oficial usa en Facebook, Instagram o X', () => {
    const r = found('Grupo Lucky', 'grupolucky.com', 'https://www.linkedin.com/company/luckyperu', {
      officialSiteSocialHandles: ['luckyperu', 'grupolucky'],
    });
    assert.equal(r.linkedin?.slug, 'luckyperu');
  });

  it('sigue rechazando otra empresa que sólo comparte la primera palabra', () => {
    assert.equal(
      found('Oasis Hotels & Resorts', 'oasishoteles.com', 'https://www.linkedin.com/company/oasis-consulting').linkedin,
      null,
    );
    assert.equal(
      found('Grupo Lucky', 'grupolucky.com', 'https://www.linkedin.com/company/grupo-bimbo', {
        officialSiteSocialHandles: ['grupolucky'],
      }).linkedin,
      null,
    );
  });

  it('compartir sólo una palabra genérica no es coincidir: «grupo-nutresa» no es «Grupo Mariposa»', () => {
    assert.equal(found('Grupo Mariposa', 'grupomariposa.com', 'https://www.linkedin.com/company/grupo-nutresa').linkedin, null);
    assert.equal(found('Industrias Michelin', 'michelin.com.mx', 'https://www.linkedin.com/company/industrias-bachoco').linkedin, null);
    assert.equal(found('Grupo Mariposa', 'grupomariposa.com', 'https://www.linkedin.com/company/grupo-mariposa').linkedin?.slug, 'grupo-mariposa');
  });

  it('un usuario de redes demasiado corto o genérico no alcanza', () => {
    const r = found('Grupo Lucky', 'grupolucky.com', 'https://www.linkedin.com/company/home', {
      officialSiteSocialHandles: ['home'],
    });
    assert.equal(r.linkedin, null);
  });
});

