/**
 * Routing (operation sequence) planning: scrap cascade, hours, cost,
 * lead time, and work center load. Pure functions.
 */

export interface WorkCenter {
  id: string;
  name: string;
  /** Available hours per working day. */
  hoursPerDay: number;
  /** 1 = 100%. Actual hours = standard hours / efficiency. */
  efficiency: number;
  costPerHour: number;
}

export interface RoutingStep {
  seq: number;
  workCenterId: string;
  setupMinutes: number;
  runMinutesPerUnit: number;
  /** Fraction (0..1) of input lost at this step. */
  scrapRate?: number;
  /** Step performed by a vendor. It consumes lead time, not center capacity. */
  outsideProcess?: { vendorId: string; leadTimeDays: number };
}

export interface Routing {
  itemId: string;
  revision?: string;
  steps: RoutingStep[];
}

export interface OperationPlan {
  seq: number;
  workCenterId: string;
  /** Whole units that must enter this step. */
  inputQty: number;
  /** Good units leaving this step. */
  outputQty: number;
  setupHours: number;
  runHours: number;
  totalHours: number;
  cost: number;
  outside: boolean;
  leadTimeDays: number;
}

export interface WorkCenterLoad {
  workCenterId: string;
  loadHours: number;
  capacityHours: number;
  utilization: number;
  overloaded: boolean;
}

function sortedSteps(routing: Routing): RoutingStep[] {
  return [...routing.steps].sort((a, b) => a.seq - b.seq);
}

function centerMap(workCenters: WorkCenter[]): Map<string, WorkCenter> {
  return new Map(workCenters.map((wc) => [wc.id, wc]));
}

const round4 = (n: number): number => Math.round(n * 10000) / 10000;

/**
 * Plan each operation to deliver `qty` good units. Scrap cascades backwards:
 * each step's input is ceil(output / (1 - scrap)), and that input is the prior
 * step's required output, so the first op starts the most units.
 * Hours are divided by center efficiency. Cost uses center costPerHour
 * (0 when the center is unknown or the step is outside processing).
 */
export function planOperations(
  routing: Routing,
  qty: number,
  workCenters: WorkCenter[] = []
): OperationPlan[] {
  const centers = centerMap(workCenters);
  const steps = sortedSteps(routing);
  const plans: OperationPlan[] = new Array(steps.length);
  let output = Math.max(0, Math.ceil(qty));
  for (let i = steps.length - 1; i >= 0; i--) {
    const step = steps[i];
    const scrap = Math.min(Math.max(step.scrapRate ?? 0, 0), 0.99);
    const input = output > 0 ? Math.ceil(round4(output / (1 - scrap))) : 0;
    const wc = centers.get(step.workCenterId);
    const eff = wc && wc.efficiency > 0 ? wc.efficiency : 1;
    const outside = !!step.outsideProcess;
    const setupHours = input > 0 ? round4(step.setupMinutes / 60 / eff) : 0;
    const runHours = round4((step.runMinutesPerUnit * input) / 60 / eff);
    const totalHours = round4(setupHours + runHours);
    let leadTimeDays: number;
    if (outside) leadTimeDays = step.outsideProcess!.leadTimeDays;
    else leadTimeDays = wc && wc.hoursPerDay > 0 ? round4(totalHours / wc.hoursPerDay) : 0;
    plans[i] = {
      seq: step.seq,
      workCenterId: step.workCenterId,
      inputQty: input,
      outputQty: output,
      setupHours,
      runHours,
      totalHours,
      cost: outside || !wc ? 0 : Math.round(totalHours * wc.costPerHour * 100) / 100,
      outside,
      leadTimeDays,
    };
    output = input;
  }
  return plans;
}

/**
 * Whole working days to complete the routing for `qty`: internal step days
 * (hours / hoursPerDay) summed and rounded up, plus outside processing days.
 */
export function routingLeadTimeDays(
  routing: Routing,
  qty: number,
  workCenters: WorkCenter[]
): number {
  const plans = planOperations(routing, qty, workCenters);
  let internal = 0;
  let outside = 0;
  for (const p of plans) {
    if (p.outside) outside += p.leadTimeDays;
    else internal += p.leadTimeDays;
  }
  return Math.ceil(round4(internal)) + outside;
}

/**
 * Sum planned hours per work center against capacity
 * (hoursPerDay * horizonDays). Outside steps add no load.
 * Unknown centers get capacity 0 and are overloaded if loaded.
 */
export function loadByWorkCenter(
  plans: OperationPlan[] | OperationPlan[][],
  workCenters: WorkCenter[],
  horizonDays: number
): WorkCenterLoad[] {
  const flat = (plans as Array<OperationPlan | OperationPlan[]>).flat() as OperationPlan[];
  const load = new Map<string, number>();
  for (const wc of workCenters) load.set(wc.id, 0);
  for (const p of flat) {
    if (p.outside) continue;
    load.set(p.workCenterId, (load.get(p.workCenterId) ?? 0) + p.totalHours);
  }
  const centers = centerMap(workCenters);
  return [...load.entries()].map(([id, hours]) => {
    const wc = centers.get(id);
    const capacityHours = wc ? wc.hoursPerDay * Math.max(0, horizonDays) : 0;
    const loadHours = round4(hours);
    return {
      workCenterId: id,
      loadHours,
      capacityHours,
      utilization: capacityHours > 0 ? round4(loadHours / capacityHours) : loadHours > 0 ? Infinity : 0,
      overloaded: loadHours > capacityHours,
    };
  });
}
