/**
 * Business profiles: opinionated defaults for the kinds of companies this
 * starter is built for. A profile is plain data, so you can copy one,
 * tweak the numbers, and keep your business rules out of script code.
 *
 * Pick a profile per script deployment with the `custscript_business_profile`
 * parameter (values: general | manufacturing | machining | assembly | engineer-to-order | retail). Anything not set falls
 * back to `general`.
 */

export type ProfileId =
  | 'general'
  | 'manufacturing'
  | 'machining'
  | 'assembly'
  | 'engineer-to-order'
  | 'retail';

/**
 * What kind of item a rule applies to. A shop that designs, machines and
 * assembles runs all of these at once, so rules resolve per item class,
 * not just per deployment.
 */
export type ItemClass = 'machined' | 'assembly' | 'purchased' | 'raw' | 'engineered';

export type Sourcing = 'make' | 'buy' | 'outsource';
export type TrackingMode = 'none' | 'lot' | 'serial';
export type FulfillmentStrategy = 'make-to-stock' | 'make-to-order' | 'engineer-to-order';

export interface BusinessProfile {
  id: ProfileId;
  label: string;
  /** Which optional modules are switched on for this kind of business. */
  modules: {
    inventoryReorder: boolean;
    production: boolean;
    dailySales: boolean;
  };
  orders: {
    /** Smallest order total accepted by SalesOrderService. */
    minOrderTotal: number;
    /** Hard cap on lines per order (NetSuite performance guard). */
    maxLines: number;
  };
  inventory: {
    /** Days of demand to keep on hand when no reorder point is set. */
    safetyStockDays: number;
    /** Supplier lead time used when the item has none. */
    defaultLeadTimeDays: number;
    /** Round purchase suggestions up to this pack size. */
    defaultOrderMultiple: number;
  };
  production: {
    /** Smallest work order worth releasing to the floor. */
    minBatchSize: number;
    /** Round builds up to this batch multiple (e.g. a mixer holds 50 units). */
    batchMultiple: number;
    /** Expected scrap rate, 0.03 = 3%. Builds are padded to cover it. */
    scrapRate: number;
    /** Build to forecast (stock) or only against a firm order. */
    strategy: FulfillmentStrategy;
    /** Refuse work orders on draft or obsolete revisions. */
    requireReleasedRevision: boolean;
    /** Default lot/serial tracking for finished goods. */
    tracking: TrackingMode;
    /** Planning horizon for work-center load checks. */
    capacityHorizonDays: number;
  };
  /** Per item-class overrides applied on top of this profile. */
  itemClasses?: Partial<Record<ItemClass, ItemClassRule>>;
  retail: {
    /** Flag the day if cash over/short exceeds this amount. */
    cashVarianceTolerance: number;
    /** How many best sellers to include in the daily summary. */
    topItemsCount: number;
  };
}

export interface ItemClassRule {
  sourcing: Sourcing;
  production?: Partial<BusinessProfile['production']>;
  inventory?: Partial<BusinessProfile['inventory']>;
}

const NO_PROD = {
  minBatchSize: 1,
  batchMultiple: 1,
  scrapRate: 0,
  strategy: 'make-to-stock' as const,
  requireReleasedRevision: false,
  tracking: 'none' as const,
  capacityHorizonDays: 0,
};

/** Shared item-class rules for shops that design, machine and assemble. */
const DMA_CLASSES: Partial<Record<ItemClass, ItemClassRule>> = {
  machined: {
    sourcing: 'make',
    production: { minBatchSize: 1, batchMultiple: 1, scrapRate: 0.05, strategy: 'make-to-order', tracking: 'lot' },
    inventory: { safetyStockDays: 0 },
  },
  assembly: {
    sourcing: 'make',
    production: { minBatchSize: 5, batchMultiple: 5, scrapRate: 0.01, strategy: 'make-to-stock', tracking: 'serial' },
  },
  purchased: { sourcing: 'buy', inventory: { safetyStockDays: 21, defaultOrderMultiple: 10 } },
  raw: { sourcing: 'buy', inventory: { safetyStockDays: 30, defaultLeadTimeDays: 21 } },
  engineered: {
    sourcing: 'make',
    production: { minBatchSize: 1, batchMultiple: 1, scrapRate: 0.02, strategy: 'engineer-to-order', tracking: 'serial' },
    inventory: { safetyStockDays: 0 },
  },
};

export const PROFILES: Record<ProfileId, BusinessProfile> = {
  general: {
    id: 'general',
    label: 'General (services, distribution, B2B)',
    modules: { inventoryReorder: true, production: false, dailySales: false },
    orders: { minOrderTotal: 0.01, maxLines: 500 },
    inventory: { safetyStockDays: 14, defaultLeadTimeDays: 7, defaultOrderMultiple: 1 },
    production: NO_PROD,
    retail: { cashVarianceTolerance: 5, topItemsCount: 5 },
  },
  manufacturing: {
    id: 'manufacturing',
    label: 'Manufacturing (assemblies, kits, batch production)',
    modules: { inventoryReorder: true, production: true, dailySales: false },
    orders: { minOrderTotal: 50, maxLines: 500 },
    inventory: { safetyStockDays: 21, defaultLeadTimeDays: 14, defaultOrderMultiple: 10 },
    production: {
      minBatchSize: 10,
      batchMultiple: 10,
      scrapRate: 0.03,
      strategy: 'make-to-stock',
      requireReleasedRevision: true,
      tracking: 'lot',
      capacityHorizonDays: 10,
    },
    itemClasses: DMA_CLASSES,
    retail: { cashVarianceTolerance: 5, topItemsCount: 5 },
  },
  machining: {
    id: 'machining',
    label: 'Machine shop (job shop, routings, outside processing)',
    modules: { inventoryReorder: true, production: true, dailySales: false },
    orders: { minOrderTotal: 100, maxLines: 300 },
    inventory: { safetyStockDays: 0, defaultLeadTimeDays: 10, defaultOrderMultiple: 1 },
    production: {
      minBatchSize: 1,
      batchMultiple: 1,
      scrapRate: 0.05,
      strategy: 'make-to-order',
      requireReleasedRevision: true,
      tracking: 'lot',
      capacityHorizonDays: 15,
    },
    itemClasses: { ...DMA_CLASSES, assembly: { sourcing: 'outsource' } },
    retail: { cashVarianceTolerance: 5, topItemsCount: 5 },
  },
  assembly: {
    id: 'assembly',
    label: 'Assembly (multi-level BOMs, kitting, serialized finished goods)',
    modules: { inventoryReorder: true, production: true, dailySales: false },
    orders: { minOrderTotal: 50, maxLines: 500 },
    inventory: { safetyStockDays: 21, defaultLeadTimeDays: 14, defaultOrderMultiple: 10 },
    production: {
      minBatchSize: 5,
      batchMultiple: 5,
      scrapRate: 0.01,
      strategy: 'make-to-stock',
      requireReleasedRevision: true,
      tracking: 'serial',
      capacityHorizonDays: 10,
    },
    itemClasses: { ...DMA_CLASSES, machined: { sourcing: 'buy' } },
    retail: { cashVarianceTolerance: 5, topItemsCount: 5 },
  },
  'engineer-to-order': {
    id: 'engineer-to-order',
    label: 'Engineer-to-order (design, machine and assemble per customer job)',
    modules: { inventoryReorder: true, production: true, dailySales: false },
    orders: { minOrderTotal: 1000, maxLines: 500 },
    inventory: { safetyStockDays: 7, defaultLeadTimeDays: 14, defaultOrderMultiple: 1 },
    production: {
      minBatchSize: 1,
      batchMultiple: 1,
      scrapRate: 0.03,
      strategy: 'engineer-to-order',
      requireReleasedRevision: true,
      tracking: 'serial',
      capacityHorizonDays: 30,
    },
    itemClasses: DMA_CLASSES,
    retail: { cashVarianceTolerance: 5, topItemsCount: 5 },
  },
  retail: {
    id: 'retail',
    label: 'Retail (storefront, POS cash sales)',
    modules: { inventoryReorder: true, production: false, dailySales: true },
    orders: { minOrderTotal: 0.01, maxLines: 200 },
    inventory: { safetyStockDays: 7, defaultLeadTimeDays: 5, defaultOrderMultiple: 1 },
    production: NO_PROD,
    retail: { cashVarianceTolerance: 2, topItemsCount: 10 },
  },
};

/** Resolve a profile by id, falling back to `general` for unknown values. */
export function getProfile(id?: string | null): BusinessProfile {
  if (id && id in PROFILES) return PROFILES[id as ProfileId];
  return PROFILES.general;
}

/**
 * Effective rules for one item: the profile with its item-class override
 * merged in. Items without a class (or classes the profile does not list)
 * get the plain profile and sourcing 'make' for production profiles, else 'buy'.
 */
export function resolveItemProfile(
  profile: BusinessProfile,
  itemClass?: ItemClass | null
): BusinessProfile & { sourcing: Sourcing; itemClass?: ItemClass } {
  const rule = itemClass ? profile.itemClasses?.[itemClass] : undefined;
  const fallback: Sourcing = profile.modules.production ? 'make' : 'buy';
  return {
    ...profile,
    production: { ...profile.production, ...(rule?.production ?? {}) },
    inventory: { ...profile.inventory, ...(rule?.inventory ?? {}) },
    sourcing: rule?.sourcing ?? fallback,
    itemClass: itemClass ?? undefined,
  };
}
