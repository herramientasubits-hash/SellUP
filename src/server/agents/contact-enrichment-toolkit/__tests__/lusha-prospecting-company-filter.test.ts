/**
 * Tests — filtro de empresa de Lusha Contact Prospecting (Agente 2A · LUSHA-PROSPECTING-DOMAIN-ONLY-1)
 *
 * Medición Prod 21-10 (60 días): 76 búsquedas de Lusha cobraron 1 crédito y no dejaron
 * candidatos; en 39 TODAS las personas devueltas eran de OTRO dominio, aunque la corrida tenía
 * dominio. El runner mandaba `names` + `domains` juntos y luego descartaba todo lo que no fuera
 * del dominio exacto, así que el nombre sólo podía traer resultados que se tiran.
 *
 * Funciones puras. Sin red.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  buildLushaProspectingCompanyInclude,
  buildLushaProspectingLinkedinInclude,
  shouldRunLushaLinkedinFallback,
} from '../lusha-prospecting-company-filter';

describe('buildLushaProspectingCompanyInclude', () => {
  it('con dominio ⇒ SOLO el dominio, nunca el nombre', () => {
    assert.deepEqual(buildLushaProspectingCompanyInclude('Laboratorio Instituto Sanitas®', 'sanitas.cl'), {
      domains: ['sanitas.cl'],
    });
  });

  it('normaliza el dominio (protocolo, www, ruta, mayúsculas)', () => {
    assert.deepEqual(buildLushaProspectingCompanyInclude('ACME', 'https://WWW.Acme.co/contacto'), {
      domains: ['acme.co'],
    });
  });

  it('sin dominio ⇒ el nombre (único filtro posible)', () => {
    assert.deepEqual(buildLushaProspectingCompanyInclude('ABANK', null), { names: ['ABANK'] });
    assert.deepEqual(buildLushaProspectingCompanyInclude('ABANK', '   '), { names: ['ABANK'] });
  });

  it('sin nada ⇒ vacío (el runner ya lo trata como contexto inválido)', () => {
    assert.deepEqual(buildLushaProspectingCompanyInclude(null, null), {});
    assert.deepEqual(buildLushaProspectingCompanyInclude('  ', ''), {});
  });
});

describe('el runner usa el filtro (no vuelve a mezclar nombre y dominio)', () => {
  const here = dirname(fileURLToPath(import.meta.url));
  const runner = readFileSync(join(here, '..', 'lusha-enrichment-runner.ts'), 'utf8');

  it('importa y usa buildLushaProspectingCompanyInclude', () => {
    // Propuesta 01-12: con TODOS los dominios de la empresa.
    assert.match(runner, /buildLushaProspectingCompanyInclude\(companyName, companyDomains, \{/);
  });

  it('ya no arma companyInclude a mano con names + domains', () => {
    assert.equal(/companyInclude\['names'\]\s*=/.test(runner), false);
    assert.equal(/companyInclude\['domains'\]\s*=/.test(runner), false);
  });
});

describe('propuesta 01-12 — todos los dominios y LinkedIn', () => {
  it('pedido A: todos los dominios, normalizados y sin repetir (sin tope)', () => {
    const many = Array.from({ length: 30 }, (_, i) => `filial${i}.com`);
    const include = buildLushaProspectingCompanyInclude('Castro', ['comercialcastro.cl', 'www.castro.red', 'CASTRO.RED', ...many]);
    assert.deepEqual(include.domains?.slice(0, 2), ['comercialcastro.cl', 'castro.red']);
    assert.equal(include.domains?.length, 32);
    assert.equal(include.names, undefined);
  });

  it('sin dominio ni LinkedIn: nombre + industria', () => {
    assert.deepEqual(buildLushaProspectingCompanyInclude('ABANK', [], { industry: 'Banking' }), {
      names: ['ABANK'],
      industriesLabels: ['Banking'],
    });
  });

  it('sin dominio pero con LinkedIn: sólo el nombre (la industria no se usa)', () => {
    assert.deepEqual(buildLushaProspectingCompanyInclude('ABANK', [], { industry: 'Banking', hasLinkedin: true }), {
      names: ['ABANK'],
    });
  });

  it('pedido B: sólo linkedinUrls, nunca mezclado con domains', () => {
    assert.deepEqual(buildLushaProspectingLinkedinInclude('https://www.linkedin.com/company/castro'), {
      linkedinUrls: ['https://www.linkedin.com/company/castro'],
    });
    assert.equal(buildLushaProspectingLinkedinInclude(null), null);
  });

  it('el pedido B sólo corre con 0 resultados en A y si hay LinkedIn', () => {
    const url = 'https://www.linkedin.com/company/castro';
    assert.equal(shouldRunLushaLinkedinFallback({ firstRequestOk: true, firstRequestResults: 0, linkedinCompanyUrl: url }), true);
    assert.equal(shouldRunLushaLinkedinFallback({ firstRequestOk: true, firstRequestResults: 3, linkedinCompanyUrl: url }), false);
    assert.equal(shouldRunLushaLinkedinFallback({ firstRequestOk: true, firstRequestResults: 0, linkedinCompanyUrl: null }), false);
    assert.equal(shouldRunLushaLinkedinFallback({ firstRequestOk: false, firstRequestResults: 0, linkedinCompanyUrl: url }), false);
  });

  it('el runner manda el pedido B con linkedinUrls solo, sin domains', () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const runner = readFileSync(join(here, '..', 'lusha-enrichment-runner.ts'), 'utf8');
    assert.match(runner, /companies: \{ include: linkedinInclude \}/);
    assert.match(runner, /shouldRunLushaLinkedinFallback\(/);
  });
});
