/**
 * FEEDBACK 11-12 (búsqueda México de Sergio Carvajal) — duplicados más asertivos:
 *   - subdominio de servicio ⇒ dominio raíz (carreras.homedepot.com.mx);
 *   - misma marca en el mismo país ⇒ posible duplicado (El Puerto de Liverpool);
 *   - ficha de HubSpot a nombre de quien busca ⇒ «Ya es tuya en HubSpot» (descartada);
 *   - el banco no reutiliza la comprobación vieja.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { stripServiceSubdomain } from '@/server/agents/prospecting-toolkit/service-subdomain';
import { normalizeIdentityDomain } from '@/server/agents/prospecting-toolkit/normalization';
import { normalizeHubSpotSearchDomain } from '@/server/integrations/hubspot-company-domains';
import {
  accountMatchesIdentityDomain,
  buildAccountDomainOrFilter,
} from '@/server/agents/prospecting-toolkit/sellup-duplicate-checker';
import {
  hubSpotBrandSearchWords,
  isHubSpotBrandWordMatch,
} from '@/server/agents/prospecting-toolkit/hubspot-free-sibling-guard';
import { markAlreadyYoursHubSpotMatches } from '@/server/agents/prospecting-toolkit/hubspot-duplicate-checker';
import {
  currentDuplicateCheckActor,
  isAlreadyYoursInHubSpotMatch,
  withDuplicateCheckActor,
} from '@/server/agents/prospecting-toolkit/duplicate-check-actor';
import { resolveLushaDiscardDisposition } from '@/modules/prospect-discards/lusha-mapping';
import { describeDiscardReason } from '@/modules/prospect-discards/discard-reason-labels';
import { dropOwnHubSpotFreeCompanies } from '@/server/prospect-batches/hubspot-free-pool/hubspot-free-pool-own';
import type { DuplicateMatch } from '@/server/agents/prospecting-toolkit/types';
import type { HubSpotFreeSearchResult } from '@/server/integrations/hubspot-free-company-pool.server';

describe('subdominio de servicio ⇒ dominio raíz', () => {
  it('quita una etiqueta de servicio o idioma', () => {
    assert.equal(stripServiceSubdomain('carreras.homedepot.com.mx'), 'homedepot.com.mx');
    assert.equal(stripServiceSubdomain('careers.cemex.com'), 'cemex.com');
    assert.equal(stripServiceSubdomain('en.liverpool.com.mx'), 'liverpool.com.mx');
  });

  it('no toca un dominio raíz ni deja sólo el sufijo público', () => {
    assert.equal(stripServiceSubdomain('homedepot.com.mx'), 'homedepot.com.mx');
    assert.equal(stripServiceSubdomain('tienda.com.mx'), 'tienda.com.mx');
    assert.equal(stripServiceSubdomain('blog.com'), 'blog.com');
    assert.equal(stripServiceSubdomain('ventas.acme.com'), 'ventas.acme.com');
  });

  it('las normalizaciones de identidad y de HubSpot lo aplican', () => {
    assert.equal(normalizeIdentityDomain('https://carreras.homedepot.com.mx/vacantes'), 'homedepot.com.mx');
    assert.equal(normalizeHubSpotSearchDomain('carreras.homedepot.com.mx'), 'homedepot.com.mx');
  });
});

describe('SellUp: dominio en www, subdominio y dominios adicionales', () => {
  it('el filtro pide dominio exacto, www, subdominios y adicionales', () => {
    assert.equal(
      buildAccountDomainOrFilter('cemex.com'),
      'domain.eq.cemex.com,domain.eq.www.cemex.com,domain.like.*.cemex.com,additional_domains.cs.{cemex.com}',
    );
  });

  it('acepta la cuenta por dominio adicional o www, no por otro dominio', () => {
    assert.equal(accountMatchesIdentityDomain({ domain: 'www.cemex.com' } as never, 'cemex.com'), true);
    assert.equal(
      accountMatchesIdentityDomain({ domain: 'cemexmexico.com', additional_domains: ['cemex.com'] } as never, 'cemex.com'),
      true,
    );
    assert.equal(accountMatchesIdentityDomain({ domain: 'notcemex.com' } as never, 'cemex.com'), false);
  });
});

describe('misma marca, mismo país', () => {
  it('palabras de búsqueda: las más distintivas, sin forma jurídica ni etiquetas', () => {
    assert.deepEqual(hubSpotBrandSearchWords('El Puerto de Liverpool SAB de CV'), ['liverpool', 'puerto']);
  });

  it('Liverpool encaja con El Puerto de Liverpool; Home Depot con The Home Depot. MX. Enterprise', () => {
    assert.equal(
      isHubSpotBrandWordMatch(
        { name: 'El Puerto de Liverpool SAB de CV', domain: 'elpuertodeliverpool.mx' },
        { name: 'Liverpool | enterprise', domain: 'liverpool.com.mx' },
      ),
      true,
    );
    assert.equal(
      isHubSpotBrandWordMatch(
        { name: 'The Home Depot México', domain: 'homedepot.com.mx' },
        { name: 'The Home Depot. MX. Enterprise', domain: 'homedepot.com.mx' },
      ),
      true,
    );
  });

  it('marcas distintas no encajan; una palabra corta exige la misma raíz de dominio', () => {
    assert.equal(
      isHubSpotBrandWordMatch({ name: 'Grupo Bimbo', domain: 'bimbo.com' }, { name: 'Liverpool', domain: 'liverpool.com.mx' }),
      false,
    );
    assert.equal(
      isHubSpotBrandWordMatch({ name: 'Avance', domain: 'avance.mx' }, { name: 'Avance Logística', domain: 'avlog.com' }),
      true,
    );
    assert.equal(isHubSpotBrandWordMatch({ name: 'Oxxo', domain: 'oxxo.com' }, { name: 'Oxxo Gas', domain: 'oxxogas.com' }), false);
  });
});

describe('«Ya es tuya en HubSpot»', () => {
  const strong: DuplicateMatch = {
    source: 'hubspot',
    status: 'existing_in_hubspot',
    confidence: 92,
    matchedId: '531357207',
    matchedName: 'Cemex',
    matchedDomain: 'cemex.com',
    reason: 'Dominio exacto en HubSpot',
    raw: { hubspot_owner_id: '79876166' },
  };

  it('marca la coincidencia fuerte de quien busca y la deja como «ya existe»', () => {
    const [marked] = markAlreadyYoursHubSpotMatches([strong], '79876166');
    assert.equal(marked.status, 'existing_in_hubspot');
    assert.ok(marked.reason.startsWith('Ya es tuya en HubSpot'));
    assert.equal(isAlreadyYoursInHubSpotMatch(marked), true);
  });

  it('no toca fichas de otros ni corre sin actor', () => {
    assert.deepEqual(markAlreadyYoursHubSpotMatches([strong], '111'), [strong]);
    assert.deepEqual(markAlreadyYoursHubSpotMatches([strong], null), [strong]);
  });

  it('el actor vive sólo dentro de la corrida', async () => {
    assert.equal(currentDuplicateCheckActor(), null);
    const inside = await withDuplicateCheckActor('user-1', async () => currentDuplicateCheckActor());
    assert.deepEqual(inside, { internalUserId: 'user-1' });
    assert.equal(await withDuplicateCheckActor('  ', async () => currentDuplicateCheckActor()), null);
  });

  it('Lusha la descarta con su motivo y la pantalla lo dice en palabras', () => {
    const resolved = resolveLushaDiscardDisposition({
      kind: 'exact_duplicate',
      duplicateSource: 'hubspot',
      alreadyYoursInHubSpot: true,
    });
    assert.deepEqual(resolved, { disposition: 'hubspot_duplicate', reasonCode: 'already_yours_in_hubspot' });
    assert.equal(
      describeDiscardReason({ disposition: 'hubspot_duplicate', reasonCode: 'already_yours_in_hubspot', reasonDetail: null, evidence: null } as never),
      'Ya es tuya en HubSpot',
    );
    // Apollo: el código es el genérico y el detalle lleva el motivo preciso.
    assert.equal(
      describeDiscardReason({ disposition: 'hubspot_duplicate', reasonCode: 'hubspot_duplicate_final', reasonDetail: 'already_yours_in_hubspot', evidence: null } as never),
      'Ya es tuya en HubSpot',
    );
  });

  it('el sorteo de la bolsa libre no ofrece fichas de quien busca', () => {
    const found = {
      status: 'ok',
      companies: [{ ownerId: '79876166', name: 'Cemex' }, { ownerId: '1', name: 'Otra' }],
      recordsRead: 2,
      byReason: {},
    } as unknown as HubSpotFreeSearchResult;
    const kept = dropOwnHubSpotFreeCompanies(found, '79876166');
    assert.deepEqual(kept.companies.map((c) => c.name), ['Otra']);
    assert.equal(kept.droppedBy?.excluded, 1);
  });
});
