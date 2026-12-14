import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { llamatonDayKey, llamatonErrorStreaks, llamatonShouldGiveUp, LLAMATON_MAX_ERROR_DAYS } from '../llamaton-retry';
import { llamatonCompleteness } from '../llamaton-apply';
import { describeMissing } from '../llamaton-report-text';

const NOW = new Date('2026-12-14T13:05:00Z'); // 8:05 Bogotá del 14-12
const at = (day: number, hourUtc = 13) => `2026-12-${String(day).padStart(2, '0')}T${String(hourUtc).padStart(2, '0')}:00:00Z`;

describe('llamatón · racha de días con error', () => {
  it('el día se cuenta en hora de Bogotá', () => {
    assert.equal(llamatonDayKey(new Date('2026-12-14T03:00:00Z')), '2026-12-13');
    assert.equal(llamatonDayKey(new Date('2026-12-14T13:00:00Z')), '2026-12-14');
  });

  it('3 días seguidos con error ⇒ racha 3 ⇒ deja de reintentar', () => {
    const streaks = llamatonErrorStreaks(
      [11, 12, 13].map((d) => ({ hubspotCompanyId: 'A', at: at(d), status: 'error' })),
      NOW,
    );
    assert.equal(streaks.get('A'), 3);
    assert.equal(llamatonShouldGiveUp(streaks.get('A')), true);
    assert.equal(LLAMATON_MAX_ERROR_DAYS, 3);
  });

  it('un día sin error corta la racha', () => {
    const streaks = llamatonErrorStreaks(
      [
        { hubspotCompanyId: 'A', at: at(10), status: 'error' },
        { hubspotCompanyId: 'A', at: at(11), status: 'error' },
        { hubspotCompanyId: 'A', at: at(12), status: 'held' },
        { hubspotCompanyId: 'A', at: at(13), status: 'error' },
      ],
      NOW,
    );
    assert.equal(streaks.get('A'), 1);
    assert.equal(llamatonShouldGiveUp(streaks.get('A')), false);
  });

  it('un día con un error y luego un intento bueno no cuenta como día con error', () => {
    const streaks = llamatonErrorStreaks(
      [
        { hubspotCompanyId: 'A', at: at(13, 13), status: 'error' },
        { hubspotCompanyId: 'A', at: at(13, 14), status: 'done' },
      ],
      NOW,
    );
    assert.equal(streaks.has('A'), false);
  });

  it('lo de hoy no cuenta (ya va en skipIds de la corrida)', () => {
    const streaks = llamatonErrorStreaks(
      [12, 13, 14].map((d) => ({ hubspotCompanyId: 'A', at: at(d), status: 'error' })),
      NOW,
    );
    assert.equal(streaks.get('A'), 2);
  });

  it('fechas rotas se ignoran', () => {
    assert.equal(llamatonErrorStreaks([{ hubspotCompanyId: 'A', at: 'x', status: 'error' }], NOW).size, 0);
  });
});

describe('llamatón · «Completa» exige un contacto', () => {
  it('7 datos + 1 contacto con correo o teléfono ⇒ completa', () => {
    assert.equal(llamatonCompleteness([], 1), 'complete');
  });
  it('7 datos sin contacto ⇒ parcial', () => {
    assert.equal(llamatonCompleteness([], 0), 'partial');
    assert.equal(describeMissing([], 0), 'contacto con correo o teléfono');
  });
  it('falta un dato ⇒ parcial aunque tenga contacto', () => {
    assert.equal(llamatonCompleteness(['linkedin_url'], 3), 'partial');
    assert.equal(describeMissing(['linkedin_url'], 3), 'LinkedIn');
  });
  it('todo ⇒ «Completa»', () => {
    assert.equal(describeMissing([], 2), 'Completa');
  });
});
