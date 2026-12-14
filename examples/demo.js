/**
 * Shopfloor demo: runs every core module against the in-memory backend,
 * using the compiled build in dist/core exactly as any Node app would.
 * No NetSuite, no network.
 *
 *   npm run demo        (builds dist/core, then runs this file)
 */
const {
  getProfile,
  InventoryService,
  JobPlanningService,
  partsPerBar,
  barsRequired,
  MemoryBackend,
  ProductionService,
  RetailService,
} = require('../dist/core/index.js');

const line = (title) => console.log(`\n=== ${title} ===`);

// ─── 1. Manufacturing: reorder raw materials ───────────────────
line('Manufacturing: nightly reorder');
const shop = new MemoryBackend({
  stock: [
    { itemId: 'BOLT-M6', name: 'M6 bolt', available: 40, onOrder: 0, dailyDemand: 12, vendorId: 'fastenal' },
    { itemId: 'NUT-M6', name: 'M6 nut', available: 500, onOrder: 0, dailyDemand: 12, vendorId: 'fastenal' },
    { itemId: 'SHEET-AL', name: 'Aluminum sheet', available: 3, onOrder: 5, dailyDemand: 0, reorderPoint: 10, preferredStockLevel: 25, vendorId: 'alcoa' },
    { itemId: 'GLUE', name: 'Epoxy', available: 0, onOrder: 0, dailyDemand: 1 },
  ],
});
const mfg = getProfile('manufacturing');
const inventory = new InventoryService({ stock: shop, purchaseOrders: shop }, mfg);

const preview = inventory.run(); // dry run is the default
console.log('Dry run suggestions:');
for (const s of preview.suggestions) console.log(`  ${s.name.padEnd(16)} order ${s.quantity}  (${s.reason})`);
console.log(`  Purchase orders written: ${shop.purchaseOrders.length}`);
console.log(`  No vendor set: ${preview.skippedNoVendor.map((s) => s.name).join(', ')}`);

inventory.run({ dryRun: false });
console.log('Live run purchase orders:');
for (const po of shop.purchaseOrders) {
  console.log(`  ${po.id} -> ${po.vendorId}: ${po.lines.map((l) => `${l.itemId} x${l.quantity}`).join(', ')}`);
}

// ─── 2. Manufacturing: schedule a build ────────────────────────
line('Manufacturing: schedule a build');
const production = new ProductionService({ workOrders: shop }, mfg);
const build = production.scheduleBuild({
  assemblyId: 'BRACKET-A',
  openDemand: 100,
  available: 2,
  bom: [
    { itemId: 'BOLT-M6', quantityPer: 4 },
    { itemId: 'SHEET-AL', quantityPer: 0.25 },
  ],
  componentStock: { 'BOLT-M6': 40, 'SHEET-AL': 3 },
});
console.log(`  Build quantity: ${build.buildQuantity} (98 net, 3% scrap, batches of 10)`);
console.log(`  Work order: ${build.workOrderId}`);
for (const s of build.shortages) console.log(`  Short: ${s.itemId} needs ${s.required}, have ${s.available}`);

// ─── 3. Engineer-to-order: design, machine, assemble one job ────
line('Engineer-to-order: plan customer job J100 (3 pumps)');
const jobShop = new MemoryBackend();
const jobs = new JobPlanningService({ workOrders: jobShop, purchaseOrders: jobShop }, getProfile('engineer-to-order'));
const plan = jobs.planJob(
  {
    jobId: 'J100',
    itemId: 'PUMP',
    quantity: 3,
    date: '2026-12-01',
    library: {
      PUMP: { itemId: 'PUMP', sourcing: 'make', lines: [{ itemId: 'HOUSING', quantityPer: 1 }, { itemId: 'BEARING', quantityPer: 2 }, { itemId: 'COAT', quantityPer: 1 }] },
      HOUSING: { itemId: 'HOUSING', sourcing: 'make', lines: [{ itemId: 'BAR-6061', quantityPer: 1 }] },
      BEARING: { itemId: 'BEARING', sourcing: 'buy', vendorId: 'skf', lines: [] },
      'BAR-6061': { itemId: 'BAR-6061', sourcing: 'buy', vendorId: 'metals-co', lines: [] },
      COAT: { itemId: 'COAT', sourcing: 'outsource', vendorId: 'anodize-co', lines: [] },
    },
    itemClasses: { PUMP: 'engineered', HOUSING: 'machined', BEARING: 'purchased', 'BAR-6061': 'raw' },
    routings: {
      HOUSING: { itemId: 'HOUSING', revision: 'C', steps: [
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
  },
  { dryRun: false }
);
console.log(`  Building revision ${plan.revision} (C is still draft)`);
for (const w of plan.workOrders) {
  console.log(`  ${w.id} L${w.level} ${w.itemId.padEnd(8)} build ${w.buildQty} [${w.itemClass}] ${w.leadTimeDays}d $${w.laborCost} tracking: ${w.trackingNumbers.join(', ')}`);
  for (const o of w.operations) console.log(`      op ${o.seq} ${o.workCenterId.padEnd(4)} in ${o.inputQty} out ${o.outputQty}  ${o.totalHours}h`);
}
for (const p of plan.purchases) console.log(`  ${p.id} buy ${p.itemId} x${p.qty} from ${p.vendorId}`);
for (const p of plan.outsource) console.log(`  ${p.id} outside process ${p.itemId} x${p.qty} at ${p.vendorId}`);
console.log(`  Job lead time ~${plan.leadTimeDays} days, labor $${plan.laborCost}`);
const bars = barsRequired(plan.workOrders[0].operations[0].inputQty, 144, 6, 0.125, 2);
console.log(`  Bar stock: ${partsPerBar(144, 6, 0.125, 2)} housings per 12ft bar, ${bars} bar(s) needed`);
for (const w of plan.warnings) console.log(`  ! ${w}`);

// ─── 4. Retail: close the day ──────────────────────────────────
line('Retail: daily close');
const cafe = new MemoryBackend({
  sales: [
    { date: '2026-11-18', transactionId: 't1', itemId: 'LATTE', itemName: 'Latte', quantity: 2, amount: 11, paymentMethod: 'Card' },
    { date: '2026-11-18', transactionId: 't2', itemId: 'DRIP', itemName: 'Drip coffee', quantity: 3, amount: 9, paymentMethod: 'Cash' },
    { date: '2026-11-18', transactionId: 't2', itemId: 'SCONE', itemName: 'Scone', quantity: 2, amount: 7, paymentMethod: 'Cash' },
    { date: '2026-11-18', transactionId: 't3', itemId: 'LATTE', itemName: 'Latte', quantity: 1, amount: 5.5, paymentMethod: 'Cash' },
  ],
});
const day = new RetailService({ sales: cafe }, getProfile('retail')).closeDay('2026-11-18', 18.5);
console.log(`  Transactions: ${day.transactions}, gross: $${day.grossSales}`);
console.log(`  By payment: ${JSON.stringify(day.byPaymentMethod)}`);
console.log(`  Top items: ${day.topItems.map((i) => `${i.itemName} $${i.amount}`).join(', ')}`);
console.log(`  Cash expected $${day.cash.expected}, counted $${day.cash.counted}, variance $${day.cash.variance}, flagged: ${day.cash.flagged}`);
