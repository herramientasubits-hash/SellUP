/**
 * Agente 2A — procedencia del teléfono en la CREACIÓN manual de un contacto
 * (AGENT2A-PHONE-REVEAL-4O-H0.5).
 *
 * ═══════════════════════════════════════════════════════════════════
 * QUÉ DEMUESTRA ESTA SUITE
 * ═══════════════════════════════════════════════════════════════════
 *
 * 4O-E4 apoyó el borrado de `contacts.phone` ENTERAMENTE en `contacts.phone_source`, y
 * R1 (4O-E4.1) hizo que `updateContact` mantuviera esa columna describiendo el número
 * realmente guardado. `createContact` quedó fuera de alcance y con una asimetría
 * declarada: escribía `phone` sin tocar `phone_source`, así que un teléfono
 * DEMOSTRABLEMENTE tecleado por un humano quedaba en NULL —el valor que significa «se
 * desconoce el origen»— indistinguible de las filas históricas cuya procedencia nadie
 * puede demostrar.
 *
 * H0.5 cierra esa asimetría: la creación manual declara `'manual'`.
 *
 * No es un cambio cosmético. `phone_source` es la única evidencia de procedencia que el
 * sistema tiene sobre `contacts.phone`, y el modelo normalizado que viene después
 * (`contact_phones` + `contact_phone_sources`) va a leer estas filas como su punto de
 * partida. Un NULL sobre un número que el sistema SÍ sabe de dónde vino es una pérdida
 * de información que el modelo oficial ya no podría reconstruir.
 *
 * Lo que esta suite NO afirma, a propósito:
 *
 *   * nada sobre `contacts.mobile_phone`. `phone_source` describe `phone`; esa columna
 *     sigue sin procedencia propia (`MOBILE_PHONE_PROVENANCE_PENDING`) y H0.5 no la
 *     inventa — inferirla desde `phone_source` fue justo el error que 4O-E4.1 retiró;
 *   * nada sobre las filas históricas con `phone_source IS NULL`. No hay backfill: un
 *     NULL histórico NO demuestra que el número fuese manual, y H1/H5 deben seguir
 *     leyéndolo como «procedencia desconocida».
 *
 * ═══════════════════════════════════════════════════════════════════
 * DEUDA DECLARADA, NO TOCADA POR H0.5
 * ═══════════════════════════════════════════════════════════════════
 *
 *   * HISTORICAL_MANUAL_PHONE_NULL_PROVENANCE_PENDING — toda fila creada a mano ANTES
 *     de H0.5 tiene `phone_source IS NULL`. Son posibles y existen por construcción
 *     (era el comportamiento del INSERT). NO se cuentan filas de Producción, no se lee
 *     PII y no se hace backfill: el NULL no distingue «manual antiguo» de «origen
 *     nunca conocido», así que inferirlo sería fabricar evidencia.
 *   * MOBILE_PHONE_PROVENANCE_PENDING — `mobile_phone` sigue sin columna de
 *     procedencia. H0 decidió resolverlo con el modelo normalizado, no añadiendo otro
 *     escalar.
 *   * PHONE_CONFIDENCE_DEAD_COLUMN_PENDING — `contacts.phone_confidence` no tiene
 *     ningún escritor que la POBLE. H0.5 tampoco la puebla: el patch compartido la
 *     lleva a NULL, que es el valor que el INSERT ya dejaba por defecto.
 *   * HUBSPOT_MOBILEPHONE_MAPPING_DOC_DRIFT_PENDING — `docs/HUBSPOT_CONTACT_FIELD_MAPPING.md`
 *     documenta `mobile_phone → mobilephone`, pero el sync real manda un único `phone`.
 *     No bloquea H1 y H0.5 no toca ni el doc ni el sync.
 *   * CONTACT_PHONE_RENDERING_CONSISTENCY_PENDING — las tablas y el detalle muestran
 *     `mobile_phone ?? phone` sin procedencia propia. Relevante en H4/H5.
 *
 * Sin proveedores, sin créditos, sin DB, sin red, sin DSAR real.
 * Requiere: node --import tsx --experimental-test-module-mocks --test <este archivo>
 */

import { describe, it, before, beforeEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
// __tests__ → contacts → modules → src → repo root
const repoRoot = join(here, '..', '..', '..', '..');
const read = (...parts: string[]) => readFileSync(join(repoRoot, ...parts), 'utf8');

const FAKE_ACCOUNT_ID = 'account-h05';
const FAKE_INTERNAL_USER_ID = 'internal-user-h05';

// ═══════════════════════════════════════════════════════════════
// Cliente Supabase falso: captura los INSERT, nunca sale a la red
// ═══════════════════════════════════════════════════════════════

interface CapturedWrite {
  table: string;
  payload: Record<string, unknown>;
}

let inserts: CapturedWrite[] = [];
let updates: CapturedWrite[] = [];
/** Filas devueltas por el SELECT de deduplicación. Vacío ⇒ no hay duplicado. */
let existingContacts: Record<string, unknown>[] = [];

type QueryResult = { data: unknown; error: unknown };

/**
 * Encadenado mínimo de PostgREST. Cada método devuelve `this`; el resultado se
 * resuelve al hacer `await` (la clase es thenable), que es exactamente como lo consume
 * la acción real.
 */
class FakeQuery implements PromiseLike<QueryResult> {
  private op: 'select' | 'insert' | 'update' = 'select';

  constructor(private readonly table: string) {}

  select(): this {
    return this;
  }
  eq(): this {
    return this;
  }
  is(): this {
    return this;
  }
  order(): this {
    return this;
  }
  limit(): this {
    return this;
  }
  single(): this {
    return this;
  }

  insert(payload: Record<string, unknown>): this {
    this.op = 'insert';
    inserts.push({ table: this.table, payload });
    return this;
  }

  update(payload: Record<string, unknown>): this {
    this.op = 'update';
    updates.push({ table: this.table, payload });
    return this;
  }

  private resolve(): QueryResult {
    if (this.table === 'internal_users') {
      return { data: { id: FAKE_INTERNAL_USER_ID }, error: null };
    }
    if (this.table === 'accounts') {
      return {
        data: { id: FAKE_ACCOUNT_ID, archived_at: null, pipeline_status: 'active' },
        error: null,
      };
    }
    if (this.table === 'contacts') {
      if (this.op === 'insert') return { data: { id: 'contact-h05' }, error: null };
      if (this.op === 'update') return { data: null, error: null };
      return { data: existingContacts, error: null };
    }
    if (this.table === 'contact_audit') return { data: null, error: null };
    throw new Error(`tabla inesperada en el test: ${this.table}`);
  }

  then<TResult1 = QueryResult, TResult2 = never>(
    onfulfilled?: ((value: QueryResult) => TResult1 | PromiseLike<TResult1>) | null,
    onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
  ): PromiseLike<TResult1 | TResult2> {
    return Promise.resolve(this.resolve()).then(onfulfilled, onrejected);
  }
}

function makeFakeClient() {
  return {
    auth: {
      getUser: async () => ({ data: { user: { id: 'auth-user-h05' } }, error: null }),
    },
    from: (table: string) => new FakeQuery(table),
  };
}

mock.module('@/lib/supabase/server', {
  namedExports: { createClient: async () => makeFakeClient() },
});

// `createContact` no redirige en el camino feliz; el mock existe para que un fallo de
// autenticación se vea como una excepción del test y no como una salida silenciosa.
mock.module('next/navigation', {
  namedExports: {
    redirect: (to: string) => {
      throw new Error(`redirect inesperado a ${to}`);
    },
  },
});

let createContact: typeof import('../actions').createContact;

before(async () => {
  ({ createContact } = await import('../actions'));
});

beforeEach(() => {
  inserts = [];
  updates = [];
  existingContacts = [];
});

/** Payload del INSERT en `contacts` de la última llamada. */
function insertedContact(): Record<string, unknown> {
  const rows = inserts.filter((w) => w.table === 'contacts');
  assert.equal(rows.length, 1, 'se esperaba exactamente un INSERT en `contacts`');
  return rows[0].payload;
}

/** Las 5 columnas de metadata que SOLO un proveedor puede haber escrito. */
const PROVIDER_ONLY_COLUMNS = [
  'phone_type',
  'phone_raw_type',
  'phone_revealed_at',
  'phone_processing_basis',
  'phone_confidence',
] as const;

function assertNoProviderMetadata(payload: Record<string, unknown>): void {
  for (const column of PROVIDER_ONLY_COLUMNS) {
    assert.equal(
      payload[column] ?? null,
      null,
      `un teléfono creado a mano no puede llevar ${column}: nadie lo reveló`,
    );
  }
}

// ═══════════════════════════════════════════════════════════════
// 1. El contrato de H0.5, sobre el escritor REAL
// ═══════════════════════════════════════════════════════════════

describe('4O-H0.5 — `createContact` declara la procedencia del teléfono manual', () => {
  it('A. con teléfono ⇒ `phone_source = manual`, y el número se guarda igual que antes', async () => {
    const result = await createContact({
      account_id: FAKE_ACCOUNT_ID,
      full_name: 'Ada Lovelace',
      phone: '+57 300 000 0000',
    });

    assert.deepEqual(result, { success: true, id: 'contact-h05' });
    const payload = insertedContact();
    assert.equal(payload.phone, '+57 300 000 0000');
    assert.equal(
      payload.phone_source,
      'manual',
      'el sistema SÍ sabe de dónde salió este número: lo tecleó un humano',
    );
    assertNoProviderMetadata(payload);
  });

  it('A2. el número se normaliza igual que antes de H0.5 (`trim`)', async () => {
    await createContact({
      account_id: FAKE_ACCOUNT_ID,
      full_name: 'Ada Lovelace',
      phone: '   +57 300 000 0000   ',
    });

    const payload = insertedContact();
    assert.equal(payload.phone, '+57 300 000 0000');
    assert.equal(payload.phone_source, 'manual');
  });

  it('B. sin teléfono ⇒ NO se declara procedencia (ni `manual` ni nada)', async () => {
    await createContact({ account_id: FAKE_ACCOUNT_ID, full_name: 'Ada Lovelace' });

    const payload = insertedContact();
    assert.equal(payload.phone, null);
    assert.equal(
      payload.phone_source ?? null,
      null,
      'sin número no hay dato del que declarar origen; `manual` sobre NULL sería metadata huérfana',
    );
    assertNoProviderMetadata(payload);
  });

  it('C. teléfono vacío ⇒ misma semántica de AUSENCIA que ya tenía la acción', async () => {
    for (const empty of ['', '   ']) {
      inserts = [];
      await createContact({
        account_id: FAKE_ACCOUNT_ID,
        full_name: 'Ada Lovelace',
        phone: empty,
      });

      const payload = insertedContact();
      assert.equal(payload.phone, null, `"${empty}" debe seguir significando ausencia`);
      assert.equal(
        payload.phone_source ?? null,
        null,
        'crear `manual` sobre un valor vacío afirmaría un origen para un dato que no existe',
      );
    }
  });

  it('D. sólo `mobile_phone` ⇒ NO se declara procedencia: `phone_source` describe `phone`', async () => {
    await createContact({
      account_id: FAKE_ACCOUNT_ID,
      full_name: 'Ada Lovelace',
      mobile_phone: '+57 311 111 1111',
    });

    const payload = insertedContact();
    assert.equal(payload.mobile_phone, '+57 311 111 1111');
    assert.equal(payload.phone, null);
    assert.equal(
      payload.phone_source ?? null,
      null,
      'declarar `manual` aquí haría que `phone_source` describiera una columna que no describe',
    );
    assert.equal(
      'mobile_phone_source' in payload,
      false,
      'H0.5 no inventa procedencia para `mobile_phone` (MOBILE_PHONE_PROVENANCE_PENDING)',
    );
  });

  it('E. ambos ⇒ `manual` describe SÓLO `phone`; sobre `mobile_phone` no se afirma nada', async () => {
    await createContact({
      account_id: FAKE_ACCOUNT_ID,
      full_name: 'Ada Lovelace',
      phone: '+57 300 000 0000',
      mobile_phone: '+57 311 111 1111',
    });

    const payload = insertedContact();
    assert.equal(payload.phone, '+57 300 000 0000');
    assert.equal(payload.phone_source, 'manual');
    assert.equal(payload.mobile_phone, '+57 311 111 1111');
    assert.equal('mobile_phone_source' in payload, false);
    assertNoProviderMetadata(payload);
  });

  it('el INSERT sigue siendo UNO solo: número y procedencia nunca viajan por separado', async () => {
    await createContact({
      account_id: FAKE_ACCOUNT_ID,
      full_name: 'Ada Lovelace',
      phone: '+57 300 000 0000',
    });

    assert.equal(inserts.filter((w) => w.table === 'contacts').length, 1);
    assert.equal(
      updates.filter((w) => w.table === 'contacts').length,
      0,
      'un UPDATE posterior abriría la ventana en la que el número existe sin su procedencia',
    );
  });

  it('el resto del payload no cambió: `source = manual` sigue describiendo el ORIGEN DEL CONTACTO', async () => {
    await createContact({
      account_id: FAKE_ACCOUNT_ID,
      full_name: 'Ada Lovelace',
      phone: '+57 300 000 0000',
      job_title: 'Ingeniera',
    });

    const payload = insertedContact();
    // `source` (fila) y `phone_source` (columna) son dimensiones distintas que aquí
    // coinciden en valor. Que coincidan no las hace la misma cosa: un contacto de
    // `source = 'apollo'` puede tener un teléfono manual, y al revés.
    assert.equal(payload.source, 'manual');
    assert.equal(payload.job_title, 'Ingeniera');
    assert.equal(payload.created_by, FAKE_INTERNAL_USER_ID);
    assert.equal(payload.contact_status, 'active');
  });
});

// ═══════════════════════════════════════════════════════════════
// 2. Privacidad: `manual` NO es borrable por una DSAR de proveedor
// ═══════════════════════════════════════════════════════════════

describe('4O-H0.5 — un teléfono manual no puede pasar por teléfono de proveedor', () => {
  it('la procedencia que emite la creación NO está en la allowlist de borrado (E4 intacto)', async () => {
    const { SUPPRESSIBLE_CONTACT_PHONE_SOURCES } = await import(
      '@/modules/contact-enrichment/phone-cache-suppression-core'
    );

    await createContact({
      account_id: FAKE_ACCOUNT_ID,
      full_name: 'Ada Lovelace',
      phone: '+57 300 000 0000',
    });

    const emitted = insertedContact().phone_source as string;
    assert.equal(
      (SUPPRESSIBLE_CONTACT_PHONE_SOURCES as readonly string[]).includes(emitted),
      false,
      'si `manual` entrara en la allowlist, una DSAR de Apollo/Lusha borraría un número ' +
        'que ningún proveedor escribió',
    );
  });

  it('el clasificador de borrabilidad rechaza la procedencia que emite la creación', async () => {
    const { isSuppressibleContactPhoneSource } = await import(
      '@/modules/contact-enrichment/phone-cache-suppression-core'
    );

    await createContact({
      account_id: FAKE_ACCOUNT_ID,
      full_name: 'Ada Lovelace',
      phone: '+57 300 000 0000',
    });
    const payload = insertedContact();

    assert.equal(
      isSuppressibleContactPhoneSource(payload.phone_source as string),
      false,
      'el teléfono creado a mano no puede ser objetivo de un borrado por procedencia de proveedor',
    );
    // Y el contraste: la misma función SÍ acepta lo que un proveedor escribió, así que
    // el rechazo de arriba mide la procedencia y no una función que siempre dice `false`.
    assert.equal(isSuppressibleContactPhoneSource('apollo_reveal'), true);
    assert.equal(isSuppressibleContactPhoneSource('lusha_reveal'), true);
  });

  it('el NULL previo a H0.5 también sobrevivía: el cambio no aflojó ninguna guarda', async () => {
    const { isSuppressibleContactPhoneSource } = await import(
      '@/modules/contact-enrichment/phone-cache-suppression-core'
    );
    // Antes de H0.5 la creación dejaba NULL. Ni antes ni ahora se borra: lo que H0.5
    // gana no es protección, es EVIDENCIA — distinguir «demostrablemente manual» de
    // «origen desconocido», que es lo que el modelo oficial necesitará leer.
    assert.equal(isSuppressibleContactPhoneSource(null), false);
    assert.equal(isSuppressibleContactPhoneSource('manual'), false);
  });
});

// ═══════════════════════════════════════════════════════════════
// 3. Mutantes que esta suite debe detectar
// ═══════════════════════════════════════════════════════════════

describe('4O-H0.5 — mutantes', () => {
  it('«presencia del campo ⇒ manual» quedaría atrapado por el caso B/C', () => {
    // La regla ingenua: si la clave viaja, declara `manual`. Sobre `createContact` el
    // riesgo no es el de R1 (destruir procedencia de proveedor: en un INSERT no hay
    // ninguna que destruir) sino AFIRMAR un origen para un teléfono que no existe.
    const mutantPresenceMeansManual = (phone: string | undefined) => ({
      phone: phone?.trim() || null,
      phone_source: phone !== undefined ? 'manual' : null,
    });

    assert.equal(mutantPresenceMeansManual('').phone, null);
    assert.equal(
      mutantPresenceMeansManual('').phone_source,
      'manual',
      'el mutante afirma origen sobre NULL — los casos B/C exigen lo contrario',
    );
  });

  it('«heredar tipo del proveedor» no tiene de dónde heredar en una creación', () => {
    // En un INSERT no hay fila previa, así que cualquier `phone_type` sólo puede salir
    // de inventarlo. `assertNoProviderMetadata` es lo que lo impide.
    assert.equal(PROVIDER_ONLY_COLUMNS.includes('phone_type'), true);
  });
});

// ═══════════════════════════════════════════════════════════════
// 4. Guardas estáticas de ALCANCE
// ═══════════════════════════════════════════════════════════════

function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
}

function createContactBody(): string {
  const source = stripComments(read('src', 'modules', 'contacts', 'actions.ts'));
  const start = source.indexOf('export async function createContact');
  assert.ok(start > 0);
  const rest = source.slice(start);
  const end = rest.indexOf('export async function updateContact');
  assert.ok(end > 0);
  return rest.slice(0, end);
}

describe('4O-H0.5 estático — el alcance declarado', () => {
  it('`createContact` NUNCA escribe una procedencia de proveedor', () => {
    const body = createContactBody();
    for (const provider of ['apollo_search', 'apollo_reveal', 'apollo_cache', 'lusha_reveal', 'provider_payload']) {
      assert.equal(
        body.includes(provider),
        false,
        `la creación manual no puede emitir ${provider}`,
      );
    }
  });

  it('`CreateContactInput` sigue sin aceptar tipo ni procedencia de teléfono', () => {
    const types = read('src', 'modules', 'contacts', 'types.ts');
    const iface = types.match(/interface CreateContactInput \{([\s\S]*?)\n\}/);
    assert.ok(iface, '`CreateContactInput` debe seguir existiendo');
    assert.equal(
      /phone_type|phone_source/.test(iface[1]),
      false,
      'si el input aceptara tipo o procedencia, H0.5 debe dejar de forzarlos y usarlos',
    );
  });

  it('el formulario de creación no gana selector de tipo ni de procedencia', () => {
    const drawer = stripComments(read('src', 'components', 'contacts', 'create-contact-drawer.tsx'));
    assert.equal(
      /phone_type|phone_source/.test(drawer),
      false,
      'un selector de tipo obligaría a que el patch reciba el valor introducido',
    );
  });

  it('H0.5 no toca `mobile_phone` en `createContact` (sigue como escalar sin procedencia)', () => {
    const body = createContactBody();
    assert.match(body, /mobile_phone: input\.mobile_phone\?\.trim\(\) \|\| null/);
    assert.equal(/mobile_phone_source/.test(body), false);
  });

  it('H0.5 es sin migración y sin backfill', () => {
    const body = createContactBody();
    assert.equal(
      /update\(\s*\{[^}]*phone_source/.test(body),
      false,
      'H0.5 aplica sólo a escrituras futuras: un NULL histórico NO demuestra origen manual',
    );

    const files = readdirSync(join(repoRoot, 'supabase', 'migrations'))
      .filter((f) => f.endsWith('.sql'))
      .sort();

    // ══════════════════════════════════════════════════════════
    // AGENT2-FINAL-INTEGRATION-PREPARATION-LOCAL-1 — guarda RE-AFILADA
    // ══════════════════════════════════════════════════════════
    //
    // OLD_ASSERTION (dos afirmaciones): el techo NUMERADO sigue donde estaba, y todo fichero SIN
    // numerar está DECLARADO aquí por nombre. La segunda existía porque los cuatro archivos de
    // Agente 2 nacieron con prefijo `LOCAL_` a propósito, y sin ella «llámalo LOCAL_ y desaparece
    // del radar» habría sido una vía de escape.
    //
    // WHY_OBSOLETE: la lista de excepciones se quedó vacía. La canonicalización renombró los
    // cuatro a 129/130/131/132, así que ya no hay ningún fichero fuera de la secuencia
    // desplegable que declarar.
    //
    // NEW_INVARIANT, ESTRICTAMENTE MÁS FUERTE: el conjunto de ficheros sin numerar es VACÍO —no
    // «declarado»—, y el techo numerado se afirma por nombre exacto igual que antes. H0.5 sigue
    // sin aportar esquema, que es lo único que esta guarda defiende de verdad.
    assert.deepEqual(
      files.filter((f) => !/^\d{3}_/.test(f)),
      [],
      'ningún fichero de migración puede quedar fuera de la secuencia numerada',
    );

    // Control NEGATIVO del filtro, sobre nombres SINTÉTICOS: si `\d{3}_` aceptara un prefijo no
    // numérico, la afirmación de arriba se quedaría vacía por el motivo equivocado.
    assert.equal(/^\d{3}_/.test('LOCAL_example_unnumbered.sql'), false);
    assert.equal(/^\d{3}_/.test('132_agent2_hubspot_legacy_sync_state_backfill.sql'), true);

    const numbered = files.filter((f) => /^\d{3}_/.test(f));
    // El techo lo movió 4O-H1 con la 114 (esquema oficial multi-teléfono, inerte) y
    // después 4O-H2 con la 115 (su privacidad: contadores de auditoría y la función
    // `suppress_official_contact_phone_sources`), y después 4O-H3 con la 116 (la APROBACIÓN
    // atómica del candidato sobre ese esquema: una sola función transaccional, sin DDL). Lo
    // que esta guarda fija es que H0.5 no aportó esquema, no cuál es el número más alto; el
    // nombre exacto se mantiene para que una migración colada por encima del último hito
    // conocido rompa la guarda.
    // BR-PRODUCTION-RELEASE mueve el techo a la 133: `133_br_candidate_identity_promotion.sql`,
    // la promoción VALLADA de la identidad fiscal resuelta de una candidata brasileña
    // (BR-SOURCE CUT D), numerada al volver ese trabajo a GitHub después de haber vivido en local
    // sin número mientras el espacio de nombres estaba en disputa. Crea UNA función
    // (`promote_candidate_fiscal_identity_fenced`) y sus permisos: sin tabla, sin columna, sin
    // índice, sin constraint y sin backfill. NO es de teléfono y no nombra ninguna tabla, columna
    // ni función de teléfono, que es lo que esta guarda vigila. AUTORADA y NO APLICADA.
    // BR-COMPACT-SNAPSHOT-PRODUCTIZATION mueve el techo a la 134:
    // `134_br_receita_compact_snapshot.sql`, la tabla dedicada y particionada del snapshot
    // nacional de Brasil. NO es de teléfono, no nombra ninguna tabla, columna ni función de
    // teléfono, y no edita el archivo de ninguna migración anterior. AUTORADA y NO APLICADA.
    // 🔴 AGENT1-LUSHA-CUT-L3 mueve el techo a la 135 (renumerada desde la 134 al integrarse en
    // serie después de que BR-COMPACT-SNAPSHOT-PRODUCTIZATION llegara primero a main con ese
    // número): `135_agent1_lusha_prospecting_request_fence.sql`, la valla DURABLE de una
    // petición de Lusha Company Prospecting: una tabla (`lusha_prospecting_request_fence`) y
    // tres funciones que se escriben ANTES del envío, para que una caída dura no repita una
    // petición que el proveedor quizá ya cobró. Es de Agente 1 y de seguridad de GASTO: no es de
    // teléfono, no es del catálogo y no nombra ninguna tabla, columna ni función de las cadenas
    // que esta guarda vigila. AUTORADA y NO APLICADA.
    assert.equal(
      numbered[numbered.length - 1],
      // AGENT1-MACRO-INDUSTRY-CATALOG-DISCOVERY-1 mueve el techo a la 119 (catálogo de
      // Macro Industrias, sin relación con teléfono). H0.5 sigue sin aportar esquema.
      // AGENT2A-P0-PREAPPROVAL-PHONE-IDENTITY-4 (Fase 1) mueve el techo a la 120:
      // `provider_suppressions` + `provider_suppression_audit` — supresión de teléfono por
      // identidad NATIVA del proveedor y SIN cuenta, backfill idempotente del tombstone
      // legado y `CREATE OR REPLACE` del helper transaccional. Es ADITIVA: no borra
      // columna, no suelta constraint y no reescribe ninguna migración anterior.
      // AGENT1-LUSHA-BUDGET-OVERSPEND-FIX-1 mueve el techo a la 121: la liquidación
      // TRUTHFUL del sobrepaso de presupuesto (Agente 1, contabilidad). No es de teléfono
      // —toca `wizard_budget_reservations` y `confirm_wizard_credits`— y H0.5 sigue sin
      // aportar esquema.
      // AGENT2A-SEARCH-MORE-PHONES-1 mueve el techo a la 122: «Buscar más números»
      // (Agente 2A). Es de teléfono, pero no de este hito: añade la modalidad `search_more`
      // y una función que AÑADE teléfonos al CANDIDATO, y no toca lo que esta guarda vigila.
      // AGENT1-PROVIDER-SEEN-MEMORY-2 mueve el techo a la 123: la memoria de qué empresa ya
      // nos mostró un proveedor de PAGO (Agente 1, economía de descubrimiento). NO es de
      // teléfono en absoluto: crea `provider_seen_entities`, que sólo guarda identidad de
      // EMPRESA —id nativo del proveedor y dominio normalizado— y no nombra ninguna tabla,
      // columna ni función de teléfono. Se declara NO aplicada en Producción.
      // AGENT2A-CROSS-PROVIDER-PHONE-IDENTITY-RESOLUTION-1 mueve el techo a la 124: la
      // identidad provider-native del reveal de teléfono. Es de teléfono, pero no de este
      // hito ni de lo que esta guarda vigila: no nombra `phone_source`, `contact_phones`
      // ni la creación manual. Se declara NO aplicada en Producción.
      // BR-SOURCE-FUNCTIONAL-CUT-A movió el techo a la 125 originalmente: la identidad MENSUAL
      // del snapshot de Receita (`source_period` + unicidad period-aware en
      // `source_company_snapshots`, estado de publicación en `source_snapshot_runs`). NO es de
      // teléfono y NO nombra ninguna tabla, columna ni función de la cadena de teléfono.
      //
      // BR-SOURCE CUT A.1 (reconciliación de esquema de producción antes de CUT B) RENUMERÓ esa
      // migración DOS VECES: 125→126→127 —su cuerpo SQL no cambió en nada que afecte a esta
      // cadena. El primer salto dejó sitio a una migración 125 genérica y nueva: unicidad de
      // `record_identity_key` sobre `source_company_snapshots` para fuentes NO brasileñas. El
      // segundo lo forzó AGENT1-CUT3B4-BATCH-IDENTITY-ATOMICITY, que reclamó el 126 de forma
      // independiente: el vallado optimista de la admisión por identidad de LOTE (Agente 1), que
      // añade `prospect_batches.identity_epoch` y dos funciones sobre `prospect_batches` y
      // `prospect_candidates`. Ninguna de las tres toca `phone_source`, `contact_phones` ni la
      // creación manual; la autoría se comprueba abajo archivo por archivo. Las tres AUTORADAS y
      // NO APLICADAS.
      // AGENT2A-POST-APPROVAL-OFFICIAL-CONTACT-PHONE-REVEAL-1 movió el techo a la 128: proyecta la
      // colección de teléfonos de un candidato YA APROBADO sobre el contacto que su propia
      // aprobación creó. NO crea ningún contacto (no hay `INSERT INTO public.contacts` en el
      // archivo) y no escribe `phone_source = 'manual'` por su cuenta: la procedencia sale de
      // `contact_phone_sources`, invertida con el MISMO builder que H0.5 ya usa. No añade
      // esquema. AUTORADA y NO APLICADA.
      // AGENT2-FINAL-INTEGRATION-PREPARATION-LOCAL-1 lo mueve a la 132 al canonicalizar el tramo
      // de Agente 2 —129 la completitud del `stale` de HubSpot, 130 su PROCEDENCIA durable, 131 la
      // re-emisión de la 128 que produce el pendiente con procedencia `reveal`, 132 la línea base
      // de los contactos ya vinculados—. Ninguna de las cuatro crea un contacto ni escribe
      // `phone_source`: la 131 hereda de la 128 el mismo builder invertido que H0.5 usa, y las
      // otras tres sólo escriben estado de sincronización en `contacts.metadata`. El barrido de
      // abajo lo comprueba sobre su SQL en vez de creerle a este comentario. Las cuatro AUTORADAS
      // y NO APLICADAS en remoto.
      // BR-COMPACT-SNAPSHOT-PRODUCTIZATION añade la 134: la tabla dedicada y particionada del
      // snapshot nacional de Brasil. No crea contacto alguno y no escribe `phone_source`.
      // AUTORADA y NO APLICADA en remoto. AGENT1-LUSHA-CUT-L3 añade la 135 (renumerada desde la
      // 134 al integrarse en serie después de que BR-COMPACT-SNAPSHOT-PRODUCTIZATION llegara
      // primero a main con ese número): la valla DURABLE de una petición de Lusha Prospecting.
      // Tampoco crea contacto alguno ni escribe `phone_source`. AUTORADA y NO APLICADA en remoto.
      // AGENT1-LUSHA-CUT-L4 anade la 136: el historial DURABLE de INTENTOS de una peticion de
      // Lusha Prospecting y el reclamo atomico de UN reintento seguro (solo tras un 429 o un
      // 5xx, que el contrato HUMANO del proveedor declara a 0 creditos). Es de Agente 1 y de
      // seguridad de gasto. AUTORADA y NO APLICADA.
      // AGENT1-WIZARD-BUDGET-ADMIN-F1B mueve el techo a la 137: la superficie ADMINISTRATIVA
      // del presupuesto del Wizard —`wizard_monthly_budget_periods.updated_by`, la bitácora
      // append-only `wizard_budget_period_changes` y dos funciones que escriben valor y
      // bitácora en una misma transacción—. Es de Agente 1 y de CONFIGURACIÓN de gasto: no
      // crea contacto alguno y no escribe `phone_source`. AUTORADA y NO APLICADA.
      // AGENT1-DISCARDED-PROSPECTS-REVIEW-1 mueve el techo a la 138: la disposición durable de
      // una empresa descartada, para "Descartadas" de Prospectos (issue #389). No crea contacto
      // alguno y no escribe `phone_source`. AUTORADA y NO APLICADA.
      // AGENT1-APOLLO-ROUND-EXECUTION-TIME-BUDGET mueve el techo a la 139, y
      // AGENT1-GLOBAL-COMPANY-IDENTITY-CLAIMS-1 a la 140 (reclamo global de identidad de
      // empresa). Ninguna crea contacto ni escribe `phone_source`. AUTORADAS y NO APLICADAS.
      // SOURCES-US-EIN-BY-NAME-1 mueve el techo a la 141: sólo amplía el CHECK de
      // `tax_identifier_type` en `accounts` y `prospect_candidates` con 'EIN' y 'NIF'. No crea
      // contacto ni escribe `phone_source`. AUTORADA y NO APLICADA.
      // AGENT1-COMPANY-BANK mueve el techo a la 142: el banco de empresas (tabla aparte
      // `agent1_company_bank`, sólo service_role). No es de teléfono, ni del catálogo, ni de BR,
      // ni de CUT3B4; no crea contacto ni escribe `phone_source`. AUTORADA y NO APLICADA.
      // AGENT1-RUN-LIVE-PROGRESS-1 mueve el techo a la 143: el progreso en vivo de una corrida del
      // Agente 1 para el chat (tabla aparte `agent1_run_progress`; escribe service_role y cada
      // usuario autenticado lee sólo su propia fila). No es de teléfono, ni del catálogo, ni de BR,
      // ni de CUT3B4; no crea contacto ni escribe `phone_source`. AUTORADA y NO APLICADA.
      // AGENT1-PARALLEL-RUNS-PHASE2-1 mueve el techo a la 144: varias ejecuciones activas por
      // usuario en la reserva del piloto (índice no único + paso 9 de `try_reserve_wizard_credits`
      // que lee `max_active_executions_per_user`; ninguna fila de datos). No es de teléfono, ni del
      // catálogo, ni de BR, ni de CUT3B4; no crea contacto ni escribe `phone_source`. AUTORADA y NO
      // APLICADA.
      // BULK-COMPANY-ASSIGNMENT-1 mueve el techo a la 145: asignar prospectos por revisar a otra
      // persona (columnas nulas `assigned_to`/`assigned_by`/`assigned_at` en `prospect_candidates`
      // + `candidate_assigned` en el CHECK de `prospect_candidate_audit`; ninguna fila de datos).
      // No es de teléfono, ni del catálogo, ni de BR, ni de CUT3B4; no crea contacto ni escribe
      // `phone_source`. AUTORADA y NO APLICADA.
      // SOURCES-VE-CLOSE-1 mueve el techo a la 146: los tipos de identificador fiscal aceptan 'RIF'
      // (amplía los CHECK `accounts_tax_identifier_type_check` y
      // `prospect_candidates_tax_identifier_type_check`, misma forma que la 141; ninguna fila de
      // datos). No es de teléfono, ni del catálogo, ni de BR, ni de CUT3B4. No crea contacto ni
      // escribe `phone_source`. AUTORADA y NO APLICADA.
      // AI-USAGE-FASE-2 mueve el techo a la 147: cinco columnas nulas de dimensión en
      // `provider_usage_logs` (agente, paso, país, macro industria, forma de búsqueda), un disparador
      // BEFORE INSERT que sólo rellena lo que llega en NULL y su relleno idempotente. No es tabla ni
      // función de la cadena de teléfono 109–117, ni del catálogo, ni de BR, ni de CUT3B4. AUTORADA y
      // NO APLICADA.
      // AGENT1-CORPORATE-TREE-1 mueve el techo a la 148: una tabla nueva
      // `agent1_company_relationships` (asociaciones entre empresas de la búsqueda en árbol del
      // Agente 1: grupo/matriz, filiales, la misma empresa en otros países), RLS de lectura para
      // usuarios activos y escritura sólo service_role. No es tabla ni función de la cadena de
      // teléfono 109–117, ni del catálogo, ni de BR, ni de CUT3B4. AUTORADA y NO APLICADA.
      // AGENT1-CORPORATE-TREE-2 mueve el techo a la 149: sin tabla nueva; CREATE OR REPLACE de
      // `provider_usage_batch_dimensions` para que `search_mode` prefiera la forma que declara el lote
      // (`prospect_batches.metadata->>'search_mode'`: árbol, proveedores, competidores) y su relleno
      // idempotente de `provider_usage_logs.search_mode`. No es tabla ni función de la cadena de
      // teléfono 109–117, ni del catálogo, ni de BR, ni de CUT3B4. AUTORADA y NO APLICADA.
      // AGENT1-SUPPLIER-SEARCH-CL-1 mueve el techo a la 150: una tabla nueva
      // `public_procurement_supplier_links` (resumen entidad compradora × proveedor de las compras
      // públicas; hoy las órdenes de compra mensuales de ChileCompra), RLS activada SIN políticas: sólo
      // service_role lee y escribe. No es tabla ni función de la cadena de teléfono 109–117, ni del
      // catálogo, ni de BR, ni de CUT3B4. AUTORADA y NO APLICADA.
      // AGENT1-AUDIT-HARDENING-1 mueve el techo a la 152: la 151 endurece `claim_enrichment_jobs`
      // (search_path fijo, recupera trabajos `processing` vencidos de `prospect_enrichment_jobs`,
      // EXECUTE sólo a service_role) y la 152 cruza NIT/dominio/LinkedIn en los reclamos de
      // identidad (`agent1_company_identity_claims`) y libera los reclamos de un lote archivado.
      // Ninguna es de teléfono, ni del catálogo, ni de BR, ni de CUT3B4; no crean contacto ni
      // escriben `phone_source`. AUTORADAS y NO APLICADAS.
      // AGENT3-FIRST-CALL-1 mueve el techo a la 153: la ficha de investigación y el paquete de
      // primera llamada del Agente 3 (`account_research_briefs`, `first_call_packs`). Tablas nuevas,
      // sin teléfono, catálogo, BR, CUT3B4 ni reclamos de identidad. AUTORADA y NO APLICADA.
      // AGENT1-SUPPLIER-REFERENCE-SUGGEST-1 mueve el techo a la 154: la función de sólo lectura
      // `suggest_public_procurement_buyers` (entidades públicas sugeridas en «Proveedores»). Sin
      // tablas, sin teléfono, catálogo, BR, CUT3B4 ni reclamos de identidad. AUTORADA y NO APLICADA.
      // APOLLO-SAVED-CONTACT-PHONES-1 mueve el techo a la 155 (la 154 es de compras públicas, PR #774):
      // dos funciones NUEVAS que importan a la cadena de teléfono los números que Apollo ya tiene
      // guardados (sin tabla, columna ni vocabulario nuevos). AUTORADA y NO APLICADA.
      // AGENT1-COMPETITOR-WATCH-1 mueve el techo a la 156 (tabla de referencias seguidas de Competidores; sin teléfonos, contactos, presupuesto ni HubSpot):
      // una tabla nueva `agent1_competitor_watches` (sólo service_role). AUTORADA y NO APLICADA.
      // AGENT1-CORPORATE-TREE-PHASE-C mueve el techo a la 157 (columnas de nivel en agent1_company_relationships; sin teléfonos, contactos, presupuesto ni HubSpot):
      // tres columnas nuevas (`parent_name`, `parent_relationship_id`, `depth`) y un índice. AUTORADA y NO APLICADA.
      // ROLE-GROWTH-1 mueve el techo a la 158 (fila `growth` en el catálogo de roles; sin tablas, teléfonos, contactos, presupuesto ni HubSpot). AUTORADA y NO APLICADA.
      // GROWTH-BULK-SEARCH-1 mueve el techo a la 159 (búsquedas masivas de Growth: dos tablas nuevas de sólo service_role y su RPC de reclamo; sin teléfonos, contactos, presupuesto ni HubSpot). AUTORADA y NO APLICADA.
      // Dueña 28-10 mueve el techo a la 160 (reserva del asistente sin topes del piloto: los límites salen de Configuración; sin teléfonos, contactos ni HubSpot). AUTORADA y NO APLICADA.
      // Dueña 28-10 mueve el techo a la 161 (descripción del rol Growth; sólo un UPDATE de texto en roles; sin teléfonos, contactos, presupuesto ni HubSpot). AUTORADA y NO APLICADA.
      // Dueña 09-11 mueve el techo a la 162 (mide el espacio de la base: sólo lee el catálogo de Postgres; sin datos, teléfonos, contactos, presupuesto ni HubSpot). AUTORADA y NO APLICADA.
      // Dueña 10-11 mueve el techo a la 163 (aprobadores, solicitudes y recargas de las reglas de presupuesto: tablas nuevas y una columna en budget_rules; sin teléfonos, contactos ni HubSpot). AUTORIZADA y NO APLICADA.
      // Dueña 11-11 mueve el techo a la 164 (el teléfono de HubSpot/manual no se reemplaza por el de Apollo/Lusha: dos triggers BEFORE UPDATE OF phone, sin esquema ni datos). AUTORIZADA y NO APLICADA.
      // Dueña 11-11 mueve el techo a la 165 (avisos de Slack configurables e historial de boletines; sin teléfono).
      // (la 165 fue el techo anterior)
      // Dueña 13-11 mueve el techo a la 166 (RLS por alcance comercial en empresas, contactos y búsquedas; sin tablas, teléfonos, presupuesto ni HubSpot). AUTORIZADA y NO APLICADA.
      // Revisión 16-11 mueve el techo a la 167 (candado por búsqueda del rescate con IA; sin tablas ni teléfonos). NO APLICADA.
      // Comentarios y alertas (168): tabla nueva sólo de servidor; sin teléfonos, presupuesto ni HubSpot. NO APLICADA.
      // Contacto legacy → colección oficial (169): UNA función nueva que mete el escalar del contacto a contact_phones con procedencia legacy_incumbent (unknown, manual); no edita la cadena 109–131, sin tabla, columna ni vocabulario nuevos; sin presupuesto ni HubSpot. NO APLICADA.
      // Cotizador de Ventas (170): dos tablas nuevas (sales_quotes y sales_quote_approvers), sólo service_role; no toca teléfonos, contactos, candidatos, presupuesto ni HubSpot. NO APLICADA.
      // Dominios secundarios de la empresa (171): una columna nueva en accounts (additional_domains) con su índice; no toca teléfonos, contactos, candidatos, presupuesto ni HubSpot. NO APLICADA.
      // «Posibles contactos con otros dominios» (172): amplía los estados de contact_enrichment_candidates con `other_domain_pending` y un índice parcial; no toca teléfonos, contactos, presupuesto ni HubSpot. NO APLICADA.
      // Dólares del teléfono en el candidato (173): trigger que deriva phone_reveal_cost_usd de los créditos y la tarifa activa; sin esquema ni backfill. NO APLICADA.
      // Búsqueda extendida (174): tablas apollo_extended_search_settings y apollo_extended_searches (sólo servicio); no toca teléfonos de candidatos ni contactos. NO APLICADA.
      // Estados de empresa y «Tus vistas» (175) + jefe directo en cascada (176): esquema de empresas y alcance; no tocan teléfonos, contactos, presupuesto ni HubSpot. NO APLICADAS.
      '176_commercial_scope_reports_cascade.sql',
      'H0.5 no añade esquema: `phone_source` y `manual` ya existen desde la 094',
    );
    for (const agent2 of [
      '129_agent2_contact_hubspot_stale_completeness.sql',
      '130_agent2_contact_hubspot_stale_source.sql',
      '131_agent2_post_approval_reveal_stale_producer.sql',
      '132_agent2_hubspot_legacy_sync_state_backfill.sql',
    ]) {
      assert.ok(numbered.includes(agent2), `falta ${agent2}`);
      const sql = readFileSync(join(repoRoot, 'supabase', 'migrations', agent2), 'utf8');
      // Lo que H0.5 vigila es la CREACIÓN manual del contacto. Ninguna de las cuatro crea uno:
      // proyectan y sincronizan sobre contactos que ya existen.
      //
      // Lo que NO se afirma, porque sería falso: que no escriban `phone_source`. La 129 y la 130
      // re-emiten la 115 y la 117, y ésas SÍ lo escriben —desde `contact_phone_sources`, con la
      // misma inversión que H0.5 usa—, que es precisamente el reparto correcto y no una
      // violación. Y `'manual'` aparece en su texto porque está en la allowlist de fuentes
      // legadas suprimibles de 4O-E4, heredada de la 115.
      assert.equal(
        /INSERT INTO public\.contacts[^_]/i.test(sql),
        false,
        `${agent2} crea un contacto: la creación manual es de H0.5 y de nadie más`,
      );
    }
  });

  it('H0.5 NO crea el modelo oficial multi-teléfono (eso es H1)', () => {
    const source = read('src', 'modules', 'contacts', 'actions.ts');
    assert.equal(/contact_phones|contact_phone_sources/.test(source), false);
  });

  it('HubSpot no recibe la procedencia: `phone_source` no es un campo sincronizable', () => {
    const sync = stripComments(read('src', 'modules', 'contacts', 'contact-hubspot-sync-core.ts'));
    assert.equal(
      /phone_source/.test(sync),
      false,
      '`phone_source` es evidencia interna de privacidad, no una propiedad de CRM',
    );
  });
});
