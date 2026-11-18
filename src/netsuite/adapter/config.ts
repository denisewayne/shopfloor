/**
 * NetSuite configuration: every account-specific ID Shopfloor touches lives
 * here. Edit this file (or override per deployment) instead of the code.
 *
 * Script parameter ids live in src/netsuite/deploy/manifest.ts.
 *
 * Column labels on the left are what the adapter reads. Field and column IDs
 * on the right are NetSuite's. If your account stores lead time in a custom
 * field, change `leadtime: 'leadtime'` to `leadtime: 'custitem_lead_days'`.
 *
 * Verification status (checked against Oracle's SuiteScript Records Browser
 * 2024.2, not against a live account):
 *   CONFIRMED  = ID exists in the Records Browser with the meaning we assume.
 *   CHECK      = ID exists, but behaviour depends on account setup.
 *   ACCOUNT    = no standard field. You must supply your own.
 * Item search:   https://system.netsuite.com/help/helpcenter/en_US/srbrowser/Browser2024_2/script/record/item.html
 * Transaction:   https://system.netsuite.com/help/helpcenter/en_US/srbrowser/Browser2024_2/script/record/transaction.html
 * Work order:    https://system.netsuite.com/help/helpcenter/en_US/srbrowser/Browser2024_2/script/record/workorder.html
 */

export interface NetSuiteConfig {
  inventory: {
    /** Record type searched for stock levels. */
    itemSearchType: string;
    /** Optional saved search id. Its column labels must match `columns` keys. */
    savedSearchId: string | null;
    /** Extra filters, e.g. only one location or one item class. */
    filters: Array<{ name: string; operator: string; values: string | string[] }>;
    /** label -> NetSuite column id. `demand` has no standard field, so add your own. */
    columns: {
      name: string;
      available: string;
      onorder: string;
      reorderpoint: string;
      preferred: string;
      leadtime: string;
      vendor: string;
      demand?: string;
    };
  };
  purchaseOrder: {
    recordType: string;
    /** Extra body fields to set on every generated PO (e.g. approval status, custom form). */
    defaults: Record<string, string | number | boolean>;
  };
  workOrder: {
    recordType: string;
    assemblyField: string;
    /**
     * Body field that receives `WorkOrderDraft.sourceId`. Null (the default)
     * skips it. `createdfrom` exists on work orders but is normally set by
     * NetSuite when a WO is created from a sales order, so we don't write it.
     */
    sourceField: string | null;
    defaults: Record<string, string | number | boolean>;
  };
  sales: {
    /** Transaction type used for POS / walk-in sales. */
    recordType: string;
    columns: { item: string; quantity: string; amount: string; payment: string };
  };
}

export const defaultNetSuiteConfig: NetSuiteConfig = {
  inventory: {
    itemSearchType: 'inventoryitem',
    savedSearchId: null,
    filters: [{ name: 'isinactive', operator: 'is', values: 'F' }],
    columns: {
      name: 'itemid', // CONFIRMED
      available: 'quantityavailable', // CONFIRMED (all locations; use locationquantityavailable + an inventorylocation filter per site)
      onorder: 'quantityonorder', // CONFIRMED
      reorderpoint: 'reorderpoint', // CHECK: empty with Multi-Location Inventory, use locationreorderpoint
      preferred: 'preferredstocklevel', // CHECK: same, use locationpreferredstocklevel
      leadtime: 'leadtime', // CHECK: same, use locationleadtime
      vendor: 'vendor', // CONFIRMED: "Preferred Vendor". `othervendor` would return one row per item vendor.
    },
  },
  purchaseOrder: { recordType: 'purchaseorder', defaults: {} },
  // assemblyitem, quantity and subsidiary (OneWorld) are required on work orders. CONFIRMED
  workOrder: { recordType: 'workorder', assemblyField: 'assemblyitem', sourceField: null, defaults: {} },
  sales: {
    recordType: 'cashsale',
    // All CONFIRMED as transaction search columns. paymentmethod is a body field,
    // so it repeats on every line. Results also depend on mainline/taxline filters.
    columns: { item: 'item', quantity: 'quantity', amount: 'amount', payment: 'paymentmethod' },
  },
};

type DeepPartial<T> = { [K in keyof T]?: T[K] extends object ? DeepPartial<T[K]> : T[K] };

/** Merge overrides onto the defaults (one level per section). */
export function makeNetSuiteConfig(overrides: DeepPartial<NetSuiteConfig> = {}): NetSuiteConfig {
  const d = defaultNetSuiteConfig;
  const o = overrides;
  return {
    inventory: {
      ...d.inventory,
      ...(o.inventory as Partial<NetSuiteConfig['inventory']>),
      columns: { ...d.inventory.columns, ...(o.inventory?.columns as Partial<NetSuiteConfig['inventory']['columns']>) },
      filters: (o.inventory?.filters as NetSuiteConfig['inventory']['filters']) ?? d.inventory.filters,
    },
    purchaseOrder: { ...d.purchaseOrder, ...(o.purchaseOrder as Partial<NetSuiteConfig['purchaseOrder']>) },
    workOrder: { ...d.workOrder, ...(o.workOrder as Partial<NetSuiteConfig['workOrder']>) },
    sales: {
      ...d.sales,
      ...(o.sales as Partial<NetSuiteConfig['sales']>),
      columns: { ...d.sales.columns, ...(o.sales?.columns as Partial<NetSuiteConfig['sales']['columns']>) },
    },
  };
}
