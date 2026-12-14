import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildAccountOutOfScopeMessage } from '../account-owner-message';
import { buildReassignedCompanyMessage } from '../../contact-enrichment/candidate-company-reassignment-message';

test('dice de quién es la empresa y qué hacer para aprobar', () => {
  const msg = buildAccountOutOfScopeMessage({ companyName: 'ARCOR Chile', ownerName: 'Diego Osorio' }, 'approve_contact');
  assert.match(msg, /«ARCOR Chile» está a cargo de Diego Osorio/);
  assert.match(msg, /aprobar este contacto/);
  assert.match(msg, /Responsable/);
});

test('sin datos de la empresa no inventa nombres', () => {
  const msg = buildAccountOutOfScopeMessage({ companyName: null, ownerName: null }, 'search_contacts');
  assert.doesNotMatch(msg, /null|undefined/);
  assert.match(msg, /buscar contactos/);
});

test('asociar a una empresa de otra persona avisa quién debe tenerla', () => {
  const msg = buildReassignedCompanyMessage({
    companyName: 'ARCOR Chile', unchanged: false, ownerId: 'diego', ownerName: 'Diego Osorio', searcherId: 'heber', searcherName: 'Heber Pardo',
  });
  assert.match(msg, /Ojo: en SellUp la empresa está a cargo de Diego Osorio, no de Heber Pardo/);
  assert.doesNotMatch(msg, /Ya se puede aprobar/);
});

test('asociar a una empresa propia confirma que ya se puede aprobar', () => {
  const msg = buildReassignedCompanyMessage({
    companyName: 'ARCOR Chile', unchanged: false, ownerId: 'heber', ownerName: 'Heber Pardo', searcherId: 'heber', searcherName: 'Heber Pardo',
  });
  assert.match(msg, /Ya se puede aprobar el contacto/);
});

test('empresa sin responsable lo dice', () => {
  const msg = buildReassignedCompanyMessage({
    companyName: 'X', unchanged: true, ownerId: null, ownerName: null, searcherId: 'heber', searcherName: 'Heber Pardo',
  });
  assert.match(msg, /no tiene responsable en SellUp/);
});
