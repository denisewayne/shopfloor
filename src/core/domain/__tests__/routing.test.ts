import { planOperations, routingLeadTimeDays, loadByWorkCenter, Routing, WorkCenter } from '../routing';

const centers: WorkCenter[] = [
  { id: 'CUT', name: 'Cutting', hoursPerDay: 8, efficiency: 1, costPerHour: 60 },
  { id: 'WELD', name: 'Welding', hoursPerDay: 8, efficiency: 0.8, costPerHour: 80 },
];

const routing: Routing = {
  itemId: 'FRAME',
  steps: [
    { seq: 20, workCenterId: 'WELD', setupMinutes: 30, runMinutesPerUnit: 12, scrapRate: 0.05 },
    { seq: 10, workCenterId: 'CUT', setupMinutes: 60, runMinutesPerUnit: 6, scrapRate: 0.1 },
    { seq: 30, workCenterId: 'PAINT', setupMinutes: 0, runMinutesPerUnit: 0, outsideProcess: { vendorId: 'V1', leadTimeDays: 3 } },
  ],
};

describe('planOperations', () => {
  const plans = planOperations(routing, 100, centers);
  it('orders by seq and cascades scrap backwards', () => {
    expect(plans.map((p) => p.seq)).toEqual([10, 20, 30]);
    expect(plans[2].inputQty).toBe(100);
    expect(plans[1]).toMatchObject({ outputQty: 100, inputQty: 106 });
    expect(plans[0]).toMatchObject({ outputQty: 106, inputQty: 118 });
  });
  it('computes hours with efficiency and cost', () => {
    expect(plans[0]).toMatchObject({ setupHours: 1, runHours: 11.8, totalHours: 12.8, cost: 768 });
    expect(plans[1].setupHours).toBeCloseTo(0.625);
    expect(plans[1].runHours).toBeCloseTo(26.5);
    expect(plans[1].cost).toBeCloseTo(2170);
  });
  it('outside step has no cost and vendor lead time', () => {
    expect(plans[2]).toMatchObject({ outside: true, cost: 0, leadTimeDays: 3 });
  });
  it('zero qty yields zero work', () => {
    expect(planOperations(routing, 0, centers).every((p) => p.totalHours === 0)).toBe(true);
  });
});

describe('routingLeadTimeDays', () => {
  it('rounds internal days up and adds outside days', () => {
    // 12.8/8 + 27.125/8 = 4.99 -> 5, plus 3
    expect(routingLeadTimeDays(routing, 100, centers)).toBe(8);
  });
});

describe('loadByWorkCenter', () => {
  it('flags overloaded centers and ignores outside steps', () => {
    const p = planOperations(routing, 100, centers);
    const load = loadByWorkCenter([p, p], centers, 2);
    const cut = load.find((l) => l.workCenterId === 'CUT')!;
    const weld = load.find((l) => l.workCenterId === 'WELD')!;
    expect(cut).toMatchObject({ loadHours: 25.6, capacityHours: 16, overloaded: true });
    expect(weld.overloaded).toBe(true);
    expect(load.find((l) => l.workCenterId === 'PAINT')).toBeUndefined();
    expect(loadByWorkCenter(p, centers, 5).find((l) => l.workCenterId === 'CUT')!.overloaded).toBe(false);
  });
});
