import { JobPlanningService, JobRequest } from '../index';
import { MemoryBackend } from '../../adapters/memory/index';
import { getProfile } from '../../profiles/index';
import { ValidationError } from '../../errors';

function job(over: Partial<JobRequest> = {}): JobRequest {
  return {
    jobId: 'J100',
    itemId: 'PUMP',
    quantity: 3,
    date: '2026-12-01',
    library: {
      PUMP: { itemId: 'PUMP', sourcing: 'make', lines: [{ itemId: 'HOUSING', quantityPer: 1 }, { itemId: 'BEARING', quantityPer: 2 }, { itemId: 'COAT', quantityPer: 1 }] },
      HOUSING: { itemId: 'HOUSING', sourcing: 'make', lines: [{ itemId: 'BAR-6061', quantityPer: 0.5 }] },
      BEARING: { itemId: 'BEARING', sourcing: 'buy', vendorId: 'SKF', lines: [] },
      'BAR-6061': { itemId: 'BAR-6061', sourcing: 'buy', vendorId: 'METALS', lines: [] },
      COAT: { itemId: 'COAT', sourcing: 'outsource', vendorId: 'ANODIZE-CO', lines: [] },
    },
    itemClasses: { PUMP: 'engineered', HOUSING: 'machined', BEARING: 'purchased', 'BAR-6061': 'raw' },
    routings: {
      HOUSING: { itemId: 'HOUSING', steps: [
        { seq: 10, workCenterId: 'SAW', setupMinutes: 10, runMinutesPerUnit: 2 },
        { seq: 20, workCenterId: 'CNC', setupMinutes: 60, runMinutesPerUnit: 30, scrapRate: 0.1 },
      ] },
      PUMP: { itemId: 'PUMP', steps: [{ seq: 10, workCenterId: 'ASSY', setupMinutes: 15, runMinutesPerUnit: 45 }] },
    },
    workCenters: [
      { id: 'SAW', name: 'Saw', hoursPerDay: 8, efficiency: 1, costPerHour: 40 },
      { id: 'CNC', name: 'CNC mill', hoursPerDay: 8, efficiency: 0.8, costPerHour: 120 },
      { id: 'ASSY', name: 'Assembly bench', hoursPerDay: 8, efficiency: 1, costPerHour: 55 },
    ],
    revisions: [
      { itemId: 'PUMP', revision: 'A', status: 'obsolete' },
      { itemId: 'PUMP', revision: 'B', status: 'released', effectiveDate: '2026-06-01' },
      { itemId: 'PUMP', revision: 'C', status: 'draft' },
    ],
    ...over,
  };
}

function svc(profile = 'engineer-to-order'): { s: JobPlanningService; db: MemoryBackend } {
  const db = new MemoryBackend();
  return { db, s: new JobPlanningService({ workOrders: db, purchaseOrders: db }, getProfile(profile)) };
}

describe('JobPlanningService', () => {
  it('plans a design/machine/assemble job as a dry run', () => {
    const { s, db } = svc();
    const plan = s.planJob(job());
    expect(plan.dryRun).toBe(true);
    expect(plan.revision).toBe('B');
    expect(plan.workOrders.map((w) => w.itemId)).toEqual(['HOUSING', 'PUMP']);
    const housing = plan.workOrders[0];
    expect(housing.itemClass).toBe('machined');
    expect(housing.operations[0].inputQty).toBeGreaterThan(housing.operations[1].outputQty);
    expect(housing.trackingNumbers).toEqual(['J100-HOUSING-L1']);
    expect(plan.workOrders[1].trackingNumbers).toHaveLength(plan.workOrders[1].buildQty);
    expect(plan.purchases.map((p) => p.itemId).sort()).toEqual(['BAR-6061', 'BEARING']);
    expect(plan.outsource.map((p) => p.vendorId)).toEqual(['ANODIZE-CO']);
    expect(plan.laborCost).toBeGreaterThan(0);
    expect(plan.leadTimeDays).toBeGreaterThan(0);
    expect(db.workOrders).toHaveLength(0);
  });

  it('writes work orders and purchase orders when dryRun is false', () => {
    const { s, db } = svc();
    const plan = s.planJob(job(), { dryRun: false });
    expect(db.workOrders.map((w) => w.assemblyId)).toEqual(['HOUSING', 'PUMP']);
    expect(db.workOrders[1].revision).toBe('B');
    expect(db.purchaseOrders).toHaveLength(3);
    expect(plan.workOrders.every((w) => w.id)).toBe(true);
  });

  it('refuses draft revisions when the profile requires released ones', () => {
    const { s } = svc();
    expect(() => s.planJob(job({ revision: 'C' }))).toThrow(ValidationError);
    expect(() => s.planJob(job({ revisions: [] }))).toThrow(/no released revision/);
  });

  it('flags overloaded work centers', () => {
    const { s } = svc('machining');
    const plan = s.planJob(job({ quantity: 400 }));
    expect(plan.warnings.some((w) => w.includes('CNC'))).toBe(true);
  });

  it('is disabled for profiles without production', () => {
    expect(() => svc('retail').s.planJob(job())).toThrow(ValidationError);
  });
});
