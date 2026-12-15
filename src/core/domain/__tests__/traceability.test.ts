import { assignSerials, allocateLots, buildGenealogy, whereUsed, LotBalance, ConsumptionRecord } from '../traceability';
import { ValidationError } from '../../errors';

const lots: LotBalance[] = [
  { lotId: 'L1', itemId: 'C', quantity: 5, receivedDate: '2026-01-01', expiryDate: '2026-12-31' },
  { lotId: 'L2', itemId: 'C', quantity: 5, receivedDate: '2026-02-01', expiryDate: '2026-06-30' },
  { lotId: 'L3', itemId: 'C', quantity: 5, receivedDate: '2026-03-01' },
];

const recs: ConsumptionRecord[] = [
  { parentId: 'SN1', componentItemId: 'SUB', componentLotId: 'SUBLOT1', quantity: 1 },
  { parentId: 'SN1', componentItemId: 'C', componentLotId: 'L1', quantity: 2 },
  { parentId: 'SUBLOT1', componentItemId: 'RAW', componentLotId: 'R9', quantity: 3 },
  { parentId: 'SN2', componentItemId: 'SUB', componentLotId: 'SUBLOT1', quantity: 1 },
];

describe('traceability', () => {
  it('assignSerials', () => {
    expect(assignSerials('SN', 9, 3, 4)).toEqual(['SN0009', 'SN0010', 'SN0011']);
    expect(assignSerials('X', 1, 0)).toEqual([]);
    expect(() => assignSerials('X', 1, -1)).toThrow(ValidationError);
  });
  it('allocateLots FIFO, FEFO, shortage, expired skip', () => {
    expect(allocateLots(lots, 7, 'FIFO').allocations).toEqual([{ lotId: 'L1', quantity: 5 }, { lotId: 'L2', quantity: 2 }]);
    expect(allocateLots(lots, 7, 'FEFO').allocations).toEqual([{ lotId: 'L2', quantity: 5 }, { lotId: 'L1', quantity: 2 }]);
    expect(allocateLots(lots, 20)).toMatchObject({ allocated: 15, shortage: 5 });
    expect(allocateLots(lots, 6, 'FEFO', '2026-07-01').allocations).toEqual([{ lotId: 'L1', quantity: 5 }, { lotId: 'L3', quantity: 1 }]);
  });
  it('buildGenealogy recurses', () => {
    const g = buildGenealogy('SN1', recs);
    expect(g.components).toHaveLength(2);
    expect(g.components[0].node?.components[0].lotId).toBe('R9');
    expect(g.components[1].node).toBeNull();
  });
  it('whereUsed finds indirect parents', () => {
    expect(whereUsed('R9', recs).sort()).toEqual(['SN1', 'SN2', 'SUBLOT1']);
    expect(whereUsed('L1', recs)).toEqual(['SN1']);
    expect(whereUsed('none', recs)).toEqual([]);
  });
});
