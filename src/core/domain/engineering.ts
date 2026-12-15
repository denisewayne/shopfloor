import { ValidationError } from '../errors';

export type RevisionStatus = 'draft' | 'released' | 'obsolete';
export type EcoDisposition = 'use-as-is' | 'rework' | 'scrap';

export interface ItemRevision {
  itemId: string;
  revision: string;
  status: RevisionStatus;
  /** ISO date (YYYY-MM-DD). Missing means effective immediately. */
  effectiveDate?: string;
}

export interface ECO {
  id: string;
  itemId: string;
  fromRevision: string;
  toRevision: string;
  disposition: EcoDisposition;
}

/** Open WIP or on-hand stock tagged with an item revision. */
export interface RevisionHolding {
  id: string;
  kind: 'wip' | 'stock';
  itemId: string;
  revision: string;
  quantity: number;
}

export interface EcoImpact {
  ecoId: string;
  holdingId: string;
  kind: 'wip' | 'stock';
  quantity: number;
  disposition: EcoDisposition;
  /** Revision the holding carries after the ECO (toRevision for use-as-is/rework). */
  resultingRevision: string | null;
}

export interface EcoResult {
  impacts: EcoImpact[];
  totals: Record<EcoDisposition, number>;
}

/** Compare revision codes: shorter first, then alphabetical (A < Z < AA). */
export function compareRevisions(a: string, b: string): number {
  if (a.length !== b.length) return a.length - b.length;
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Latest released revision effective on or before `date` (ISO), or null. */
export function currentReleasedRevision(revs: ItemRevision[], date: string): ItemRevision | null {
  let best: ItemRevision | null = null;
  for (const r of revs) {
    if (r.status !== 'released') continue;
    if (r.effectiveDate && r.effectiveDate > date) continue;
    if (
      !best ||
      (r.effectiveDate ?? '') > (best.effectiveDate ?? '') ||
      ((r.effectiveDate ?? '') === (best.effectiveDate ?? '') && compareRevisions(r.revision, best.revision) > 0)
    ) {
      best = r;
    }
  }
  return best;
}

/** Throws ValidationError unless the revision exists and is released. */
export function assertBuildable(itemId: string, revision: string, revs: ItemRevision[]): ItemRevision {
  const rev = revs.find((r) => r.itemId === itemId && r.revision === revision);
  if (!rev) throw new ValidationError(`Item ${itemId} revision ${revision} not found`, 'revision');
  if (rev.status !== 'released') {
    throw new ValidationError(`Item ${itemId} revision ${revision} is ${rev.status} and cannot be built`, 'revision');
  }
  return rev;
}

/** Next alphabetic revision: A->B, Z->AA, AZ->BA, ZZ->AAA. */
export function nextRevision(rev: string): string {
  if (!/^[A-Z]+$/.test(rev)) throw new ValidationError(`Invalid revision code: ${rev}`, 'revision');
  const chars = rev.split('');
  let i = chars.length - 1;
  while (i >= 0) {
    if (chars[i] !== 'Z') {
      chars[i] = String.fromCharCode(chars[i].charCodeAt(0) + 1);
      return chars.join('');
    }
    chars[i] = 'A';
    i--;
  }
  return 'A' + chars.join('');
}

/** Determine the disposition of open WIP/stock affected by an ECO. */
export function applyEco(eco: ECO, holdings: RevisionHolding[]): EcoResult {
  if (eco.fromRevision === eco.toRevision) {
    throw new ValidationError(`ECO ${eco.id} from and to revision are identical`, 'toRevision');
  }
  const totals: Record<EcoDisposition, number> = { 'use-as-is': 0, rework: 0, scrap: 0 };
  const impacts: EcoImpact[] = [];
  for (const h of holdings) {
    if (h.itemId !== eco.itemId || h.revision !== eco.fromRevision || h.quantity <= 0) continue;
    impacts.push({
      ecoId: eco.id,
      holdingId: h.id,
      kind: h.kind,
      quantity: h.quantity,
      disposition: eco.disposition,
      resultingRevision: eco.disposition === 'scrap' ? null : eco.toRevision,
    });
    totals[eco.disposition] += h.quantity;
  }
  return { impacts, totals };
}
