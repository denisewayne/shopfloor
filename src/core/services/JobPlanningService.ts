/**
 * Job planning for shops that design, machine and assemble. One call takes a
 * customer job (top item + quantity) through the whole chain:
 *
 *   revision gate -> multi-level BOM -> make/buy/outsource split
 *   -> routings per made item -> work center load and lead time
 *   -> lot/serial numbers -> work orders + purchase orders (dry run default)
 *
 * Rules come from the profile, resolved per item class, so machined parts,
 * assemblies and purchased parts each follow their own batch, scrap and
 * tracking rules inside one job.
 */
import { BusinessProfile, ItemClass, getProfile, resolveItemProfile } from '../profiles/index';
import { BomLibrary, MakeBuySplit, PlannedOrder, explodeMultiLevel, splitMakeBuy } from '../domain/bom';
import { roundUpTo } from '../domain/inventory';
import {
  OperationPlan,
  Routing,
  WorkCenter,
  WorkCenterLoad,
  loadByWorkCenter,
  planOperations,
  routingLeadTimeDays,
} from '../domain/routing';
import { ItemRevision, assertBuildable, currentReleasedRevision } from '../domain/engineering';
import { assignSerials } from '../domain/traceability';
import { Id, Logger, PurchaseOrderWriter, WorkOrderWriter, silentLogger } from '../ports/index';
import { ValidationError } from '../errors';

export interface JobRequest {
  jobId: string;
  itemId: Id;
  quantity: number;
  library: BomLibrary;
  availability?: Record<string, number>;
  itemClasses?: Record<string, ItemClass>;
  routings?: Record<string, Routing>;
  workCenters?: WorkCenter[];
  revisions?: ItemRevision[];
  /** Revision to build; defaults to the current released one. */
  revision?: string;
  /** ISO date used for revision effectivity. Defaults to today. */
  date?: string;
  maxDepth?: number;
  locationId?: Id;
  sourceId?: Id;
}

export interface PlannedWorkOrder extends PlannedOrder {
  buildQty: number;
  itemClass?: ItemClass;
  revision?: string;
  operations: OperationPlan[];
  leadTimeDays: number;
  laborCost: number;
  trackingNumbers: string[];
  id: Id | null;
}

export interface JobPlan {
  jobId: string;
  dryRun: boolean;
  revision?: string;
  workOrders: PlannedWorkOrder[];
  purchases: Array<PlannedOrder & { id: Id | null }>;
  outsource: Array<PlannedOrder & { id: Id | null }>;
  load: WorkCenterLoad[];
  /** Longest make path: sum of lead times along the deepest chain is approximated by levels. */
  leadTimeDays: number;
  laborCost: number;
  warnings: string[];
}

export interface JobPlanningDeps {
  workOrders: WorkOrderWriter;
  purchaseOrders: PurchaseOrderWriter;
  logger?: Logger;
}

export class JobPlanningService {
  private readonly log: Logger;

  constructor(
    private readonly deps: JobPlanningDeps,
    private readonly profile: BusinessProfile = getProfile('engineer-to-order')
  ) {
    this.log = deps.logger ?? silentLogger;
  }

  planJob(req: JobRequest, opts: { dryRun?: boolean } = {}): JobPlan {
    const dryRun = opts.dryRun !== false;
    if (!this.profile.modules.production) {
      throw new ValidationError(`Production module is disabled for the ${this.profile.id} profile`);
    }
    if (!req.itemId) throw new ValidationError('itemId is required', 'itemId');
    if (!(req.quantity > 0)) throw new ValidationError('quantity must be positive', 'quantity');
    const warnings: string[] = [];

    const revision = this.gateRevision(req, warnings);

    const explosion = explodeMultiLevel(req.library, req.itemId, req.quantity, req.availability ?? {}, req.maxDepth ?? 20);
    const split: MakeBuySplit = splitMakeBuy(explosion, true);

    const workCenters = req.workCenters ?? [];
    let serialSeq = 1;
    const workOrders: PlannedWorkOrder[] = split.workOrders.map((wo) => {
      const itemClass = req.itemClasses?.[wo.itemId];
      const rules = resolveItemProfile(this.profile, itemClass);
      const p = rules.production;
      const padded = wo.qty / (1 - p.scrapRate);
      const buildQty = Math.max(roundUpTo(padded, p.batchMultiple), p.minBatchSize);
      const routing = req.routings?.[wo.itemId];
      if (!routing) warnings.push(`No routing for ${wo.itemId}: labor and lead time unknown`);
      const operations = routing ? planOperations(routing, buildQty, workCenters) : [];
      const tracking = p.tracking;
      const trackingNumbers =
        tracking === 'serial'
          ? assignSerials(`${req.jobId}-${wo.itemId}-`, serialSeq, buildQty)
          : tracking === 'lot'
            ? [`${req.jobId}-${wo.itemId}-L1`]
            : [];
      if (tracking === 'serial') serialSeq += buildQty;
      return {
        ...wo,
        buildQty,
        itemClass,
        revision: wo.itemId === req.itemId ? revision : routing?.revision,
        operations,
        leadTimeDays: routing ? routingLeadTimeDays(routing, buildQty, workCenters) : 0,
        laborCost: round2(operations.reduce((a, o) => a + o.cost, 0)),
        trackingNumbers,
        id: null,
      };
    });

    const load = loadByWorkCenter(
      workOrders.map((w) => w.operations),
      workCenters,
      Math.max(1, this.profile.production.capacityHorizonDays)
    );
    for (const l of load) if (l.overloaded) warnings.push(`Work center ${l.workCenterId} overloaded (${Math.round(l.utilization * 100)}%)`);

    // Critical path by level: deepest level must finish before its parents.
    const byLevel = new Map<number, number>();
    for (const w of workOrders) byLevel.set(w.level, Math.max(byLevel.get(w.level) ?? 0, w.leadTimeDays));
    const leadTimeDays = [...byLevel.values()].reduce((a, b) => a + b, 0);

    const purchases = split.purchases.map((p) => ({ ...p, id: null as Id | null }));
    const outsource = split.outsource.map((p) => ({ ...p, id: null as Id | null }));

    // Batch rounding and routing scrap mean a work order starts more units than
    // the BOM net. Top up the bought/outsourced material its first op consumes.
    const bought = new Map([...purchases, ...outsource].map((p) => [p.itemId, p]));
    for (const w of workOrders) {
      const starts = w.operations[0]?.inputQty ?? w.buildQty;
      const extra = starts - w.qty;
      if (extra <= 0) continue;
      for (const line of req.library[w.itemId]?.lines ?? []) {
        const target = bought.get(line.itemId);
        if (target) target.qty = Math.ceil(target.qty + extra * line.quantityPer * (1 + (line.scrapRate ?? 0)) - 1e-9);
      }
    }

    if (!dryRun) {
      for (const w of workOrders) {
        w.id = this.deps.workOrders.createWorkOrder({
          assemblyId: w.itemId,
          quantity: w.buildQty,
          locationId: req.locationId,
          sourceId: req.sourceId,
          revision: w.revision,
          trackingNumbers: w.trackingNumbers.length ? w.trackingNumbers : undefined,
          memo: `Job ${req.jobId} L${w.level}`,
        });
      }
      for (const list of [purchases, outsource]) {
        for (const p of list) {
          if (!p.vendorId) {
            warnings.push(`No vendor for ${p.itemId}: purchase not created`);
            continue;
          }
          p.id = this.deps.purchaseOrders.createPurchaseOrder({
            vendorId: p.vendorId,
            lines: [{ itemId: p.itemId, quantity: p.qty }],
            locationId: req.locationId,
            memo: `Job ${req.jobId}${list === outsource ? ' (outside processing)' : ''}`,
          });
        }
      }
    }

    const plan: JobPlan = {
      jobId: req.jobId,
      dryRun,
      revision,
      workOrders,
      purchases,
      outsource,
      load,
      leadTimeDays,
      laborCost: round2(workOrders.reduce((a, w) => a + w.laborCost, 0)),
      warnings,
    };
    this.log.info('Job planned', { jobId: req.jobId, workOrders: workOrders.length, purchases: purchases.length, leadTimeDays, dryRun });
    return plan;
  }

  private gateRevision(req: JobRequest, warnings: string[]): string | undefined {
    const revs = (req.revisions ?? []).filter((r) => r.itemId === req.itemId);
    const required = this.profile.production.requireReleasedRevision;
    if (req.revision) {
      if (required) assertBuildable(req.itemId, req.revision, revs);
      return req.revision;
    }
    const current = currentReleasedRevision(revs, req.date ?? new Date().toISOString().slice(0, 10));
    if (current) return current.revision;
    if (required) throw new ValidationError(`Item ${req.itemId} has no released revision`, 'revision');
    warnings.push(`Item ${req.itemId} has no released revision`);
    return undefined;
  }
}

const round2 = (n: number): number => Math.round(n * 100) / 100;
