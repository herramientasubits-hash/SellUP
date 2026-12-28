/**
 * Elegir los países de la búsqueda de contactos (caso Gensler, Sarach Velasco 28-12): la ficha
 * decía Estados Unidos y el equipo atiende México. Puro: 0 red, 0 base, 0 proveedores.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  EACH_COMPANY_COUNTRY,
  companySearchCountryCodes,
  groupSearchCountryNames,
  parseGroupSearchCountries,
  parseSearchCountryCodes,
  resolveRequestSearchCountry,
  searchCountryCodesForCompany,
  searchCountryNames,
  searchCountryOptions,
} from '../search-country-core';

describe('varias empresas a la vez (lote, masiva y Slack)', () => {
  it('sin elegir nada, el país de cada empresa', () => {
    assert.deepEqual(parseGroupSearchCountries(undefined), [EACH_COMPANY_COUNTRY]);
    assert.deepEqual(parseGroupSearchCountries([]), [EACH_COMPANY_COUNTRY]);
    assert.deepEqual(parseGroupSearchCountries([EACH_COMPANY_COUNTRY, 'mx']), [EACH_COMPANY_COUNTRY, 'MX']);
  });
  it('rechaza lo que no está en la lista y más de tres en total', () => {
    for (const bad of ['MX', ['ZZ'], [7], [EACH_COMPANY_COUNTRY, 'MX', 'CO', 'CL']]) assert.equal(parseGroupSearchCountries(bad), null);
  });
  it('cada empresa busca en el suyo más los elegidos, sin repetir', () => {
    assert.deepEqual(searchCountryCodesForCompany([EACH_COMPANY_COUNTRY, 'MX'], 'US'), ['US', 'MX']);
    assert.deepEqual(searchCountryCodesForCompany([EACH_COMPANY_COUNTRY, 'MX'], 'MX'), ['MX']);
    assert.deepEqual(searchCountryCodesForCompany(['MX'], 'US'), ['MX']);
    assert.deepEqual(searchCountryCodesForCompany([EACH_COMPANY_COUNTRY], null), []);
  });
  it('lo dice en palabras', () => {
    assert.equal(groupSearchCountryNames([EACH_COMPANY_COUNTRY, 'MX']), 'el país de cada empresa y México');
    assert.equal(groupSearchCountryNames([]), 'el país de cada empresa');
  });
});

describe('opciones de la tarjeta', () => {
  it('viene marcado el país de la empresa, y de primero', () => {
    assert.deepEqual(companySearchCountryCodes('us'), ['US']);
    assert.deepEqual(companySearchCountryCodes(null), []);
    const options = searchCountryOptions('US', 'United States');
    assert.equal(options[0].code, 'US');
    assert.equal(options.filter((o) => o.code === 'US').length, 1);
    assert.ok(options.some((o) => o.code === 'MX'));
    assert.deepEqual(searchCountryOptions('DE', 'Alemania')[0], { code: 'DE', name: 'Alemania' });
  });
  it('nombra los países', () => {
    assert.equal(searchCountryNames([]), null);
    assert.equal(searchCountryNames(['MX']), 'México');
    assert.equal(searchCountryNames(['MX', 'CO', 'CL']), 'México, Colombia y Chile');
  });
});

describe('lo que llega del navegador', () => {
  it('sin lista, vacío; repetidos, una vez', () => {
    assert.deepEqual(parseSearchCountryCodes(undefined), []);
    assert.deepEqual(parseSearchCountryCodes(['mx', 'MX', 'US']), ['MX', 'US']);
  });
  it('rechaza lo que no es una lista de hasta tres códigos', () => {
    for (const bad of ['MX', 7, ['México'], [null], ['MX', 'US', 'CO', 'CL']]) assert.equal(parseSearchCountryCodes(bad), null);
  });
});

describe('país principal que se guarda en el pedido', () => {
  const base = { companyCountryCode: 'US', accountId: 'acc-1' as string | null, hubspotCompanyId: 'hs-1' as string | null };
  it('el de la empresa si está entre los elegidos (o no se eligió); si no, el primero', () => {
    assert.deepEqual(resolveRequestSearchCountry({ ...base, chosen: undefined }), { ok: true, countryCode: 'US' });
    assert.deepEqual(resolveRequestSearchCountry({ ...base, chosen: ['MX', 'US'] }), { ok: true, countryCode: 'US' });
    assert.deepEqual(resolveRequestSearchCountry({ ...base, chosen: ['MX', 'CO'] }), { ok: true, countryCode: 'MX' });
  });
  it('un país fuera de la lista se rechaza', () => {
    assert.equal(resolveRequestSearchCountry({ ...base, chosen: ['ZZ'] }).ok, false);
  });
  it('sin cuenta en SellUp debe ir el de la empresa: al aprobar, la ficha nacería con el del pedido', () => {
    assert.equal(resolveRequestSearchCountry({ ...base, accountId: null, chosen: ['MX'] }).ok, false);
    assert.equal(resolveRequestSearchCountry({ ...base, accountId: null, chosen: ['MX', 'US'] }).ok, true);
    assert.equal(resolveRequestSearchCountry({ ...base, accountId: null, hubspotCompanyId: null, chosen: ['MX'] }).ok, true);
  });
});
