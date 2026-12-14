import { ValidationError } from '../errors';

import type { TrackingMode } from '../profiles/index';

/** Whether an item with this tracking mode needs lot/serial capture. */
export function requiresTracking(mode: TrackingMode): boolean {
  return mode !== 'none';
}
export type LotPickStrategy = 'FIFO' | 'FEFO';

export interface LotBalance {
  lotId: string;
  itemId: string;
  quantity: number;
  /** ISO date received/manufactured. */
  receivedDate: string;
  /** ISO expiry date, if any. */
  expiryDate?: string;
}

export interface LotAllocation {
  lotId: string;
  quantity: number;
}

export interface LotAllocationResult {
  allocations: LotAllocation[];
  allocated: number;
  shortage: number;
}

/** Consumption record: a finished serial/lot consumed qty of a component lot. */
export interface ConsumptionRecord {
  parentId: string; // finished serial or lot id
  componentItemId: string;
  componentLotId: string;
  quantity: number;
}

export interface GenealogyNode {
  id: string;
  components: { itemId: string; lotId: string; quantity: number; node: GenealogyNode | null }[];
}

/** Generate `qty` serials: prefix + zero-padded number (pad width = digits of start, min 1). */
export function assignSerials(prefix: string, start: number, qty: number, width?: number): string[] {
  if (!Number.isInteger(start) || start < 0) throw new ValidationError('start must be a non-negative integer', 'start');
  if (!Number.isInteger(qty) || qty < 0) throw new ValidationError('qty must be a non-negative integer', 'qty');
  const w = width ?? 0;
  const out: string[] = [];
  for (let i = 0; i < qty; i++) out.push(prefix + String(start + i).padStart(w, '0'));
  return out;
}

/**
 * Allocate `qty` from lots. FIFO orders by receivedDate, FEFO by expiryDate
 * (no expiry last, then receivedDate). Lots expired before `asOf` are skipped.
 */
export function allocateLots(
  lots: LotBalance[],
  qty: number,
  strategy: LotPickStrategy = 'FIFO',
  asOf?: string,
): LotAllocationResult {
  if (qty < 0) throw new ValidationError('qty must be non-negative', 'qty');
  const usable = lots.filter((l) => l.quantity > 0 && !(asOf && l.expiryDate && l.expiryDate < asOf));
  const sorted = [...usable].sort((a, b) => {
    if (strategy === 'FEFO') {
      const ea = a.expiryDate ?? '\uffff';
      const eb = b.expiryDate ?? '\uffff';
      if (ea !== eb) return ea < eb ? -1 : 1;
    }
    if (a.receivedDate !== b.receivedDate) return a.receivedDate < b.receivedDate ? -1 : 1;
    return a.lotId < b.lotId ? -1 : a.lotId > b.lotId ? 1 : 0;
  });
  const allocations: LotAllocation[] = [];
  let remaining = qty;
  for (const lot of sorted) {
    if (remaining <= 0) break;
    const take = Math.min(lot.quantity, remaining);
    allocations.push({ lotId: lot.lotId, quantity: take });
    remaining -= take;
  }
  return { allocations, allocated: qty - remaining, shortage: remaining };
}

/** Build a recursive genealogy tree for a finished serial/lot. Cycles are cut. */
export function buildGenealogy(rootId: string, records: ConsumptionRecord[]): GenealogyNode {
  const byParent = new Map<string, ConsumptionRecord[]>();
  for (const r of records) {
    const list = byParent.get(r.parentId) ?? [];
    list.push(r);
    byParent.set(r.parentId, list);
  }
  const build = (id: string, seen: Set<string>): GenealogyNode => {
    const next = new Set(seen).add(id);
    return {
      id,
      components: (byParent.get(id) ?? []).map((r) => ({
        itemId: r.componentItemId,
        lotId: r.componentLotId,
        quantity: r.quantity,
        node: byParent.has(r.componentLotId) && !next.has(r.componentLotId) ? build(r.componentLotId, next) : null,
      })),
    };
  };
  return build(rootId, new Set());
}

/** All finished serials/lots that directly or indirectly consumed `lotId` (for recalls). */
export function whereUsed(lotId: string, records: ConsumptionRecord[]): string[] {
  const result: string[] = [];
  const seen = new Set<string>([lotId]);
  const queue = [lotId];
  while (queue.length) {
    const cur = queue.shift() as string;
    for (const r of records) {
      if (r.componentLotId === cur && !seen.has(r.parentId)) {
        seen.add(r.parentId);
        result.push(r.parentId);
        queue.push(r.parentId);
      }
    }
  }
  return result;
}
