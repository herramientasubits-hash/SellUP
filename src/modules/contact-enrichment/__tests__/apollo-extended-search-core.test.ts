import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  EXTENDED_SEARCH_EXPECTED_CREDITS,
  buildExtendedSearchNotification,
  buildWaterfallMatchParams,
  extendedSearchErrorCopy,
  interpretWaterfallRecovery,
  interpretWaterfallStart,
  parseWaterfallResult,
  resolveExtendedSearchWebhookUrl,
  type ExtendedSearchCandidateIdentity,
} from '../apollo-extended-search-core';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..', '..', '..', '..');
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');

const BASE: ExtendedSearchCandidateIdentity = {
  apolloPersonId: null,
  linkedinUrl: null,
  email: null,
  firstName: null,
  lastName: null,
  fullName: null,
  organizationName: null,
  domain: null,
};
const HOOK = 'https://sellup.example/api/integrations/apollo/extended-search/webhook?token=t&ref=r';

describe('búsqueda extendida — identidad para Apollo', () => {
  it('el id de Apollo manda y pide SÓLO el waterfall del dato pedido', () => {
    const params = buildWaterfallMatchParams('email', { ...BASE, apolloPersonId: '64a1b2c3d4e5f60718293a4b', linkedinUrl: 'https://linkedin.com/in/x' }, HOOK);
    assert.deepEqual(params, { id: '64a1b2c3d4e5f60718293a4b', run_waterfall_email: true, webhook_url: HOOK });
  });

  it('teléfono: pide run_waterfall_phone y nunca el de correo', () => {
    const params = buildWaterfallMatchParams('phone', { ...BASE, linkedinUrl: 'https://linkedin.com/in/x' }, HOOK);
    assert.equal(params?.run_waterfall_phone, true);
    assert.equal(params?.run_waterfall_email, undefined);
    assert.equal(params?.linkedin_url, 'https://linkedin.com/in/x');
  });

  it('un id que no es de Apollo (p. ej. Lusha) no se usa como id', () => {
    const params = buildWaterfallMatchParams('email', { ...BASE, apolloPersonId: 'v1.lusha', linkedinUrl: 'https://linkedin.com/in/x' }, HOOK);
    assert.equal(params?.id, undefined);
    assert.equal(params?.linkedin_url, 'https://linkedin.com/in/x');
  });

  it('el correo sólo identifica para buscar teléfono', () => {
    assert.equal(buildWaterfallMatchParams('email', { ...BASE, email: 'a@b.co' }, HOOK), null);
    assert.equal(buildWaterfallMatchParams('phone', { ...BASE, email: 'a@b.co' }, HOOK)?.email, 'a@b.co');
  });

  it('nombre + dominio basta; sólo el nombre no', () => {
    const params = buildWaterfallMatchParams('email', { ...BASE, fullName: 'Ana María Ruiz', domain: 'acme.co' }, HOOK);
    assert.deepEqual(params, { first_name: 'Ana', last_name: 'María Ruiz', domain: 'acme.co', run_waterfall_email: true, webhook_url: HOOK });
    assert.equal(buildWaterfallMatchParams('email', { ...BASE, fullName: 'Ana Ruiz' }, HOOK), null);
  });
});

describe('búsqueda extendida — respuesta inmediata', () => {
  it('accepted ⇒ aceptada, con request_id_str antes que request_id', () => {
    assert.deepEqual(interpretWaterfallStart(200, { waterfall: { status: 'accepted' }, request_id: 1, request_id_str: '-45' }), {
      accepted: true,
      requestId: '-45',
    });
  });

  it('failed o sin objeto waterfall ⇒ no configurado (Apollo no va a responder)', () => {
    assert.deepEqual(interpretWaterfallStart(200, { waterfall: { status: 'failed' } }), { accepted: false, errorCode: 'waterfall_not_configured' });
    assert.deepEqual(interpretWaterfallStart(200, { person: {} }), { accepted: false, errorCode: 'waterfall_not_configured' });
  });

  it('error HTTP que habla del waterfall ⇒ no configurado; otro 4xx ⇒ proveedor', () => {
    assert.deepEqual(interpretWaterfallStart(403, null, 'Your team does not have permission to run waterfall enrichment'), {
      accepted: false,
      errorCode: 'waterfall_not_configured',
    });
    assert.deepEqual(interpretWaterfallStart(429, null, 'slow down'), { accepted: false, errorCode: 'provider_error' });
    assert.deepEqual(interpretWaterfallStart(401, null, null), { accepted: false, errorCode: 'provider_error' });
  });

  it('sin respuesta, timeout o 5xx ⇒ incierta: queda en curso (pudo cobrar; el webhook la cierra o vence)', () => {
    for (const status of [0, 408, 500, 503]) {
      assert.deepEqual(interpretWaterfallStart(status, null, null), { accepted: true, requestId: null, uncertain: true }, String(status));
    }
  });
});

describe('búsqueda extendida — resultado', () => {
  const payload = {
    status: 'completed',
    credits_consumed: 9,
    request_id: 'abc',
    people: [
      {
        id: 'p1',
        emails: [{ email: 'email_not_unlocked@domain.com' }, { email: 'ana@acme.co', email_status_cd: 'verified' }],
        phone_numbers: [{ sanitized_number: '+573001112233' }],
        waterfall: {
          emails: [{ vendors: [{ name: 'Prospeo', status: 'no_data', emails: [] }, { name: 'Icypeas', status: 'success', emails: ['ana@acme.co'] }] }],
          phone_numbers: [{ vendors: [{ name: 'ByteMine', status: 'success', phone_numbers: ['+573001112233'] }] }],
        },
      },
    ],
  };

  it('lee el correo (saltando los bloqueados), los créditos y las fuentes sin sus datos', () => {
    const result = parseWaterfallResult(payload, 'email');
    assert.equal(result.foundValue, 'ana@acme.co');
    assert.equal(result.creditsConsumed, 9);
    assert.deepEqual(result.vendors, [
      { name: 'Prospeo', status: 'no_data' },
      { name: 'Icypeas', status: 'success' },
    ]);
    assert.ok(!JSON.stringify(result.vendors).includes('acme'));
  });

  it('lee el teléfono del mismo payload', () => {
    const result = parseWaterfallResult(payload, 'phone');
    assert.equal(result.foundValue, '+573001112233');
    assert.deepEqual(result.vendors, [{ name: 'ByteMine', status: 'success' }]);
  });

  it('acepta el sobre de webhook_result y la ausencia de créditos queda en null (nunca 0)', () => {
    const result = parseWaterfallResult({ webhook_status: 'success', webhook_result: { people: [{ emails: [] }] } }, 'email');
    assert.equal(result.foundValue, null);
    assert.equal(result.creditsConsumed, null);
  });

  it('basura ⇒ nada encontrado, sin lanzar', () => {
    assert.deepEqual(parseWaterfallResult('x', 'phone'), { foundValue: null, creditsConsumed: null, vendors: [], requestId: null });
  });

  it('recuperación: 404 en curso, in_progress en curso, failed, listo', () => {
    assert.deepEqual(interpretWaterfallRecovery(404, null), { state: 'pending' });
    assert.deepEqual(interpretWaterfallRecovery(200, { webhook_status: 'in_progress' }), { state: 'pending' });
    assert.deepEqual(interpretWaterfallRecovery(200, { webhook_status: 'failed' }), { state: 'failed' });
    assert.deepEqual(interpretWaterfallRecovery(410, null), { state: 'failed' });
    const ready = interpretWaterfallRecovery(200, { webhook_status: 'success', webhook_result: { people: [] } });
    assert.equal(ready.state, 'ready');
  });
});

describe('búsqueda extendida — URL del webhook', () => {
  it('se deriva de la del reveal de teléfono: misma base y token, otra ruta, con ref', () => {
    const url = resolveExtendedSearchWebhookUrl({
      explicitUrl: null,
      phoneRevealUrl: 'https://app.example/api/integrations/apollo/phone-reveal/webhook?token=s3cr3t',
      ref: 'r-1',
    });
    assert.equal(url, 'https://app.example/api/integrations/apollo/extended-search/webhook?token=s3cr3t&ref=r-1');
  });

  it('una URL propia se respeta tal cual (más el ref)', () => {
    const url = resolveExtendedSearchWebhookUrl({ explicitUrl: 'https://x.example/hook?token=a', phoneRevealUrl: 'https://y.example/p?token=b', ref: 'r' });
    assert.equal(url, 'https://x.example/hook?token=a&ref=r');
  });

  it('sin URL o sin token ⇒ null (no se lanza nada)', () => {
    assert.equal(resolveExtendedSearchWebhookUrl({ explicitUrl: null, phoneRevealUrl: null, ref: 'r' }), null);
    assert.equal(resolveExtendedSearchWebhookUrl({ explicitUrl: null, phoneRevealUrl: 'https://a.example/p', ref: 'r' }), null);
    assert.equal(resolveExtendedSearchWebhookUrl({ explicitUrl: 'no es url', phoneRevealUrl: null, ref: 'r' }), null);
  });
});

describe('búsqueda extendida — textos y costos', () => {
  it('el presupuesto se comprueba con lo que Apollo estima (correo 2, teléfono 14)', () => {
    assert.deepEqual(EXTENDED_SEARCH_EXPECTED_CREDITS, { email: 2, phone: 14 });
  });

  it('los avisos llevan a la ficha del contacto, encuentre o no', () => {
    const found = buildExtendedSearchNotification({ channel: 'phone', found: true, contactName: 'Ana', candidateId: 'c1' });
    assert.equal(found.title, 'Encontramos el teléfono de Ana');
    assert.equal(found.actionUrl, '/contacts?candidate=c1');
    const none = buildExtendedSearchNotification({ channel: 'email', found: false, contactName: null, candidateId: 'c1' });
    assert.equal(none.title, 'Sin correo para tu contacto');
  });

  it('un código desconocido cae en la frase genérica', () => {
    assert.equal(extendedSearchErrorCopy('???'), extendedSearchErrorCopy('unavailable'));
  });
});

describe('búsqueda extendida — guardas', () => {
  it('el webhook está fuera del proxy de sesión y autentica con token', () => {
    assert.match(read('src/proxy.ts'), /api\/integrations\/apollo\/extended-search\/webhook\(\?:\$\|\/\)/);
    const route = read('src/app/api/integrations/apollo/extended-search/webhook/route.ts');
    assert.match(route, /isApolloWebhookTokenAuthorized/);
    assert.doesNotMatch(route, /console\.(log|info)\([^)]*payload/);
  });

  it('el servidor registra el costo real (credits_consumed × tarifa) y se cierra una sola vez', () => {
    const server = read('src/modules/contact-enrichment/apollo-extended-search.server.ts');
    assert.match(server, /estimateProviderCreditCostUsd\('apollo', result\.creditsConsumed\)/);
    assert.match(server, /\.eq\('status', 'pending'\)/);
    assert.match(server, /checkConfiguredProviderLimit\('apollo'/);
  });

  it('lo que queda en curso vence, y una recuperación fallida cierra como error', () => {
    const server = read('src/modules/contact-enrichment/apollo-extended-search.server.ts');
    assert.match(server, /EXTENDED_SEARCH_EXPIRE_AFTER_MS/);
    assert.match(server, /reading\.state === 'failed'\) await closeAsError/);
  });

  it('guardar sólo cuenta si escribió una fila (vacío o NULL) y cada quien ve/decide SUS búsquedas', () => {
    const server = read('src/modules/contact-enrichment/apollo-extended-search.server.ts');
    assert.match(server, /\.or\('email\.is\.null,email\.eq\.'\)\s*\.select\('id'\)/);
    assert.match(server, /\.or\('phone\.is\.null,phone\.eq\.'\)\s*\.select\('id'\)/);
    assert.match(server, /row\.requestedBy !== userId/);
    assert.match(server, /\.eq\('requested_by', userId\)\s*\.eq\('candidate_id', candidateId\)/);
  });

  it('las acciones comprueban el acceso al contacto antes de lanzar, leer o decidir', () => {
    const actions = read('src/modules/contact-enrichment/apollo-extended-search-actions.ts');
    for (const fn of ['getCandidateExtendedSearchesAction', 'startExtendedSearchAction', 'decideExtendedSearchAction']) {
      const body = actions.slice(actions.indexOf(`export async function ${fn}`));
      const next = body.indexOf('export async function', 10);
      assert.match(next > 0 ? body.slice(0, next) : body, /canSee\(/, fn);
    }
  });

  it('la migración 174 cierra las tablas a anon y authenticated', () => {
    const sql = read('supabase/migrations/174_apollo_extended_search.sql');
    assert.equal((sql.match(/REVOKE ALL ON public\.apollo_extended_search(es|_settings) FROM anon, authenticated/g) ?? []).length, 2);
    assert.match(sql, /apollo_extended_searches_one_pending[\s\S]*WHERE status = 'pending'/);
  });
});
