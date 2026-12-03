/**
 * Ficha de empresa (propuesta 02-12) — editar y llevar a HubSpot lo que mejora la búsqueda.
 * Datos ficticios.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  accountProfileGaps,
  accountProfileHintText,
  appendHubSpotAdditionalDomains,
  canEditAccountProfile,
  employeesForHubSpot,
  mergeAccountAdditionalDomains,
  newAdditionalDomains,
  normalizeAdditionalDomainsInput,
  normalizeLinkedInCompanyInput,
  planHubSpotProfileEdit,
  sameLinkedInCompany,
} from '../account-profile-edit';
import { COMPANY_SIZES } from '../types';
import { accountEditHref, onAccountEditRequest, parseAccountEditParam, requestAccountEdit } from '../account-edit-request-link';

describe('quién puede editar', () => {
  it('admin (o alcance apagado): todas', () => {
    assert.equal(canEditAccountProfile(null, 'u-otro'), true);
    assert.equal(canEditAccountProfile(null, null), true);
  });
  it('BD / Growth: sólo las suyas', () => {
    assert.equal(canEditAccountProfile(['u-bd'], 'u-bd'), true);
    assert.equal(canEditAccountProfile(['u-bd'], 'u-otro'), false);
  });
  it('líder: las de su equipo', () => {
    const team = ['u-lider', 'u-bd1', 'u-bd2'];
    assert.equal(canEditAccountProfile(team, 'u-bd2'), true);
    assert.equal(canEditAccountProfile(team, 'u-de-otro-equipo'), false);
  });
  it('sin responsable: sólo admin', () => {
    assert.equal(canEditAccountProfile(['u-bd'], null), false);
  });
});

describe('LinkedIn', () => {
  it('acepta linkedin.com/company/… y guarda el enlace canónico', () => {
    const r = normalizeLinkedInCompanyInput('es.linkedin.com/company/Acme-Latam/');
    assert.deepEqual(r, { ok: true, url: 'https://www.linkedin.com/company/acme-latam' });
  });
  it('vacío → null', () => {
    assert.deepEqual(normalizeLinkedInCompanyInput('  '), { ok: true, url: null });
  });
  it('rechaza perfiles de persona y otros sitios', () => {
    assert.equal(normalizeLinkedInCompanyInput('linkedin.com/in/ana').ok, false);
    assert.equal(normalizeLinkedInCompanyInput('acme.com').ok, false);
    assert.equal(normalizeLinkedInCompanyInput('linkedin.com/school/uni').ok, false);
  });
  it('misma página con distinta forma', () => {
    assert.equal(sameLinkedInCompany('https://www.linkedin.com/company/acme/', 'linkedin.com/company/acme'), true);
    assert.equal(sameLinkedInCompany('linkedin.com/company/acme', 'linkedin.com/company/otra'), false);
  });
});

describe('otros dominios', () => {
  it('normaliza y rechaza genéricos, el principal y repetidos', () => {
    const r = normalizeAdditionalDomainsInput(
      ['https://www.Castro.red/contacto', 'gmail.com', 'comercialcastro.cl', 'castro.red', 'no es dominio'],
      'comercialcastro.cl',
    );
    assert.deepEqual(r.domains, ['castro.red']);
    assert.deepEqual(r.rejected.map((x) => x.reason), ['generic', 'primary', 'duplicate', 'invalid']);
  });
  it('sólo se suman (nunca se quitan)', () => {
    assert.deepEqual(mergeAccountAdditionalDomains(['a.com'], ['b.com', 'a.com']), ['a.com', 'b.com']);
    assert.deepEqual(newAdditionalDomains(['a.com'], ['a.com', 'b.com']), ['b.com']);
  });
  it('hs_additional_domains: al final, separados por «;», sin repetir', () => {
    assert.equal(appendHubSpotAdditionalDomains('kekoar.com;www.kekomx.com', ['kekomx.com', 'kekocl.com']), 'kekoar.com;www.kekomx.com;kekocl.com');
    assert.equal(appendHubSpotAdditionalDomains(null, ['a.com']), 'a.com');
  });
});

describe('empleados: el tope del rango', () => {
  it('cada rango de SellUp', () => {
    assert.deepEqual(
      COMPANY_SIZES.map(employeesForHubSpot),
      ['10', '50', '200', '500', '1000', '5000', '5001'],
    );
  });
  it('un número suelto viaja tal cual; lo demás no', () => {
    assert.equal(employeesForHubSpot('120'), '120');
    assert.equal(employeesForHubSpot(''), null);
    assert.equal(employeesForHubSpot('muchos'), null);
  });
});

describe('qué se escribe en HubSpot', () => {
  it('empleados, industria y país sólo si están vacíos allá', () => {
    const plan = planHubSpotProfileEdit({
      current: { numberofemployees: null, industriaespecifica: '', pais: null, country: null },
      changed: {
        company_size: '51-200 empleados',
        industryChanged: true,
        industryMacro: 'Retail',
        country: 'Chile',
        pais: 'Chile',
      },
    });
    assert.deepEqual(plan.properties, {
      numberofemployees: '200',
      industriaespecifica: 'Retail',
      industry: 'RETAIL',
      pais: 'Chile',
      country: 'Chile',
    });
    assert.deepEqual(plan.localOnly, []);
  });
  it('con valor en HubSpot no se tocan y quedan sólo en SellUp', () => {
    const plan = planHubSpotProfileEdit({
      current: { numberofemployees: '746', industriaespecifica: 'Tecnología', pais: 'Colombia', country: null },
      changed: { company_size: '1-10 empleados', industryChanged: true, industryMacro: 'Retail', country: 'Chile', pais: 'Chile' },
    });
    // Sólo se llena `industry` (vacío) con la Macro industria que YA tenía HubSpot, no con la nueva.
    assert.deepEqual(plan.properties, { industry: 'INFORMATION_TECHNOLOGY_AND_SERVICES' });
    assert.deepEqual(plan.localOnly.map((x) => x.field), ['company_size', 'industry', 'country']);
  });
  it('industria fuera de la Macro industria: no viaja y se dice por qué', () => {
    const plan = planHubSpotProfileEdit({ current: {}, changed: { industryChanged: true, industryMacro: null } });
    assert.deepEqual(plan.properties, {});
    assert.deepEqual(plan.localOnly, [{ field: 'industry', reason: 'not_in_hubspot_taxonomy' }]);
  });
  it('LinkedIn se reescribe aunque HubSpot tenga otro', () => {
    const plan = planHubSpotProfileEdit({
      current: { linkedin_company_page: 'https://www.linkedin.com/company/vieja' },
      changed: { linkedinChanged: true, linkedin: 'https://www.linkedin.com/company/nueva' },
    });
    assert.deepEqual(plan.properties, { linkedin_company_page: 'https://www.linkedin.com/company/nueva' });
  });
  it('dominios: se suman a lo que ya tiene HubSpot', () => {
    const plan = planHubSpotProfileEdit({
      current: { hs_additional_domains: 'a.com' },
      changed: { additionalDomains: ['b.com'] },
    });
    assert.deepEqual(plan.properties, { hs_additional_domains: 'a.com;b.com' });
  });
  it('lo que no cambió no viaja', () => {
    assert.deepEqual(planHubSpotProfileEdit({ current: {}, changed: {} }), { properties: {}, localOnly: [] });
  });
});

describe('aviso al terminar una búsqueda', () => {
  it('nombra sólo lo que falta', () => {
    const gaps = accountProfileGaps({ accountId: 'acc-1', additionalDomains: [], linkedinUrl: null, canEdit: true });
    assert.deepEqual(gaps.missing, ['additional_domains', 'linkedin']);
    assert.match(accountProfileHintText(gaps.missing) ?? '', /otros dominios o tiene página de LinkedIn/);
    assert.match(accountProfileHintText(['linkedin']) ?? '', /^Si la empresa tiene página de LinkedIn/);
    assert.equal(accountProfileHintText([]), null);
  });
  it('con los dos datos cargados no falta nada', () => {
    const gaps = accountProfileGaps({ accountId: 'a', additionalDomains: ['x.com'], linkedinUrl: 'linkedin.com/company/x', canEdit: true });
    assert.deepEqual(gaps.missing, []);
  });
});

describe('«Agregar» abre el editor', () => {
  function fakeWindow() {
    const target = new EventTarget();
    return {
      dispatchEvent: target.dispatchEvent.bind(target),
      addEventListener: target.addEventListener.bind(target),
      removeEventListener: target.removeEventListener.bind(target),
      CustomEvent,
    } as unknown as Window & { CustomEvent: typeof CustomEvent };
  }
  it('con la ficha abierta, la atiende y no navega', () => {
    const win = fakeWindow();
    const opened: Array<string | null> = [];
    const stop = onAccountEditRequest('acc-1', (f) => opened.push(f), win);
    const navigated: string[] = [];
    assert.equal(requestAccountEdit('acc-1', 'linkedin', (h) => navigated.push(h), win), true);
    assert.deepEqual(opened, ['linkedin']);
    assert.deepEqual(navigated, []);
    stop();
  });
  it('sin nadie que la atienda, navega a la página con ?editar=', () => {
    const win = fakeWindow();
    const navigated: string[] = [];
    onAccountEditRequest('otra', () => {}, win);
    assert.equal(requestAccountEdit('acc-1', 'additional_domains', (h) => navigated.push(h), win), false);
    assert.deepEqual(navigated, [accountEditHref('acc-1', 'additional_domains')]);
    assert.equal(navigated[0], '/accounts/acc-1?editar=additional_domains');
  });
  it('lee ?editar=', () => {
    assert.equal(parseAccountEditParam('linkedin'), 'linkedin');
    assert.equal(parseAccountEditParam('empresa'), null);
    assert.equal(parseAccountEditParam(undefined), undefined);
  });
});
