import { explodeMultiLevel, splitMakeBuy, partsPerBar, barsRequired, barDrop, BomLibrary } from '../bom';
import { ValidationError } from '../../errors';

const lib: BomLibrary = {
  BIKE: { itemId: 'BIKE', sourcing: 'make', lines: [{ itemId: 'FRAME', quantityPer: 1 }, { itemId: 'WHEEL', quantityPer: 2 }] },
  FRAME: { itemId: 'FRAME', sourcing: 'make', lines: [{ itemId: 'TUBE', quantityPer: 3, scrapRate: 0.1 }, { itemId: 'PAINT', quantityPer: 1 }] },
  WHEEL: { itemId: 'WHEEL', sourcing: 'outsource', vendorId: 'V2', lines: [{ itemId: 'SPOKE', quantityPer: 32 }] },
  TUBE: { itemId: 'TUBE', sourcing: 'buy', vendorId: 'V1', lines: [] },
};

describe('explodeMultiLevel', () => {
  it('explodes multiple levels with scrap and rolls up totals', () => {
    const r = explodeMultiLevel(lib, 'BIKE', 10, {}, 5);
    const t = Object.fromEntries(r.totals.map((x) => [x.itemId, x]));
    expect(t.BIKE.net).toBe(10);
    expect(t.FRAME.net).toBe(10);
    expect(t.TUBE.gross).toBe(33);
    expect(t.TUBE.lowLevel).toBe(2);
    expect(t.WHEEL.net).toBe(20);
    expect(t.SPOKE.net).toBe(640);
    expect(t.PAINT.sourcing).toBe('buy');
  });

  it('nets availability per level and stops exploding covered items', () => {
    const r = explodeMultiLevel(lib, 'BIKE', 10, { FRAME: 4, WHEEL: 20, TUBE: 5 }, 5);
    const t = Object.fromEntries(r.totals.map((x) => [x.itemId, x]));
    expect(t.FRAME.allocated).toBe(4);
    expect(t.FRAME.net).toBe(6);
    expect(t.TUBE.gross).toBeCloseTo(19.8);
    expect(t.TUBE.net).toBeCloseTo(14.8);
    expect(t.WHEEL.net).toBe(0);
    expect(t.SPOKE).toBeUndefined();
  });

  it('shares availability across repeated components', () => {
    const l: BomLibrary = {
      A: { itemId: 'A', sourcing: 'make', lines: [{ itemId: 'B', quantityPer: 1 }, { itemId: 'C', quantityPer: 1 }] },
      B: { itemId: 'B', sourcing: 'make', lines: [{ itemId: 'X', quantityPer: 2 }] },
      C: { itemId: 'C', sourcing: 'make', lines: [{ itemId: 'X', quantityPer: 3 }] },
    };
    const r = explodeMultiLevel(l, 'A', 1, { X: 4 }, 3);
    const x = r.totals.find((v) => v.itemId === 'X')!;
    expect(x).toMatchObject({ gross: 5, allocated: 4, net: 1 });
  });

  it('detects cycles and depth overflow', () => {
    const cyc: BomLibrary = {
      A: { itemId: 'A', sourcing: 'make', lines: [{ itemId: 'B', quantityPer: 1 }] },
      B: { itemId: 'B', sourcing: 'make', lines: [{ itemId: 'A', quantityPer: 1 }] },
    };
    expect(() => explodeMultiLevel(cyc, 'A', 1, {}, 10)).toThrow(ValidationError);
    expect(() => explodeMultiLevel(cyc, 'A', 1, {}, 10)).toThrow(/A -> B -> A/);
    expect(() => explodeMultiLevel(lib, 'BIKE', 1, {}, 1)).toThrow(/maxDepth/);
    expect(() => explodeMultiLevel(lib, 'BIKE', -1, {}, 5)).toThrow(ValidationError);
  });
});

describe('splitMakeBuy', () => {
  it('splits and orders deepest level first', () => {
    const s = splitMakeBuy(explodeMultiLevel(lib, 'BIKE', 10, {}, 5));
    expect(s.workOrders.map((w) => w.itemId)).toEqual(['FRAME', 'BIKE']);
    expect(s.outsource).toEqual([{ itemId: 'WHEEL', qty: 20, level: 1, vendorId: 'V2' }]);
    expect(s.purchases[0].level).toBe(2);
    expect(s.purchases.find((p) => p.itemId === 'TUBE')).toEqual({ itemId: 'TUBE', qty: 33, level: 2, vendorId: 'V1' });
  });
  it('rounds up when asked', () => {
    const s = splitMakeBuy(explodeMultiLevel(lib, 'FRAME', 1, {}, 5), true);
    expect(s.purchases.find((p) => p.itemId === 'TUBE')!.qty).toBe(4);
  });
});

describe('bar stock', () => {
  it('computes parts per bar with kerf and remnant', () => {
    expect(partsPerBar(144, 10, 0.125, 2)).toBe(14);
    expect(partsPerBar(100, 10, 0, 0)).toBe(10);
    expect(partsPerBar(5, 10, 0, 0)).toBe(0);
    expect(barsRequired(30, 144, 10, 0.125, 2)).toBe(3);
    expect(barsRequired(0, 144, 10, 0.125, 2)).toBe(0);
    expect(barDrop(144, 10, 0.125, 2)).toBeCloseTo(144 - 140 - 13 * 0.125);
    expect(() => partsPerBar(10, 0, 0, 0)).toThrow(ValidationError);
    expect(() => barsRequired(1, 5, 10, 0, 0)).toThrow(ValidationError);
  });
});
