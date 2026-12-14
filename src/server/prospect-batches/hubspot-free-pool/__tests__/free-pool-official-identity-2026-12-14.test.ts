/**
 * FEEDBACK 14-12 — la bolsa libre de HubSpot busca el número fiscal oficial
 * (SII, RUES, SUNAT…) antes de escribir, como ya lo hacen el banco y Tavily.
 *
 * Prod 14-12: 108 de las 214 empresas de Chile sin RUT en «Por revisar» venían de
 * la bolsa libre y nunca pasaron por el registro oficial.
 *
 *   · sólo se toma la identidad oficial: el chequeo «libre para tomar» no cambia;
 *   · si la búsqueda falla o devuelve otra cosa, cada empresa queda igual;
 *   · sin la dependencia, todo exactamente como antes.
 *
 *   LIVE_PROVIDER_CALLS = 0 · CREDITS = 0 · PRODUCTION_WRITES = 0
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  createHubSpotFreePoolDrawer,
  HUBSPOT_FREE_POOL_METADATA_KEY,
  withFreePoolOfficialIdentity,
  type HubSpotFreePoolDeps,
} from '@/server/prospect-batches/hubspot-free-pool/hubspot-free-pool-draw';
import type { ProspectingPipelineCandidate } from '@/server/agents/prospecting-toolkit/types';

const CONTEXT = { countryCode: 'CL', countryName: 'Chile' };

function candidate(domain: string, freeId: string): ProspectingPipelineCandidate {
  return {
    name: domain,
    domain,
    website: `https://${domain}`,
    duplicateCheck: {
      status: 'new_candidate',
      confidence: 80,
      input: { name: domain },
      matches: [],
      summary: 'libre',
      checkedSources: ['sellup', 'hubspot'],
      hubspotFreeToTake: { hubspotCompanyId: freeId, reason: 'recycled', ownerId: null },
    },
  } as unknown as ProspectingPipelineCandidate;
}

function identity(taxId: string | null) {
  return {
    officialSourceMetadata: { status: taxId ? 'matched' : 'not_found', sourceKey: 'cl_sii_registry' },
    typedColumns: {
      tax_identifier: taxId,
      tax_identifier_type: taxId ? 'RUT' : null,
      legal_name: taxId ? 'EMPRESA SPA' : null,
      legal_status: null,
    },
    strongIdentityAvailable: Boolean(taxId),
  } as unknown as NonNullable<ProspectingPipelineCandidate['officialSourceIdentity']>;
}

describe('bolsa libre — número fiscal oficial', () => {
  it('agrega la identidad oficial y conserva el chequeo «libre para tomar»', async () => {
    const input = [candidate('a.cl', 'a'), candidate('b.cl', 'b')];
    const out = await withFreePoolOfficialIdentity(input, CONTEXT, async (cands) =>
      cands.map((c, i) => ({
        ...c,
        officialSourceIdentity: identity(i === 0 ? '76.123.456-7' : null),
        // Aunque el enriquecedor devolviera otro chequeo, no se toma.
        duplicateCheck: { ...c.duplicateCheck!, status: 'existing_in_hubspot' },
      })),
    );
    assert.equal(out.withTaxId, 1);
    assert.equal(out.candidates[0].officialSourceIdentity?.typedColumns.tax_identifier, '76.123.456-7');
    assert.equal(out.candidates[1].officialSourceIdentity?.strongIdentityAvailable, false);
    for (const [i, c] of out.candidates.entries()) {
      assert.equal(c.duplicateCheck?.status, 'new_candidate');
      assert.equal(c.duplicateCheck, input[i].duplicateCheck);
    }
  });

  it('si la búsqueda falla o devuelve otra cantidad, todo queda igual', async () => {
    const input = [candidate('a.cl', 'a')];
    const failed = await withFreePoolOfficialIdentity(input, CONTEXT, async () => {
      throw new Error('SII caído');
    });
    assert.deepEqual(failed, { candidates: input, withTaxId: 0 });
    const short = await withFreePoolOfficialIdentity(input, CONTEXT, async () => []);
    assert.deepEqual(short, { candidates: input, withTaxId: 0 });
  });

  it('no pisa una identidad oficial que ya traía', async () => {
    const already = { ...candidate('a.cl', 'a'), officialSourceIdentity: identity('11.111.111-1') };
    const out = await withFreePoolOfficialIdentity([already], CONTEXT, async (cands) =>
      cands.map((c) => ({ ...c, officialSourceIdentity: identity('99.999.999-9') })),
    );
    assert.equal(out.candidates[0].officialSourceIdentity?.typedColumns.tax_identifier, '11.111.111-1');
  });

  it('el drawer escribe con el RUT y lo cuenta; sin la dependencia, como antes', async () => {
    const company = {
      hubspotCompanyId: 'a',
      name: 'a.cl',
      domain: 'a.cl',
      website: 'https://a.cl',
      countryCode: 'CL',
      city: null,
      region: null,
      taxIdentifier: null,
      employees: 500,
      linkedinUrl: null,
      description: null,
      ownerId: null,
      numContacts: 10,
      freeReason: 'recycled' as const,
    };
    const run = async (enrich?: HubSpotFreePoolDeps['enrichOfficialIdentity']) => {
      const written: Array<{ candidates: ProspectingPipelineCandidate[]; metadata: Record<string, unknown> }> = [];
      const drawer = createHubSpotFreePoolDrawer({
        industryName: 'Salud',
        resolveCap: () => 10,
        listAlreadyOffered: async () => null,
        search: async () => ({ status: 'ok', companies: [company], recordsRead: 1, byReason: { recycled: 1 } }),
        buildCandidate: async () => candidate('a.cl', 'a'),
        write: async (input) => {
          written.push({ candidates: input.candidates, metadata: input.metadata });
          return { candidatesCreated: 1, persistence: { completeValidCandidates: 1 } } as never;
        },
        ...(enrich ? { enrichOfficialIdentity: enrich } : {}),
      });
      await drawer({
        countryCode: 'CL',
        countryName: 'Chile',
        macroIndustryKey: 'health',
        requestedTarget: 5,
        requestedByUserId: 'u',
        resolveBatchId: async () => 'batch',
      });
      return written[0];
    };

    const contexts: Array<{ countryCode: string; countryName: string }> = [];
    const withRut = await run(async (cands, context) => {
      contexts.push(context);
      return cands.map((c) => ({ ...c, officialSourceIdentity: identity('76.123.456-7') }));
    });
    assert.deepEqual(contexts, [CONTEXT]);
    assert.equal(withRut.candidates[0].officialSourceIdentity?.typedColumns.tax_identifier, '76.123.456-7');
    assert.equal(withRut.candidates[0].duplicateCheck?.status, 'new_candidate');
    const telemetry = withRut.metadata[HUBSPOT_FREE_POOL_METADATA_KEY] as Record<string, unknown>;
    assert.equal(telemetry['official_tax_id_found'], 1);

    const before = await run();
    assert.equal(before.candidates[0].officialSourceIdentity, undefined);
    const plain = before.metadata[HUBSPOT_FREE_POOL_METADATA_KEY] as Record<string, unknown>;
    assert.equal('official_tax_id_found' in plain, false);
  });
});
