# Todo

## Hosting runtime

- [x] Port `workflowHost.js` → `src/hosting/WorkflowHost.ts`
- [x] Port `workflowInstance.js` → `src/hosting/WorkflowInstance.ts`
- [x] Port `wakeUp.js` → `src/hosting/WakeUp.ts`
- [x] Port `memoryPersistence.js` → in-memory `WorkflowPersistence` implementation for tests/standalone use
- [x] Export `hosting` from `src/index.ts` (old root exposed `hosting`)

## Promoted properties & markup

- [ ] Support old `!prop` promoted property markup in `activityMarkup`
- [ ] Support old `` `prop `` reserved property markup in `activityMarkup`
- [ ] Tests for `declarePromotedProperty` / `declareReservedProperty` validation and errors
- [ ] Tests for promoted properties through scope serialization and `loadPromotedProperties`
- [ ] Tests for `!prop` / `` `prop `` markup parsing

## Hosting tests (old `coreHostingTests` / `serializing`)

- [x] `doBasicHostTest`: workflow registration, `invokeMethod`, `canCreateInstance`, `instanceIdPath`, promoted properties, `@method` call
- [x] `doCalculatorTest`
- [x] `doDelayTest`: active delays and wake-up
- [x] `doStopOutdatedVersionsTest`
- [x] Run each scenario across host option matrix: no persistence, memory persistence, lazy persistence on/off, serializer on/off, `alwaysLoadState` on/off
- [ ] Serializing round-trip tests with and without serializer (Date, code, Map, Set, RegExp)

## Remaining activity/unit test coverage

- [ ] `Expression` tests (arithmetic, markup, `$parent`, es-toolkit expression)
- [ ] `Block` declarator tests (variables, generated from markup, markup string)
- [ ] `activityMarkup` custom activity loading from string and array (`@import`)
- [ ] Proxy/scope behavior tests corresponding to old `simpleProxy` tests

## Explicitly out of scope

- `ForEach` parallel mode — not needed
- `Func` lodash last-argument behavior — lodash is no longer used (es-toolkit is used directly)