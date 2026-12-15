# @evtivity/load-rules

The EVtivity load management rules: the limit record state model, the capacity math of panels, circuits, transformers and unit budgets, and the allocation helpers that share power among charging sessions. The package is pure. It reads no database, queue, clock or environment, and it has no runtime dependencies.

The EVtivity CSMS and the EVtivity Local Controller both use this package, so a site under either one follows the same load management rules. Source: [EVtivity/evtivity-csms](https://github.com/EVtivity/evtivity-csms), folder `packages/load-rules`.

## Requirements

- Node.js 24 or later (`engines` in the published `package.json`)
- An ES module project: the package ships ESM only
- TypeScript users: the package ships `.d.ts` declarations. Each release compiles them with a TypeScript 7 project in strict mode with `exactOptionalPropertyTypes`, `noUncheckedIndexedAccess` and `NodeNext` module resolution.

## Install

The package lives on GitHub Packages. GitHub Packages needs a token to install any package, public ones included.

1. Create a GitHub personal access token (classic) with the `read:packages` scope.
2. Add the `@evtivity` registry to the `.npmrc` of your project. The token comes from the environment, so you never commit it:

   ```ini
   @evtivity:registry=https://npm.pkg.github.com
   //npm.pkg.github.com/:_authToken=${NODE_AUTH_TOKEN}
   ```

3. Install with the token set:

   ```bash
   export NODE_AUTH_TOKEN=<your token>
   npm install @evtivity/load-rules
   ```

## Usage

The main entry exports every rule and type. Each module is also a subpath, for example `@evtivity/load-rules/load-allocation` or `@evtivity/load-rules/load-limit-state`.

### Capacity

`continuousLoad` returns the Continuous Load (%) in force: the percent set on a panel, circuit or unit box, else the default of the site country (100 for IEC countries, 80 for NEC countries). `computeMaxContinuousKw` turns a breaker rating into usable kW.

```ts
import { computeMaxContinuousKw, continuousLoad } from '@evtivity/load-rules';

const load = continuousLoad(null, 'DE'); // { percent: 100, source: 'country' }
computeMaxContinuousKw(32, 230, 3, load.percent); // 22.08 kW for a 32 A three-phase breaker at 230 V
```

### Allocation

`computeEqualShareAllocation` and `computePriorityAllocation` take the stations of a circuit (`StationPowerInfo[]`) and the available kW, and return one `AllocationResult` per station with its allocated kW and what set the limit. Each station gets at least its minimum and at most its maximum. When the minimums do not fit, the lowest priority stations stop at 0. `computeEvseLimits`, `unitBoxPlan` and `nodeCapacityKw` cover per-EVSE limits, unit budgets and the capacity of each node in the site tree.

### Limit state model

A `LimitRecord` holds what the CSMS knows about one limit at a station: `unknown`, `awaiting` a reply, `accepted`, `lost` or `refused`. `limitTransition` moves a record on an event, and `limitMightKw` returns the highest limit in kW the station might still enforce, or `null` when no limit binds it. `parseLimitRecord` reads a stored record.

```ts
import { acceptedLimit, limitMightKw } from '@evtivity/load-rules';

limitMightKw(acceptedLimit(11)); // 11
```

Other exports include the charging profile builders for EVSE limits and defaults (`buildEvseLimitProfile`, `evseLimitCommands`), the refusal backoff (`refusalBackoffMs`), EV phase detection from meter readings (`phasesFromReadings`) and the ISO 3166 country helpers (`toIso3166Alpha2`, `toIso3166Alpha3`).

## Versioning

The package version equals the EVtivity CSMS version, and each CSMS release publishes it. A stable release carries the `latest` tag. A prerelease (`X.Y.Z-beta.N`) carries the `beta` tag, so you install it with `npm install @evtivity/load-rules@beta`. A published version never changes.

## License

Business Source License 1.1 (`BUSL-1.1`). The full text ships in `LICENSE.md`.
