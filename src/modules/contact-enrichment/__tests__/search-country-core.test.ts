/**
 * Elegir los países de la búsqueda de contactos (caso Gensler, Sarach Velasco 28-12): la ficha
 * decía Estados Unidos y el equipo atiende México. Puro: 0 red, 0 base, 0 proveedores.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  NO_TEAM_SEARCH_COUNTRY,
  companySearchCountryCodes,
  parseSearchCountryCodes,
  resolveRequestSearchCountry,
  searchCountryNames,
  searchCountryOptions,
  shouldAskSearchCountry,
  teamSearchCountryFromGroupPath,
} from '../search-country-core';

const MEXICO = teamSearchCountryFromGroupPath(['México · Andrés Bohorquez', 'México', 'Mid Market']);
const CHILE = teamSearchCountryFromGroupPath(['Chile', 'Mid Market']);

describe('cuándo se pregunta al abrir desde una empresa', () => {
  it('países del equipo: gana el grupo más cercano que nombre alguno', () => {
    assert.deepEqual(MEXICO, { countryCodes: ['MX'] });
    assert.deepEqual(CHILE, { countryCodes: ['CL', 'AR'] });
    assert.deepEqual(teamSearchCountryFromGroupPath(['Mid Market']), NO_TEAM_SEARCH_COUNTRY);
  });
  it('sólo si la ficha está en un país que el equipo no atiende', () => {
    assert.equal(shouldAskSearchCountry('US', MEXICO), true);
    assert.equal(shouldAskSearchCountry('mx', MEXICO), false);
    assert.equal(shouldAskSearchCountry('AR', CHILE), false);
    assert.equal(shouldAskSearchCountry('US', NO_TEAM_SEARCH_COUNTRY), false);
    assert.equal(shouldAskSearchCountry(null, MEXICO), false);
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
