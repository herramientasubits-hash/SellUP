/**
 * Tests — orden de personas Apollo antes del recorte a 10 y del completado pagado
 * (AGENT2A-APOLLO-PEOPLE-PRIORITY-1, caso Levi's México 30-11). Sin red, sin DB.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { isLocalToSearch, prioritizeApolloPeople } from '../apollo-people-priority';
import { searchApolloPeopleForCompany } from '../apollo-people-adapter';
import {
  selectInsufficientsForCompletion,
  type ClassifiedCandidate,
} from '../contact-completion-adapter';
import { classifyContactRelevance } from '../contact-relevance-classifier';
import type { NormalizedApolloContact } from '../contact-normalizer';
import type { ApolloPerson, PeopleApiSearchQuery } from '@/server/integrations/apollo-client';

function person(id: string, title: string, over: Partial<ApolloPerson> = {}): ApolloPerson {
  // Como la búsqueda gratuita: apellido oculto, sin correo ni LinkedIn ⇒ no revisable.
  return {
    id,
    first_name: `Nombre${id}`,
    last_name: null,
    last_name_obfuscated: 'Lu***a',
    title,
    email: null,
    linkedin_url: null,
    phone_numbers: [],
    organization: null,
    ...over,
  } as ApolloPerson;
}

const notReviewable = () => false;

describe('isLocalToSearch', () => {
  it('local si vino del intento por país, si su país es el buscado o si el cargo nombra la región', () => {
    assert.equal(isLocalToSearch({ person: person('a', 'HR Generalist'), fromLocationAttempt: true }, 'Mexico'), true);
    assert.equal(
      isLocalToSearch({ person: person('b', 'HR Director', { country: 'México' }), fromLocationAttempt: false }, 'Mexico'),
      true,
    );
    assert.equal(
      isLocalToSearch(
        { person: person('c', 'Sr. Director Human Resources Latin America'), fromLocationAttempt: false },
        'Mexico',
      ),
      true,
    );
    assert.equal(
      isLocalToSearch({ person: person('d', 'Sr. Director HRBP Latam'), fromLocationAttempt: false }, 'Mexico'),
      true,
    );
    assert.equal(
      isLocalToSearch({ person: person('e', 'HR Director Mexico'), fromLocationAttempt: false }, 'Mexico'),
      true,
    );
  });

  it('de fuera si nada lo ubica en el país o la región', () => {
    assert.equal(
      isLocalToSearch(
        { person: person('f', 'Chief Human Resources Officer', { country: 'United States' }), fromLocationAttempt: false },
        'Mexico',
      ),
      false,
    );
  });
});

describe('prioritizeApolloPeople', () => {
  it('revisables → locales → más senior → orden original', () => {
    const ordered = prioritizeApolloPeople(
      [
        { person: person('generalista', 'HR Generalist', { seniority: 'entry' }), fromLocationAttempt: true },
        { person: person('chro-us', 'CHRO', { country: 'United States' }), fromLocationAttempt: false },
        { person: person('director-latam', 'Sr. Director Human Resources Latin America', { seniority: 'director' }), fromLocationAttempt: false },
        { person: person('manager', 'HR Manager', { seniority: 'manager' }), fromLocationAttempt: true },
        { person: person('revisable', 'HR Coordinator'), fromLocationAttempt: true },
      ],
      'Mexico',
      (p) => p.id === 'revisable',
    );
    assert.deepEqual(
      ordered.map((p) => p.id),
      ['revisable', 'director-latam', 'manager', 'generalista', 'chro-us'],
    );
  });

  it('nunca descarta ni duplica', () => {
    const entries = Array.from({ length: 7 }, (_, i) => ({ person: person(`p${i}`, 'HR Analyst'), fromLocationAttempt: i % 2 === 0 }));
    const ordered = prioritizeApolloPeople(entries, 'Mexico', notReviewable);
    assert.deepEqual([...ordered.map((p) => p.id)].sort(), entries.map((e) => e.person.id).sort());
  });
});

describe('searchApolloPeopleForCompany — caso Levi\'s México', () => {
  it('los directores regionales de los otros intentos entran en los 10 aunque el país ya llene el cupo', async () => {
    const countryPeople = Array.from({ length: 10 }, (_, i) =>
      person(`mx${i}`, i % 2 ? 'HR Generalist' : 'Human Resources Coordinator', { seniority: 'entry' }),
    );
    const anyCountryPeople = [
      person('fabiola', 'Sr. Director Human Resources Latin America', { seniority: 'director' }),
      person('montse', 'Sr. Director HRBP Latam', { seniority: 'director' }),
      ...countryPeople.slice(0, 3),
    ];
    const leadershipPeople = [person('chro-global', 'Chief Human Resources Officer', { seniority: 'c_suite', country: 'United States' })];

    const result = await searchApolloPeopleForCompany(
      { runId: 'run-levis', companyName: "Levi's México", companyDomain: 'levi.com.mx', companyCountryCode: 'MX' },
      {
        isConnected: async () => true,
        resolveOrganization: async () =>
          ({
            organizationId: '5e566cf5eff1740001290648',
            organizationName: "Levi's México",
            organizationDomain: 'levistrauss.com',
            resolutionStatus: 'found_by_domain',
            resolutionMethod: 'domain',
            diagnostics: { domain_query_results: 1, name_query_results: 0 },
          }) as never,
        searchPeople: async () => ({ success: true, data: [] }),
        isDocumentedPeopleSearchEnabled: () => true,
        searchPeopleByQuery: async (query: PeopleApiSearchQuery) => {
          if (query.person_locations?.length) return { success: true, data: countryPeople };
          if (query.person_titles?.length) return { success: true, data: anyCountryPeople };
          return { success: true, data: leadershipPeople };
        },
      },
    );

    assert.equal(result.status, 'success');
    const ids = result.people.map((p) => p.id);
    assert.equal(ids.length, 10, 'mismo tope de siempre');
    assert.deepEqual(ids.slice(0, 2), ['fabiola', 'montse']);
    assert.equal(ids.includes('chro-global'), false, 'el de fuera no desplaza a los del país');
  });
});

function contact(id: string, title: string, seniority: string | null): NormalizedApolloContact {
  return {
    firstName: id,
    lastName: null,
    fullName: id,
    title,
    seniority,
    department: 'human resources',
    country: 'Mexico',
    linkedinUrl: null,
    email: null,
    phone: null,
    source: 'apollo',
    sourceContactId: `apollo-${id}`,
    confidence: 0.5,
    enrichmentMetadata: { provider: 'apollo' },
  };
}

function classified(c: NormalizedApolloContact): ClassifiedCandidate {
  return {
    contact: c,
    relevance: classifyContactRelevance({
      fullName: c.fullName,
      firstName: c.firstName,
      lastName: c.lastName,
      title: c.title,
      email: c.email,
      linkedinUrl: c.linkedinUrl,
      phone: c.phone,
    }),
  };
}

describe('selectInsufficientsForCompletion — el crédito va primero al más senior', () => {
  it('con el mismo puntaje, el director gana a los generalistas que llegaron antes', () => {
    const pool = [
      classified(contact('Ana', 'HR Generalist', 'entry')),
      classified(contact('Lizbeth', 'Human Resources Coordinator', 'entry')),
      classified(contact('Karla', 'HR Project Manager', 'manager')),
      classified(contact('Fabiola', 'Sr. Director Human Resources Latin America', 'director')),
    ];
    for (const item of pool) assert.equal(item.relevance.relevanceStatus, 'insufficient_data');

    const picked = selectInsufficientsForCompletion(pool, 0, 2).map((c) => c.contact.fullName);
    assert.equal(picked[0], 'Fabiola');
  });
});
