import { currentReleasedRevision, assertBuildable, nextRevision, applyEco, ItemRevision } from '../engineering';
import { ValidationError } from '../../errors';

const revs: ItemRevision[] = [
  { itemId: 'X', revision: 'A', status: 'obsolete', effectiveDate: '2026-01-01' },
  { itemId: 'X', revision: 'B', status: 'released', effectiveDate: '2026-03-01' },
  { itemId: 'X', revision: 'C', status: 'released', effectiveDate: '2026-06-01' },
  { itemId: 'X', revision: 'D', status: 'draft' },
];

describe('engineering', () => {
  it('currentReleasedRevision honours effective dates', () => {
    expect(currentReleasedRevision(revs, '2026-04-01')?.revision).toBe('B');
    expect(currentReleasedRevision(revs, '2026-07-01')?.revision).toBe('C');
    expect(currentReleasedRevision(revs, '2025-01-01')).toBeNull();
  });
  it('assertBuildable rejects draft/obsolete/missing', () => {
    expect(assertBuildable('X', 'B', revs).revision).toBe('B');
    expect(() => assertBuildable('X', 'A', revs)).toThrow(ValidationError);
    expect(() => assertBuildable('X', 'D', revs)).toThrow(ValidationError);
    expect(() => assertBuildable('X', 'Q', revs)).toThrow(ValidationError);
  });
  it('nextRevision', () => {
    expect(nextRevision('A')).toBe('B');
    expect(nextRevision('Z')).toBe('AA');
    expect(nextRevision('AZ')).toBe('BA');
    expect(nextRevision('ZZ')).toBe('AAA');
    expect(() => nextRevision('a1')).toThrow(ValidationError);
  });
  it('applyEco dispositions matching holdings', () => {
    const holdings = [
      { id: 'w1', kind: 'wip' as const, itemId: 'X', revision: 'B', quantity: 5 },
      { id: 's1', kind: 'stock' as const, itemId: 'X', revision: 'B', quantity: 10 },
      { id: 's2', kind: 'stock' as const, itemId: 'X', revision: 'C', quantity: 3 },
      { id: 's3', kind: 'stock' as const, itemId: 'Y', revision: 'B', quantity: 3 },
    ];
    const r = applyEco({ id: 'E1', itemId: 'X', fromRevision: 'B', toRevision: 'C', disposition: 'scrap' }, holdings);
    expect(r.impacts.map((i) => i.holdingId)).toEqual(['w1', 's1']);
    expect(r.totals).toEqual({ 'use-as-is': 0, rework: 0, scrap: 15 });
    expect(r.impacts[0].resultingRevision).toBeNull();
    const rw = applyEco({ id: 'E2', itemId: 'X', fromRevision: 'B', toRevision: 'C', disposition: 'rework' }, holdings);
    expect(rw.impacts[0].resultingRevision).toBe('C');
    expect(() => applyEco({ id: 'E3', itemId: 'X', fromRevision: 'B', toRevision: 'B', disposition: 'rework' }, holdings)).toThrow(ValidationError);
  });
});
