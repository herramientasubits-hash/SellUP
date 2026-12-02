// Propuesta 01-12 — reparto de Lusha Prospecting: dominio de la empresa → revisión; otro dominio
// con perfil → «Posibles contactos con otros dominios»; pedido B por LinkedIn → revisión con señal.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { emailDomainConsistency, isLinkedinFallbackEmailFromOtherCompany, partitionLushaProspectingContacts } from '../lusha-prospecting-partition';

const people = [
  { id: 'a', fqdn: 'comercialcastro.cl', hr: true },
  { id: 'b', fqdn: 'castro.red', hr: true },
  { id: 'c', fqdn: 'otra.com', hr: true },
  { id: 'd', fqdn: 'otra.com', hr: false },
  { id: 'e', fqdn: null, hr: true },
];

describe('partitionLushaProspectingContacts', () => {
  it('pedido A: secundarios aceptados; otro dominio con perfil al apartado; sin perfil descartado', () => {
    const r = partitionLushaProspectingContacts({
      contacts: people,
      domains: ['comercialcastro.cl', 'castro.red'],
      viaLinkedin: false,
      isRoleRelevant: (c) => c.hr,
    });
    assert.deepEqual(r.forReview.map((x) => [x.contact.id, x.possibleRelatedDomain]), [
      ['a', false],
      ['b', false],
    ]);
    assert.deepEqual(r.otherDomain.map((c) => c.id), ['c']);
    assert.deepEqual(r.discardedDomains, ['otra.com']);
    assert.equal(r.counts.discarded_by_role, 1);
  });

  it('pedido B (LinkedIn): dominio desconocido + perfil → revisión con possible_related_domain', () => {
    const r = partitionLushaProspectingContacts({
      contacts: people,
      domains: ['comercialcastro.cl'],
      viaLinkedin: true,
      isRoleRelevant: (c) => c.hr,
    });
    const flagged = r.forReview.filter((x) => x.possibleRelatedDomain).map((x) => x.contact.id);
    assert.deepEqual(flagged, ['b', 'c', 'e']);
    assert.equal(r.otherDomain.length, 0);
    // Sin perfil: descartado igual.
    assert.equal(r.forReview.some((x) => x.contact.id === 'd'), false);
  });

  it('sin dominios (por nombre): regla de siempre, pasa quien trae dominio', () => {
    const r = partitionLushaProspectingContacts({ contacts: people, domains: [], viaLinkedin: false, isRoleRelevant: (c) => c.hr });
    assert.deepEqual(r.forReview.map((x) => x.contact.id), ['a', 'b', 'c']);
    assert.equal(r.otherDomain.length, 0);
  });
});

describe('emailDomainConsistency', () => {
  it('un correo con dominio secundario da match', () => {
    assert.equal(emailDomainConsistency('castro.red', ['comercialcastro.cl', 'castro.red']).status, 'match');
    assert.equal(emailDomainConsistency('otra.com', ['comercialcastro.cl']).status, 'mismatch');
    assert.equal(emailDomainConsistency(null, ['a.com']).status, 'unknown');
  });
});

describe('isLinkedinFallbackEmailFromOtherCompany', () => {
  const companyDomains = ['hunterdouglas.com.co', 'hunterdouglas.com'];
  it('correo de otra empresa (ni de la ficha ni del dominio de Lusha) → true', () => {
    assert.equal(
      isLinkedinFallbackEmailFromOtherCompany({ emailDomain: 'amarilo.com', companyDomains, lushaPersonDomain: 'hunterdoglas.com.co' }),
      true,
    );
  });
  it('correo de la ficha (principal o secundario, con www o mayúsculas) → false', () => {
    assert.equal(isLinkedinFallbackEmailFromOtherCompany({ emailDomain: 'HunterDouglas.com', companyDomains, lushaPersonDomain: null }), false);
    assert.equal(isLinkedinFallbackEmailFromOtherCompany({ emailDomain: 'www.hunterdouglas.com.co', companyDomains, lushaPersonDomain: null }), false);
  });
  it('correo del dominio que Lusha asocia a la persona → false (posible dominio relacionado)', () => {
    assert.equal(
      isLinkedinFallbackEmailFromOtherCompany({ emailDomain: 'hdlao.com', companyDomains, lushaPersonDomain: 'hdlao.com' }),
      false,
    );
  });
  it('sin correo → false', () => {
    assert.equal(isLinkedinFallbackEmailFromOtherCompany({ emailDomain: null, companyDomains, lushaPersonDomain: 'x.com' }), false);
  });
});
