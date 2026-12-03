/**
 * Bryan 02-12 — Lo que SellUp tiene y HubSpot no, viaja (sitio web, industria → `industry`), y
 * al consultar la empresa la industria sale de la Macro industria o, si falta, de `industry`.
 * Caso real: Laboratorios Delia Barraza (sitio en SellUp, `website` vacío en HubSpot; Macro
 * industria llena en HubSpot y vacía en SellUp). Datos ficticios salvo ese caso.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { planHubSpotProfileEdit, websiteForHubSpot } from '../account-profile-edit';
import { hubSpotIndustryForMacro, macroIndustryFromHubSpotIndustry } from '../account-profile-completion';
import { HUBSPOT_COMPANY_PROFILE_PROPERTIES, mapHubSpotCompanyProfile } from '../hubspot-company-profile-mapping';
import { isHubSpotProfileSyncStale } from '../account-hubspot-refresh';

const toCode = () => null;

describe('sitio web hacia HubSpot', () => {
  it('normaliza el sitio y saca su dominio', () => {
    assert.deepEqual(websiteForHubSpot('dblaboratorios.com.mx'), {
      url: 'https://dblaboratorios.com.mx',
      domain: 'dblaboratorios.com.mx',
    });
    assert.deepEqual(websiteForHubSpot('https://WWW.Acme.com/es'), { url: 'https://www.acme.com/es', domain: 'acme.com' });
    assert.equal(websiteForHubSpot(''), null);
    assert.equal(websiteForHubSpot('no es un sitio'), null);
  });

  it('Delia Barraza: SellUp tiene sitio, HubSpot vacío → viaja aunque no se haya cambiado', () => {
    const plan = planHubSpotProfileEdit({
      current: { website: null, domain: null, pais: 'México', industriaespecifica: 'Salud & Farmacéuticos', industry: null },
      changed: {},
      sellup: { website: 'dblaboratorios.com.mx', country: 'México', pais: 'México', industryMacro: null },
    });
    assert.equal(plan.properties.website, 'https://dblaboratorios.com.mx');
    assert.equal(plan.properties.domain, 'dblaboratorios.com.mx');
    // `pais` ya estaba: no se toca. `country` vacío y mismo país → se llena.
    assert.equal(plan.properties.pais, undefined);
    assert.equal(plan.properties.country, 'México');
    // Macro industria ya estaba en HubSpot → `industry` recibe su equivalente.
    assert.equal(plan.properties.industry, 'HOSPITAL_HEALTH_CARE');
    assert.equal(plan.properties.industriaespecifica, undefined);
    assert.deepEqual(plan.localOnly, []);
  });

  it('HubSpot ya tiene sitio: no se pisa; con cambio del usuario, se avisa', () => {
    const quiet = planHubSpotProfileEdit({ current: { website: 'https://otra.com', domain: 'otra.com' }, changed: {}, sellup: { website: 'acme.com' } });
    assert.deepEqual(quiet, { properties: {}, localOnly: [] });
    const changed = planHubSpotProfileEdit({
      current: { website: 'https://otra.com', domain: 'otra.com' },
      changed: { websiteChanged: true, website: 'acme.com' },
    });
    assert.deepEqual(changed.properties, {});
    assert.deepEqual(changed.localOnly, [{ field: 'website', reason: 'hubspot_has_value' }]);
  });

  it('dominio vacío pero sitio de otra empresa en HubSpot: no se mezclan', () => {
    const plan = planHubSpotProfileEdit({ current: { website: 'https://otra.com', domain: null }, changed: {}, sellup: { website: 'acme.com' } });
    assert.equal(plan.properties.domain, undefined);
  });
});

describe('industria hacia HubSpot', () => {
  it('la Macro industria de SellUp viaja si HubSpot está vacío, con `industry` estándar', () => {
    const plan = planHubSpotProfileEdit({ current: {}, changed: {}, sellup: { industryMacro: 'Tecnología' } });
    assert.equal(plan.properties.industriaespecifica, 'Tecnología');
    assert.equal(plan.properties.industry, 'INFORMATION_TECHNOLOGY_AND_SERVICES');
  });
  it('`industry` con valor no se pisa', () => {
    const plan = planHubSpotProfileEdit({ current: { industriaespecifica: 'Retail', industry: 'SUPERMARKETS' }, changed: {} });
    assert.deepEqual(plan.properties, {});
  });
  it('«Compañía de Servicios» no tiene equivalente estándar: sólo la Macro industria', () => {
    assert.equal(hubSpotIndustryForMacro('Compañía de Servicios'), null);
    const plan = planHubSpotProfileEdit({ current: {}, changed: {}, sellup: { industryMacro: 'Compañía de Servicios' } });
    assert.deepEqual(plan.properties, { industriaespecifica: 'Compañía de Servicios' });
  });
  it('cada macro con equivalente vuelve a la misma macro al leerla', () => {
    for (const macro of [
      'Agroindustria', 'Consumo Masivo', 'Gas / Petróleo / Energía / Minería / Medio Ambiente', 'Gobierno',
      'Industria / Manufactura / Químicos / Automotor', 'Propiedad & Construcción', 'Retail', 'Salud & Farmacéuticos',
      'Seguros y Servicios Financieros', 'Tecnología', 'Transporte & Logística',
    ]) {
      assert.equal(macroIndustryFromHubSpotIndustry(hubSpotIndustryForMacro(macro)), macro, macro);
    }
  });
});

describe('al consultar la empresa', () => {
  it('industria: manda la Macro industria; si está vacía, `industry`', () => {
    assert.ok((HUBSPOT_COMPANY_PROFILE_PROPERTIES as readonly string[]).includes('industry'));
    assert.equal(
      mapHubSpotCompanyProfile({ industriaespecifica: 'Salud & Farmacéuticos', industry: 'COMPUTER_SOFTWARE' }, toCode).fields.industry,
      'Salud & Farmacéuticos',
    );
    assert.equal(mapHubSpotCompanyProfile({ industry: 'PHARMACEUTICALS' }, toCode).fields.industry, 'Salud & Farmacéuticos');
    assert.equal(mapHubSpotCompanyProfile({ industry: 'ENTERTAINMENT' }, toCode).fields.industry, null);
  });
  it('se relee HubSpot como mucho cada 10 minutos', () => {
    const now = Date.parse('2026-12-03T03:40:00Z');
    assert.equal(isHubSpotProfileSyncStale(null, now), true);
    assert.equal(isHubSpotProfileSyncStale({ hubspot_profile_sync: { synced_at: '2026-12-03T03:35:00Z' } }, now), false);
    assert.equal(isHubSpotProfileSyncStale({ hubspot_profile_sync: { synced_at: '2026-12-03T03:20:00Z' } }, now), true);
    assert.equal(isHubSpotProfileSyncStale({ hubspot_profile_sync: { synced_at: 'ayer' } }, now), true);
  });
});
