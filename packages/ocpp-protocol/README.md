# @evtivity/ocpp-protocol

OCPP message framing, generated types, validators and action registries for OCPP 1.6, 2.0.1 and 2.1. The package also holds the OCPP 1.6 charging profile translation and the station credential masking rule.

The EVtivity CSMS and the EVtivity Local Controller both use this package, so both read and check OCPP messages with the same code. Source: [EVtivity/evtivity-csms](https://github.com/EVtivity/evtivity-csms), folder `packages/ocpp-protocol`.

## Requirements

- Node.js 24 or later (`engines` in the published `package.json`)
- An ES module project: the package ships ESM only
- TypeScript users: the package ships `.d.ts` declarations. Each release compiles them with a TypeScript 7 project in strict mode with `exactOptionalPropertyTypes`, `noUncheckedIndexedAccess` and `NodeNext` module resolution.

Runtime dependencies: `ajv` and `ajv-formats`, pinned to exact versions.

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
   npm install @evtivity/ocpp-protocol
   ```

## Usage

### Framing, registry and validation

The main entry exports the framing helpers, the OCPP 2.1 types, enums and validators, and one action registry per version: `ActionRegistry` (2.1), `ActionRegistry201` (2.0.1) and `ActionRegistry16` (1.6). Each registry entry holds an Ajv `validateRequest` and `validateResponse` function for its action.

```ts
import { ActionRegistry, createCallError, createCallResult, isCall } from '@evtivity/ocpp-protocol';
import type { OcppMessage } from '@evtivity/ocpp-protocol';

const msg = JSON.parse(raw) as OcppMessage;
if (isCall(msg)) {
  const [, messageId, action, payload] = msg;
  if (action === 'BootNotification') {
    const validate = ActionRegistry.BootNotification.validateRequest;
    const reply = validate(payload)
      ? createCallResult(messageId, {
          currentTime: new Date().toISOString(),
          interval: 300,
          status: 'Accepted',
        })
      : createCallError(messageId, 'FormatViolation', 'Invalid BootNotification');
    socket.send(JSON.stringify(reply));
  }
}
```

The other exports of the main entry:

- `createCall`, `isCallResult`, `isCallError` and the `MESSAGE_TYPE_*` constants
- `OcppErrorCode` and `errorCodeForProtocol`, which maps an error code to the name the given OCPP version uses

The generated 1.6 and 2.0.1 types, enums and validators come from subpaths, for example `@evtivity/ocpp-protocol/generated/v1_6/index` and `@evtivity/ocpp-protocol/generated/v2_0_1/index`.

### OCPP 1.6 charging profile translation

`mapSetChargingProfile16`, `mapClearChargingProfile16`, `mapGetCompositeSchedule16` and `mapGetCompositeScheduleResponse16` convert the OCPP 2.1 shapes to OCPP 1.6 and back. They throw on a profile 1.6 has no form for, such as the `Dynamic` kind.

```ts
import { mapSetChargingProfile16 } from '@evtivity/ocpp-protocol';

mapSetChargingProfile16({
  evseId: 1,
  chargingProfile: {
    id: 10,
    stackLevel: 0,
    chargingProfilePurpose: 'TxDefaultProfile',
    chargingProfileKind: 'Absolute',
    chargingSchedule: [
      { id: 1, chargingRateUnit: 'A', chargingSchedulePeriod: [{ startPeriod: 0, limit: 16 }] },
    ],
  },
});
// { connectorId: 1, csChargingProfiles: { chargingProfileId: 10, stackLevel: 0,
//   chargingProfilePurpose: 'TxDefaultProfile', chargingProfileKind: 'Absolute',
//   chargingSchedule: { chargingRateUnit: 'A', chargingSchedulePeriod: [{ startPeriod: 0, limit: 16 }] } } }
```

### Station credential masking

`maskStationCredentials` returns a copy of any OCPP payload with every station credential replaced by `[redacted]`. It covers fields named as credentials, configuration entries such as `AuthorizationKey` and `BasicAuthPassword`, and the password in a URL. Keys stay, so a log still shows that a value was set. `holdsStationCredential` tells whether a payload holds one.

```ts
import { maskStationCredentials } from '@evtivity/ocpp-protocol';

maskStationCredentials({ key: 'AuthorizationKey', value: 'secret' });
// { key: 'AuthorizationKey', value: '[redacted]' }
```

## Versioning

The package version equals the EVtivity CSMS version, and each CSMS release publishes it. A stable release carries the `latest` tag. A prerelease (`X.Y.Z-beta.N`) carries the `beta` tag, so you install it with `npm install @evtivity/ocpp-protocol@beta`. A published version never changes.

## License

Business Source License 1.1 (`BUSL-1.1`). The full text ships in `LICENSE.md`.
