/**
 * ENRICH-ACCURACY-1 — buscar a la empresa en el registro oficial con más acierto:
 * nombre limpio y número fiscal leído del propio sitio, confirmado contra el registro.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  cleanCompanyNameForRegistry,
  extractTaxIdCandidates,
  legalNameConfirmsBrand,
  legalPageUrlsFromHtml,
  registrySourceKeysFor,
} from '../account-registry-lookup';

describe('cleanCompanyNameForRegistry', () => {
  it('quita el país pegado al nombre comercial', () => {
    assert.equal(cleanCompanyNameForRegistry('ARCOR Chile'), 'ARCOR');
    assert.equal(cleanCompanyNameForRegistry('TOYOTA CH'), 'TOYOTA');
    assert.equal(cleanCompanyNameForRegistry('AngloAmerican (Chile)'), 'AngloAmerican');
    assert.equal(cleanCompanyNameForRegistry('Dominos Ecuador'), 'Dominos');
  });

  it('quita paréntesis sin cerrar y la descripción después de un guion', () => {
    assert.equal(
      cleanCompanyNameForRegistry('Industrias Michelin, S.A. de C.V. (“Michelin México”'),
      'Industrias Michelin, S.A. de C.V.',
    );
    assert.equal(cleanCompanyNameForRegistry('PTL CHILE - Outsourcing de procesos'), 'PTL');
  });

  it('un nombre que es un dominio se convierte en la marca', () => {
    assert.equal(cleanCompanyNameForRegistry('produmar.com'), 'produmar');
    assert.equal(cleanCompanyNameForRegistry('la-loma.com.mx'), 'la loma');
  });

  it('sin cambios devuelve null; nunca deja el nombre vacío', () => {
    assert.equal(cleanCompanyNameForRegistry('Caja Los Andes'), null);
    assert.equal(cleanCompanyNameForRegistry('Chile'), null);
  });
});

describe('extractTaxIdCandidates', () => {
  it('Chile: RUT con dígito verificador válido; descarta números que no lo son', () => {
    const text = 'Toyota Chile S.A. RUT 86.740.500-3 · Fono 42798764-1 · Av. Kennedy 123';
    assert.deepEqual(extractTaxIdCandidates(text, 'CL'), ['86740500-3']);
  });

  it('Chile: el más repetido primero', () => {
    const text = 'RUT 76.942.953-0 … RUT 76.942.953-0 … 86.740.500-3';
    assert.deepEqual(extractTaxIdCandidates(text, 'CL'), ['76942953-0', '86740500-3']);
  });

  it('México: RFC de persona moral', () => {
    assert.deepEqual(extractTaxIdCandidates('Razón social: Grupo X, S.A. de C.V. RFC: GXM-850101-AB1', 'MX'), ['GXM850101AB1']);
  });

  it('Perú: RUC de empresa (20…) con dígito verificador', () => {
    assert.deepEqual(extractTaxIdCandidates('Alicorp S.A.A. RUC 20100055237', 'PE'), ['20100055237']);
    assert.deepEqual(extractTaxIdCandidates('RUC 20100055238', 'PE'), []);
  });

  it('Colombia y República Dominicana sólo con la palabra NIT / RNC al lado', () => {
    assert.deepEqual(extractTaxIdCandidates('NIT: 860.002.119-8 Bogotá', 'CO'), ['860002119']);
    assert.deepEqual(extractTaxIdCandidates('Llámanos al 860002119', 'CO'), []);
    assert.deepEqual(extractTaxIdCandidates('RNC 1-01-00123-4', 'DO'), ['101001234']);
  });

  it('Ecuador: RUC de 13 dígitos terminado en 001', () => {
    assert.deepEqual(extractTaxIdCandidates('RUC: 0990004196001', 'EC'), ['0990004196001']);
  });

  it('país sin regla: ninguno', () => {
    assert.deepEqual(extractTaxIdCandidates('RUT 86.740.500-3', 'BR'), []);
  });
});

describe('legalNameConfirmsBrand', () => {
  it('la razón social del registro tiene que nombrar la marca o el dominio', () => {
    assert.equal(legalNameConfirmsBrand('TOYOTA CHILE S A', { name: 'TOYOTA CH', domain: 'toyota.cl' }), true);
    assert.equal(legalNameConfirmsBrand('EMPRESAS POLLO REY LIMITADA', { name: 'Pollo Rey', domain: 'pollorey.cl' }), true);
  });

  it('el RUT de la plataforma del sitio no es de la empresa (Pollo Rey → Justo SpA)', () => {
    assert.equal(legalNameConfirmsBrand('JUSTO SPA', { name: 'Pollo Rey', domain: 'pollorey.cl' }), false);
    assert.equal(
      legalNameConfirmsBrand('ASISTENCIA EMPRESARIAL RRHH CHILE SPA', { name: 'FRUTEXSA', domain: 'frutexsa.cl' }),
      false,
    );
  });

  it('compartir sólo una palabra genérica no confirma', () => {
    assert.equal(legalNameConfirmsBrand('GRUPO BIMBO SA DE CV', { name: 'Grupo Lucky', domain: 'grupolucky.com' }), false);
  });
});

describe('legalPageUrlsFromHtml', () => {
  it('encuentra términos, privacidad y aviso legal del mismo sitio', () => {
    const html =
      '<a href="/terminos-y-condiciones">T</a><a href="https://www.toyota.cl/politica-de-privacidad">P</a>' +
      '<a href="https://otro.com/privacidad">X</a><a href="/productos">Y</a><a href="/aviso-legal">A</a>';
    assert.deepEqual(legalPageUrlsFromHtml(html, 'https://www.toyota.cl/'), [
      'https://www.toyota.cl/terminos-y-condiciones',
      'https://www.toyota.cl/politica-de-privacidad',
      'https://www.toyota.cl/aviso-legal',
    ]);
  });
});

describe('registrySourceKeysFor', () => {
  it('lista los registros con número fiscal de cada país', () => {
    assert.ok(registrySourceKeysFor('CL').includes('cl_sii_registry'));
    assert.ok(registrySourceKeysFor('mx').includes('mx_rfc_public_lists_registry'));
    assert.deepEqual(registrySourceKeysFor('BR'), []);
  });
});
