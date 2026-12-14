/**
 * Multi-level bill of materials explosion, make/buy split, and raw-stock
 * conversion. Pure functions, no platform imports.
 */
import { ValidationError } from '../errors';

export type ItemSourcing = 'make' | 'buy' | 'outsource';

/** One component line on a parent's BOM. */
export interface BomLine {
  itemId: string;
  quantityPer: number;
  /** Fractional scrap allowance, e.g. 0.05 = 5% extra. */
  scrapRate?: number;
}

export interface BomItem {
  itemId: string;
  sourcing: ItemSourcing;
  vendorId?: string;
  lines: BomLine[];
}

/** itemId -> definition. Items missing from the library are treated as 'buy' leaves. */
export type BomLibrary = Record<string, BomItem>;

export interface ExplodedLine {
  itemId: string;
  parentId: string | null;
  level: number;
  gross: number;
  allocated: number;
  net: number;
  sourcing: ItemSourcing;
  vendorId?: string;
}

export interface RolledUpTotal {
  itemId: string;
  gross: number;
  allocated: number;
  net: number;
  /** Deepest level the item appears at (low-level code). */
  lowLevel: number;
  sourcing: ItemSourcing;
  vendorId?: string;
}

export interface MultiLevelExplosion {
  lines: ExplodedLine[];
  totals: RolledUpTotal[];
}

const EPS = 1e-9;
const clean = (n: number): number => Math.round(n * 1e9) / 1e9;

/**
 * Recursively explode `requiredQty` of `rootItemId`. Availability is a shared
 * pool consumed in depth-first order; only the net shortfall of a make or
 * outsource item is exploded further. Throws ValidationError on cycles,
 * depth overflow, or invalid numbers.
 */
export function explodeMultiLevel(
  library: BomLibrary,
  rootItemId: string,
  requiredQty: number,
  availability: Record<string, number>,
  maxDepth: number,
): MultiLevelExplosion {
  if (!(requiredQty >= 0) || !isFinite(requiredQty)) {
    throw new ValidationError(`requiredQty must be a non-negative number, got ${requiredQty}`, 'requiredQty');
  }
  if (!(maxDepth >= 0)) throw new ValidationError('maxDepth must be >= 0', 'maxDepth');

  const pool: Record<string, number> = {};
  for (const k of Object.keys(availability)) pool[k] = Math.max(0, availability[k] || 0);
  const lines: ExplodedLine[] = [];
  const path: string[] = [];

  const visit = (itemId: string, parentId: string | null, gross: number, level: number): void => {
    if (path.indexOf(itemId) >= 0) {
      throw new ValidationError(`BOM cycle detected: ${path.concat(itemId).join(' -> ')}`, 'itemId');
    }
    if (level > maxDepth) {
      throw new ValidationError(`BOM depth exceeds maxDepth ${maxDepth} at ${itemId}`, 'maxDepth');
    }
    const def = library[itemId];
    const sourcing: ItemSourcing = def ? def.sourcing : 'buy';
    const have = pool[itemId] || 0;
    const allocated = Math.min(have, gross);
    pool[itemId] = clean(have - allocated);
    const net = clean(gross - allocated);
    lines.push({
      itemId, parentId, level, gross: clean(gross), allocated: clean(allocated), net, sourcing,
      vendorId: def ? def.vendorId : undefined,
    });
    if (!def || sourcing === 'buy' || net <= EPS) return;
    path.push(itemId);
    for (const line of def.lines) {
      if (!(line.quantityPer >= 0)) {
        throw new ValidationError(`quantityPer must be >= 0 for ${itemId}->${line.itemId}`, 'quantityPer');
      }
      const scrap = line.scrapRate || 0;
      if (scrap < 0 || scrap >= 1) {
        throw new ValidationError(`scrapRate must be in [0,1) for ${itemId}->${line.itemId}`, 'scrapRate');
      }
      visit(line.itemId, itemId, net * line.quantityPer * (1 + scrap), level + 1);
    }
    path.pop();
  };

  visit(rootItemId, null, requiredQty, 0);
  return { lines, totals: rollUp(lines) };
}

function rollUp(lines: ExplodedLine[]): RolledUpTotal[] {
  const map: Record<string, RolledUpTotal> = {};
  const order: string[] = [];
  for (const l of lines) {
    let t = map[l.itemId];
    if (!t) {
      t = map[l.itemId] = {
        itemId: l.itemId, gross: 0, allocated: 0, net: 0, lowLevel: l.level, sourcing: l.sourcing, vendorId: l.vendorId,
      };
      order.push(l.itemId);
    }
    t.gross = clean(t.gross + l.gross);
    t.allocated = clean(t.allocated + l.allocated);
    t.net = clean(t.net + l.net);
    t.lowLevel = Math.max(t.lowLevel, l.level);
  }
  return order.map((k) => map[k]);
}

export interface PlannedOrder {
  itemId: string;
  qty: number;
  level: number;
  vendorId?: string;
}

export interface MakeBuySplit {
  workOrders: PlannedOrder[];
  purchases: PlannedOrder[];
  outsource: PlannedOrder[];
}

/**
 * Split net requirements into work orders, purchases, and outsource orders.
 * Each list is ordered deepest level first (build components before parents).
 * `roundUp` optionally rounds each qty up to a whole unit.
 */
export function splitMakeBuy(explosion: MultiLevelExplosion, roundUp = false): MakeBuySplit {
  const out: MakeBuySplit = { workOrders: [], purchases: [], outsource: [] };
  for (const t of explosion.totals) {
    if (t.net <= EPS) continue;
    const order: PlannedOrder = { itemId: t.itemId, qty: roundUp ? Math.ceil(t.net - EPS) : t.net, level: t.lowLevel };
    if (t.vendorId !== undefined) order.vendorId = t.vendorId;
    if (t.sourcing === 'make') out.workOrders.push(order);
    else if (t.sourcing === 'outsource') out.outsource.push(order);
    else out.purchases.push(order);
  }
  const byLevel = (a: PlannedOrder, b: PlannedOrder): number => b.level - a.level;
  out.workOrders.sort(byLevel);
  out.purchases.sort(byLevel);
  out.outsource.sort(byLevel);
  return out;
}

/* ---------- raw stock conversion ---------- */

/**
 * Whole parts cut from one bar. Each cut consumes cutLength + kerf, except
 * the final cut may omit kerf if it ends exactly at the usable length.
 * `remnant` is unusable length reserved at the bar end (chuck/grip).
 */
export function partsPerBar(barLength: number, cutLength: number, kerf: number, remnant: number): number {
  if (!(cutLength > 0)) throw new ValidationError('cutLength must be > 0', 'cutLength');
  if (kerf < 0 || remnant < 0) throw new ValidationError('kerf and remnant must be >= 0', 'kerf');
  const usable = barLength - remnant;
  if (usable < cutLength - EPS) return 0;
  // n parts need n*cut + (n-1)*kerf <= usable
  return Math.floor((usable + kerf) / (cutLength + kerf) + EPS);
}

/** Bars required to produce `parts` pieces. */
export function barsRequired(parts: number, barLength: number, cutLength: number, kerf: number, remnant: number): number {
  if (parts <= 0) return 0;
  const per = partsPerBar(barLength, cutLength, kerf, remnant);
  if (per === 0) throw new ValidationError('cutLength does not fit in usable bar length', 'cutLength');
  return Math.ceil(parts / per - EPS);
}

/** Leftover length on a bar after cutting the max number of parts (includes reserved remnant). */
export function barDrop(barLength: number, cutLength: number, kerf: number, remnant: number): number {
  const n = partsPerBar(barLength, cutLength, kerf, remnant);
  if (n === 0) return barLength;
  return clean(barLength - n * cutLength - (n - 1) * kerf);
}
