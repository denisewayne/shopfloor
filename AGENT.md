# AGENT.md — Shopfloor

## Project Identity

Shopfloor is an open-source shopfloor integration starter (inventory reorder,
production planning, daily close-out). It has two halves:

- `src/core/` is **platform-agnostic**: profiles (business rules as data),
  domain (pure math), ports (interfaces), services, and an in-memory backend.
  It must never import `N/*` or anything under `src/netsuite/`. ESLint and
  `npm run agent:validate` enforce this.
- `src/netsuite/` is the NetSuite adapter: it implements the core ports
  (`adapter/`), keeps every record type and field id in `adapter/config.ts`,
  and declares script records, deployments, and parameters in
  `deploy/manifest.ts`, from which `npm run sdf` generates SuiteCloud XML.

Rules for new work:
- Math goes in `core/domain`, orchestration in `core/services`, data access
  behind a port. Only NetSuite-specific code goes in `src/netsuite`.
- New modules default to dry run.
- New script parameters go in `deploy/manifest.ts`, never as string literals in
  a script. Parameter ids are account-wide and max 30 characters.
- Import barrels with an explicit `/index` path. NetSuite's AMD loader cannot
  resolve folders, and `npm run build` fails on unresolvable imports.

The NetSuite half compiles to AMD
modules deployed to NetSuite's server-side JavaScript runtime via the SuiteCloud
CLI or File Cabinet upload. It is NOT a Node.js application — there is no
Express server, no package runtime, no Docker container. The N/* modules
(N/record, N/search, N/log, N/runtime, etc.) are injected by the NetSuite
platform at execution time.

## Agent Roles and Ownership

Maintenance is split across agents by layer. `agent/ownership.json` is the
source of truth (prefix match, longest prefix wins). Every tracked file must
have an owner: `npm run agent:validate` fails otherwise.

| Role | Owns | Must pass before handing off |
|---|---|---|
| `lead` | `core/services`, `core/ports`, `core/adapters`, barrels (`core/index.ts`, `core/domain/index.ts`), `errors.ts`, `deploy/manifest.ts`, `examples/`, `package.json` | `npm test`, `npm run demo`, `npm run build` |
| `core` | `core/domain`, `core/profiles` | domain tests, `npx tsc -p tsconfig.core.json --noEmit` |
| `netsuite` | `src/netsuite/**` (except `manifest.ts`), `test/__mocks__` | adapter tests, `npm run build` (AMD check) |
| `deploy` | `suitecloud/`, `.github/`, `scripts/`, generated `build/` `dist/` `coverage/` | `npm run sdf:check` |
| `docs` | `AGENT.md`, `README.md` | docs match exported APIs and profiles |
| `harness` | `agent/`, tsconfig/jest/eslint config | `npm run agent:validate` |

Rules:
1. **Stay in your lane.** Before handing off run
   `npm run agent:owners -- <role> [baseRef]`. It fails if your branch touches
   files another role owns. `npm run agent:owners` lists roles.
2. **Shared files go through the lead.** Need a new port field, barrel export,
   or script parameter? Ask the lead instead of editing it.
3. **Contracts first.** The lead defines types/signatures, then `core` and
   `netsuite` work in parallel against them.
4. **One branch / PR per agent**, merged by the lead after CI passes.
5. **Sandbox only.** Agents may deploy to the sandbox Environment. Production
   deploys need a human approval in GitHub Environments.
6. **After any merge** the `docs` agent updates this file.

## Manufacturing Model (design / machine / assemble)

Profiles (`src/core/profiles/index.ts`): `general`, `manufacturing`,
`machining`, `assembly`, `engineer-to-order`, `retail`. Each production profile
carries `production.strategy`, `requireReleasedRevision`, `tracking`, and
`capacityHorizonDays`, plus optional `itemClasses` overrides.

- **Item classes**: `machined | assembly | purchased | raw | engineered`.
  Always read rules through `resolveItemProfile(profile, itemClass)` when
  working on a specific item. Never branch on profile id in services.
- **Sourcing**: `make | buy | outsource`. Outsource = outside processing
  (anodize, heat treat, plating): it becomes a purchase order with a memo.

Domain modules (pure, all exported from `core/domain/index`):

| File | What it does |
|---|---|
| `domain/bom.ts` | `explodeMultiLevel` (netting, low-level codes, cycle + depth guard), `splitMakeBuy`, bar stock `partsPerBar` / `barsRequired` / `barDrop` |
| `domain/routing.ts` | `WorkCenter`, `Routing`, `planOperations` (scrap cascades backwards), `routingLeadTimeDays`, `loadByWorkCenter` |
| `domain/engineering.ts` | Revisions + ECOs: `currentReleasedRevision`, `assertBuildable`, `nextRevision` (Z -> AA), `applyEco` |
| `domain/traceability.ts` | `assignSerials`, `allocateLots` (FIFO/FEFO), `buildGenealogy`, `whereUsed` for recalls |
| `domain/production.ts` | Original single-level build sizing (still used by `ProductionService`) |

Service: `services/JobPlanningService.ts` chains them:
revision gate -> BOM -> make/buy split -> routings -> capacity -> tracking
numbers -> work orders + POs. Dry run by default. Purchased material is topped
up when routing scrap or batch rounding makes a work order start more units.
`WorkOrderDraft` gained optional `revision` and `trackingNumbers`; the
NetSuite adapter ignores them for now (mapping to NetSuite revisions,
manufacturing routings and inventory detail is the next step).

Demo: `npm run demo` section 3 plans a 3-pump engineer-to-order job.
Tests: `core/domain/__tests__/{bom,routing,engineering,traceability}.test.ts`,
`core/services/__tests__/JobPlanningService.test.ts`.

## Architecture Rules

### Layer Discipline (mandatory)

```
Scripts → Services → DAOs → N/* modules
               ↘ Utils ↗
```

- Scripts are THIN. They parse the SuiteScript context object and call a service
  method. Zero business logic in scripts.
- Services own business rules, multi-record coordination, and data transformation.
  Every public method must go through `this.execute(name, fn)` for logging and
  error normalization.
- DAOs own N/record and N/search calls. One DAO per record type, extending
  BaseDAO. Scripts and services NEVER call `record.load()`, `record.create()`,
  or `search.create()` directly.
- Utils are stateless. Logger, governance, search helpers, HTTP client, errors.

### Governance is Non-Negotiable

Every loop that processes records MUST check `shouldYield()` before each
iteration. If you skip the governance check, the script will abort mid-execution
when it runs out of units, leaving data in an inconsistent state.

- Scheduled scripts: check `shouldYield()` → reschedule self via N/task → return
- Map/Reduce: governance is per-stage automatic, but still check in reduce if
  doing heavy work per key
- RESTlets / User Events: governance budgets are smaller (1,000-5,000 units) —
  never do unbounded loops
- Prefer `submitFields()` over load+modify+save when updating only body fields

### Error Handling

All errors must use the typed hierarchy (NetSuiteError subclasses). Never throw
raw Error objects from services or DAOs — the RESTlet router and Map/Reduce
summarize stages depend on `error.code` to classify failures.

When catching errors in afterSubmit or scheduled scripts, LOG but do not
re-throw unless you want to abort the entire execution. The record is already
saved in afterSubmit — re-throwing just creates noise.

### Search Patterns

- Use `runSearch()` or `runSavedSearch()` from utils/search.ts — they handle
  pagination and governance automatically.
- Use `lookupFields()` when you need 1-3 fields from a known record ID — it is
  far cheaper than loading the full record.
- Never use `search.run().each()` — it has a hard 4,000-result limit with no
  pagination. Always use `runPaged()` (which our helpers wrap).

## File Organization

```
src/core/profiles/index.ts          — Business profiles (plain data)
src/core/domain/*.ts                — Pure business math (inventory, production, bom, routing, engineering, traceability, retail)
src/core/ports/index.ts             — Interfaces a back end implements
src/core/services/*.ts              — Platform-agnostic orchestration (Inventory, Production, JobPlanning, Retail)
src/core/adapters/memory/index.ts   — In-memory backend (tests, demos)
src/core/errors.ts                  — ShopfloorError, ValidationError, NotFoundError
src/netsuite/adapter/config.ts      — All NetSuite record types, field ids, columns
src/netsuite/adapter/index.ts       — NetSuiteBackend (implements core ports)
src/netsuite/adapter/runtime.ts     — shopfloor(): wire services in a script
src/netsuite/deploy/manifest.ts     — Script records, deployments, parameters
src/netsuite/constants/index.ts     — RecordType, TransactionStatus, Fields, Sublists, Governance
src/netsuite/types/index.ts         — NetSuite-layer interfaces (SearchFilter, RestletRequest, ...)
src/netsuite/utils/*.ts             — Logger, governance, errors, search, http
src/netsuite/dao/*.ts               — BaseDAO + one DAO per record type
src/netsuite/services/*.ts          — BaseService + NetSuite-only services (sales orders, customers)
src/netsuite/scripts/<type>/<prefix>_<name>.ts — Script entry points
scripts/generate-sdf.ts             — manifest.ts -> suitecloud/src/Objects/*.xml
test/__mocks__/N/*.ts               — Jest mocks for N/log, N/runtime, N/record, N/search
src/**/__tests__/*.test.ts          — Co-located tests
```

## How to Add a New Feature

### New Record Type
1. Add to `RecordType` enum in constants.
2. Create DAO extending BaseDAO (field mappings + validation).
3. Create Service extending BaseService (business rules + orchestration).
4. Create script entry point with JSDoc tags.
5. Write tests using N/* mocks.
6. Export from barrel files.

### New RESTlet Action
1. Add handler function in the script or (preferred) in a service.
2. Register in the `routes` map in `rl_api_router.ts`.
3. The router handles error wrapping automatically.

### New Scheduled Job
1. Create `ss_<name>.ts` with `execute` export.
2. Query for work via `runSearch()`.
3. Process in a loop with `shouldYield()` guard.
4. Call `reschedule()` if work remains when governance is low.

### New Integration Endpoint
1. Define the payload types in `src/netsuite/types/index.ts`.
2. Add methods to `IntegrationService` or create a new service.
3. Use `utils/http.ts` (get/post/put) — it handles retry and structured errors.
4. Wire it into the appropriate script (afterSubmit hook, scheduled job, RESTlet).

## Testing Conventions

- Tests live in `__tests__/` directories co-located with the code they test.
- Every test file imports from `test/__mocks__/N/` via Jest moduleNameMapper.
- Call `_clearLogs()` in `beforeEach` to reset the log capture.
- Call `_setRemainingUsage(n)` to test governance behavior at specific thresholds.
- Call `_setMockResults([...])` to inject search results for service-level tests.
- Test validation at the service layer (business rules) and DAO layer (field
  requirements) separately.

## TypeScript Gotchas in This Codebase

- `tsconfig.json` uses `module: AMD` — this is required, not optional.
- `esModuleInterop` is false — SuiteScript modules are AMD, not ESM.
- Cast search operators via `as unknown as search.Operator` (the @hitc types
  use a branded enum that won't accept plain strings).
- Coerce `result.recordType` with `String()` — it's a branded Type, not string.
- `as const` is compile-time only — don't assert `Object.isFrozen()` at runtime.
- Unused function parameters in mocks need underscore prefix (`_options`) because
  `noUnusedParameters` is enabled.

## Build and Deploy

```sh
npm run agent:validate            # conventions, core boundary, ownership coverage
npm run agent:owners -- core      # did the core agent stay in its lane?
npm run build      # tsc -> build/ (AMD .js) + AMD import check
npm test           # Jest with N/* mocks
npm run lint       # ESLint (includes the core boundary rule)
npm run stage      # copy build/ into suitecloud/ + regenerate SDF objects
npm run sdf:check  # fail if suitecloud/src/Objects is out of date (CI runs this)
npm run deploy     # suitecloud project:deploy: uploads files AND script records
```

Never hand-edit `suitecloud/src/Objects/*.xml`. Change
`src/netsuite/deploy/manifest.ts` and run `npm run sdf`. Deployments are
generated as NOTSCHEDULED (scheduled scripts) or TESTING (RESTlets) so nothing
runs until someone turns it on in the account.
