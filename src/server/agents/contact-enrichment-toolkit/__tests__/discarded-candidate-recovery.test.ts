// Propuesta 01-12, 6.6 — descartado en otra empresa: se recupera y se complementa.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mergeRecoveredCandidate } from '../discarded-candidate-recovery';

const B = ['empresab.com', 'b-secundario.com'];

describe('mergeRecoveredCandidate', () => {
  it('dato que choca: manda la búsqueda más reciente', () => {
    const m = mergeRecoveredCandidate({
      fresh: { title: 'Gerente de RR. HH.', email: 'ana@empresab.com' },
      previous: { title: 'Analista', email: 'ana@empresaa.com' },
      domains: B,
    });
    assert.equal(m.title, 'Gerente de RR. HH.');
    assert.equal(m.email, 'ana@empresab.com');
    assert.equal(m.previous_email_secondary, 'ana@empresaa.com');
    assert.deepEqual(m.secondary_emails, ['ana@empresaa.com']);
  });

  it('dato que falta en el nuevo: se toma del descartado', () => {
    const m = mergeRecoveredCandidate({
      fresh: { title: 'CHRO', linkedin_url: null },
      previous: { linkedin_url: 'https://www.linkedin.com/in/ana', apollo_person_id: 'ap-1' },
      domains: B,
    });
    assert.equal(m.linkedin_url, 'https://www.linkedin.com/in/ana');
    assert.equal(m.apollo_person_id, 'ap-1');
    assert.ok(m.recovered_fields.includes('linkedin_url'));
  });

  it('teléfonos: 2 del descartado + 1 distinto del nuevo → 3, sin repetir', () => {
    const m = mergeRecoveredCandidate({
      fresh: { phone: '+57 300 111 2222' },
      previous: { phone: '+573001112222', phones: ['+57 310 333 4444', '+57 320 555 6666'] },
      domains: B,
    });
    assert.equal(m.phones.length, 3);
    assert.equal(m.phone, '+57 300 111 2222');
  });

  it('correo anterior con dominio EXACTO de B (secundario) y búsqueda sin correo → principal', () => {
    const m = mergeRecoveredCandidate({ fresh: {}, previous: { email: 'ana@b-secundario.com' }, domains: B });
    assert.equal(m.email, 'ana@b-secundario.com');
    assert.equal(m.needs_email_reveal, false);
  });

  it('correo anterior de otro dominio o subdominio → secundario y «Revelar correo»', () => {
    for (const email of ['ana@empresaa.com', 'ana@mail.empresab.com']) {
      const m = mergeRecoveredCandidate({ fresh: {}, previous: { email }, domains: B });
      assert.equal(m.email, null);
      assert.equal(m.previous_email_secondary, email);
      assert.equal(m.needs_email_reveal, true);
    }
  });
});
