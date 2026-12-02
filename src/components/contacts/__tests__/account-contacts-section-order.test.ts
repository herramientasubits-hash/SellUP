import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// Bryan 25-11: orden fijo de la pestaña Contactos de la empresa, en el panel y en la página:
// 1) Contactos (aprobados) → 2) tarjetas Total/Decisores/Champions/Inactivos →
// 3) Contactos de otras fuentes → 4) Contactos en HubSpot. Reemplaza la regla anterior
// (Sportium 25-11) que subía HubSpot arriba cuando la empresa no tenía contactos en SellUp.

const page = readFileSync('src/app/(sellup)/accounts/[accountId]/page.tsx', 'utf8');
const pageTab = readFileSync('src/components/contacts/account-contacts-tab-client.tsx', 'utf8');
const sheet = readFileSync('src/components/accounts/account-detail-sheet.tsx', 'utf8');
const tab = readFileSync('src/components/contacts/contacts-tab.tsx', 'utf8');

test('pestaña: la tabla de Contactos va antes de las tarjetas de resumen', () => {
  const table = tab.indexOf('<TableShell');
  const cards = tab.indexOf('title="Total"');
  assert.ok(table > -1 && cards > tab.indexOf('</TableShell>'));
  assert.ok(cards < tab.indexOf('function ContactRow'));
});

test('página: Contactos → otras fuentes → HubSpot, sin condición por cantidad', () => {
  assert.ok(pageTab.indexOf('<ContactsTab') < pageTab.indexOf('<AccountOtherSourcesContacts'));
  const list = page.indexOf('<AccountContactsTabClient');
  const hubspot = page.indexOf('<AccountHubSpotContacts');
  assert.ok(list > -1 && hubspot > list);
  assert.equal(page.split('<AccountHubSpotContacts').length, 2);
  assert.ok(!page.includes('contacts.length === 0 &&'));
  assert.ok(page.includes('hasHubSpotCompany={!!hubspotCompanyId}'));
});

test('panel lateral: mismo orden, HubSpot siempre al final', () => {
  const contacts = sheet.indexOf('<ContactsTab');
  const others = sheet.indexOf('<AccountOtherSourcesContacts');
  const hubspot = sheet.indexOf('{hubspotBlock}');
  assert.ok(contacts > -1 && others > contacts && hubspot > others);
  assert.ok(!sheet.includes('hubspotFirst'));
  assert.ok(sheet.includes('hasHubSpotCompany={!!data.account.hubspot_company_id}'));
});

test('el vacío menciona los contactos de HubSpot cuando hay ficha', () => {
  assert.ok(tab.includes('hasHubSpotCompany ? EMPTY_CONTACTS_WITH_HUBSPOT_DESCRIPTION : EMPTY_CONTACTS_DESCRIPTION'));
  assert.match(tab, /EMPTY_CONTACTS_WITH_HUBSPOT_DESCRIPTION =\s*'[^']*Contactos en HubSpot[^']*Traer/);
});

// Bryan 25-11: vacíos que no ocupan pantalla y el título «Contactos aprobados».
const emptyState = readFileSync('src/components/ui/empty-state.tsx', 'utf8');
const others = readFileSync('src/components/accounts/account-other-sources-contacts-section.tsx', 'utf8');
const hubspot = readFileSync('src/components/hubspot/hubspot-contacts-section.tsx', 'utf8');

test('la tabla se titula «Contactos aprobados»', () => {
  assert.match(tab, /Contactos aprobados\s*\{contacts\.length > 0/);
});

test('sin contactos no se pintan las tarjetas de resumen', () => {
  assert.ok(tab.includes('summary.total > 0 && ('));
  assert.ok(tab.indexOf('summary.total > 0 && (') < tab.indexOf('title="Total"'));
});

test('los vacíos de la pestaña son de una sola línea (variante compact)', () => {
  assert.match(emptyState, /variant\?: "card" \| "plain" \| "compact"/);
  assert.match(tab, /variant="compact"\s*icon=\{Users\}\s*title="Sin contactos aprobados"/);
  assert.match(others, /variant="compact"[\s\S]{0,80}title=\{ACCOUNT_OTHER_SOURCES_COPY\.emptyTitle\}/);
  assert.match(hubspot, /variant="compact"[\s\S]{0,80}title=\{onlyMissing \? 'Todos están en SellUp'/);
});

// Propuesta 01-12: «Posibles contactos con otros dominios» es la QUINTA y última sección, debajo
// de «Contactos en HubSpot», en el panel y en la página; su vacío es de una línea.
const otherDomain = readFileSync('src/components/accounts/account-other-domain-contacts-section.tsx', 'utf8');

test('página: «Posibles contactos con otros dominios» al final, debajo de HubSpot', () => {
  const hubspot = page.indexOf('<AccountHubSpotContacts');
  const otherDomainIdx = page.indexOf('<AccountOtherDomainContactsClient');
  assert.ok(hubspot > -1 && otherDomainIdx > hubspot);
});

test('panel lateral: «Posibles contactos con otros dominios» después de {hubspotBlock}', () => {
  const hubspot = sheet.indexOf('{hubspotBlock}');
  const otherDomainIdx = sheet.indexOf('<AccountOtherDomainContacts');
  assert.ok(hubspot > -1 && otherDomainIdx > hubspot);
});

test('«Posibles contactos con otros dominios»: vacío compacto y agrupado por dominio', () => {
  assert.match(otherDomain, /variant="compact" className="px-0" icon=\{Globe\} title=\{OTHER_DOMAIN_COPY\.emptyTitle\}/);
  assert.ok(otherDomain.includes('groupOtherDomainCandidatesByDomain(candidates)'));
});
