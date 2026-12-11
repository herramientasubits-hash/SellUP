import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeHubSpotLabel, pickLlamatonStatusProperty, resolveLlamatonStatusFilter } from '../llamaton-hubspot-status';

describe('llamatón · propiedad «Enrichment status» de HubSpot', () => {
  it('normaliza tildes, mayúsculas y espacios', () => {
    assert.equal(normalizeHubSpotLabel('  Envío   SellUp '), 'envio sellup');
  });

  it('elige la propiedad por nombre interno o, si no, por etiqueta', () => {
    const byLabel = pickLlamatonStatusProperty([{ name: 'x_status', label: 'Enrichment Status' }, { name: 'other', label: 'Otra' }]);
    assert.equal(byLabel?.name, 'x_status');
    const byName = pickLlamatonStatusProperty([{ name: 'enrichment_status', label: 'Cualquiera' }]);
    assert.equal(byName?.name, 'enrichment_status');
    assert.equal(pickLlamatonStatusProperty([{ name: 'other', label: 'Otra' }]), null);
  });

  it('🔴 filtra por el VALOR interno de la opción «Envío SellUp», no por lo que se ve', () => {
    const filter = resolveLlamatonStatusFilter({
      name: 'enrichment_status',
      label: 'Enrichment status',
      type: 'enumeration',
      options: [
        { label: 'No solicitado', value: 'no_solicitado' },
        { label: 'Envío SellUp', value: 'envio_sellup_123' },
      ],
    });
    assert.deepEqual(filter, {
      propertyName: 'enrichment_status',
      propertyLabel: 'Enrichment status',
      value: 'envio_sellup_123',
      valueLabel: 'Envío SellUp',
    });
  });

  it('sin la opción ⇒ null (Growth aún no la creó); texto libre ⇒ la etiqueta', () => {
    assert.equal(resolveLlamatonStatusFilter({ name: 'p', type: 'enumeration', options: [{ label: 'Otra', value: 'o' }] }), null);
    assert.equal(resolveLlamatonStatusFilter({ name: 'p', type: 'string', options: [] })?.value, 'Envío SellUp');
  });
});
