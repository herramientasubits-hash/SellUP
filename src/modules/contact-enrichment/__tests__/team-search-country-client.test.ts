import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { loadTeamSearchCountry, TEAM_SEARCH_COUNTRY_PATH } from '../team-search-country-client';
import { NO_TEAM_SEARCH_COUNTRY } from '../search-country-core';

describe('país del equipo desde el navegador', () => {
  it('lee la ruta', async () => {
    let asked = '';
    const team = await loadTeamSearchCountry({
      fetchImpl: async (url) => {
        asked = url;
        return Response.json({ success: true, data: { countryCodes: ['MX'] } });
      },
    });
    assert.equal(asked, TEAM_SEARCH_COUNTRY_PATH);
    assert.deepEqual(team, { countryCodes: ['MX'] });
  });
  it('si falla, no es JSON o responde error, sigue sin sugerencia', async () => {
    const cases = [
      async () => { throw new Error('red'); },
      async () => new Response('<html>'),
      async () => Response.json({ success: false }, { status: 500 }),
      async () => Response.json({ success: true, data: {} }),
    ];
    for (const fetchImpl of cases) assert.deepEqual(await loadTeamSearchCountry({ fetchImpl }), NO_TEAM_SEARCH_COUNTRY);
  });
  it('no se queda esperando para siempre', async () => {
    const team = await loadTeamSearchCountry({
      timeoutMs: 10,
      fetchImpl: (_url, init) =>
        new Promise((_resolve, reject) => init?.signal?.addEventListener('abort', () => reject(new Error('abort')))),
    });
    assert.deepEqual(team, NO_TEAM_SEARCH_COUNTRY);
  });
});
