# workflow-4-node — Architecture & Code Review

Date: 2026-12-17. Scope: everything in `src/`, compared with `_old_/lib/es6`.
Baseline: `tsc --noEmit`, `eslint` and the Jest suite (38 suites, 495 tests) all pass.

The TS port follows the old JS closely. That makes the comparison useful, but it also means
the old design problems, and some old bugs, came across unchanged. This review is about what to
keep, what to simplify, and what is broken.

---

## 1. Ideas worth keeping

1. **Activities are definitions, scopes hold instance state.** One activity tree per workflow
   version is shared by every running instance, and each instance's runtime state is kept in a
   scope tree. This is the right model for a stateless, horizontally scaled engine.
2. **A single scheduling primitive.** `callContext.schedule(valueOrActivities, 'callbackName')`
   evaluates anything: literals, activities, arrays of activities, or `{activity, variables}`. Then
   it resumes a named callback. Every composite activity (Block, If, Parallel, Pick, ForEach, Try…)
   is a small set of callbacks on top of it. This makes the engine composable.
3. **Callbacks are named by string, not by closure.** Because continuations are bookmark name
   plus method name, the paused state can be serialized. This is the most important property of
   the design. Keep it.
4. **Methods as the external API** (`BeginMethod` / `EndMethod` / `instanceIdPath`). Correlation
   by instance id parsed from arguments is a clean, WF4-style hosting model.
5. **Delays implemented as methods.** `DelayTo` turns into a `BeginMethod` with a reserved name,
   and `WakeUp` calls it. This reuses the method and lock path instead of adding a timer
   subsystem. It is clever, though the implementation is heavy (see §3).
6. **The JSON markup** (`@type`, `=expr`, `@to`, `!promoted`, `` `reserved ``) is compact and
   designer-friendly.
7. **Content-hash versioning and deprecated versions.** This is the right idea, but the hash is
   broken today (§4.2).

---

## 2. The central problem: `this` is the scope, not the activity

Every activity method (`run`, `initializeExec`, every end callback) is invoked as
`method.call(scope, ...)` ([Activity.ts](../src/activities/Activity.ts) line ~751,
[ActivityExecutionContext.doResumeBookmark](../src/activities/runtime/ActivityExecutionContext.ts)).
The scope is a `Proxy` whose properties are copies of the activity's fields, plus its prototype
methods, plus every ancestor scope's variables, resolved by walking to the root.

Consequences:

- **TypeScript is lying.** Inside `run()` the type of `this` is `Activity`, but at runtime it is
  a proxy. Writes like `this._todo = …` go into the scope, not the activity. This is why the code
  is full of `(this as any)`, `callContext.activity as X`, and the `.call(this, …)` workarounds
  marked "weird scoping" in [Declarator.ts](../src/activities/Declarator.ts) and
  [CustomActivity.ts](../src/activities/CustomActivity.ts). Strict TS provides almost no safety
  in the most important code.
- **Activity fields, runtime state and user variables share one namespace.** A user variable
  named `condition`, `args`, `then`, `delete`, `$keys`, `$parent`, or any method name collides
  with engine internals. `HIDE_FROM_SCOPE_DEFAULTS`, `hideFromScopeProperties`,
  `nonSerializedProperties`, `reservedProperties`, the `_`-means-private rule, and the special
  case for `Expression` in `getRealParent` all exist to manage these collisions.
- **Persisted state is bloated and fragile.** `createScopePart` copies every non-hidden field and
  prototype method name into the scope, and `scopeSerializer` persists all of it for every live
  node. Configuration that never changes is stored once per running instance.
- **`createScopePart` generates code with `new Function`** just to copy fields.

**Recommendation:** split the concepts explicitly:

```ts
// Definition (immutable, shared):          Instance state (per execution, serializable):
class If extends Activity {                  interface IfState { phase: 'cond' | 'body' }
  condition; then; else;
  run(ctx: ExecContext<IfState>) { ... }      // `this` IS the activity, typed
  conditionGot(ctx, reason, result) { ... }   // state via ctx.state, vars via ctx.vars
}
```

- `this` is always the real, typed activity.
- `ctx.state` is a small, typed, JSON-serializable object private to that activity execution
  (this replaces the `_foo` fields and `__schedulingState`).
- `ctx.vars` (or `ctx.get(name)` / `ctx.set(name, v)`) is the lexical variable scope that only
  `Declarator`-like activities create. It is the only thing user expressions see.
- Expressions get a controlled object (`vars` plus `$parent` / `$activity` helpers), not a
  proxy over engine internals.

This one change removes most of `scope.ts`, `proxy.ts`, `ScopeNode` private-key rules, the
hide/reserved/non-serialized sets, and most of the special handlers in `scopeSerializer`. It is
the biggest simplification available.

> **Status: deferred.** Until then, avoid adding more engine logic that depends on
> `this === scope` (new reserved names, new hide sets, new `.call(scope)` workarounds), so the
> split stays mechanical when it happens.

---

## 3. Other simplification opportunities

| Area | Today | Simpler |
|---|---|---|
| Execution loop | Every step hops through `setImmediate`, EventEmitters on each `ActivityExecutionState`, and promise wrappers inside `new Promise` (`promiseHelpers.try`). Completion is detected by listening for `end` events on the root. | An explicit **work queue / trampoline** owned by the execution context: `schedule` enqueues, one loop drains it, and idle means the queue is empty with bookmarks pending. This makes runs deterministic, easier to test, and avoids unhandled-rejection paths (§4.1). |
| Value collection | `schedule` / `resultCollected` uses two bookmark kinds (`valueCollected`, `collectingCompleted`) plus a counter-based state machine stored as `__schedulingState` in scope. | Keep the semantics, but treat "pending children" as first-class context state instead of synthetic bookmarks. Bookmarks should mean external waits only. |
| Spec strings | Magic `-:\|$WF4N$|/:-` prefixed strings encode bookmark kinds, activity refs, property refs, and lock keys. | Typed tagged objects in state (`{ $ref: 'activity', id }`) and typed bookmark records. The string format only matters at the persistence boundary. |
| `ActivityExecutionEngine` vs `ActivityExecutionContext` vs `CallContext` | Three overlapping objects with circular references (`context.engine: unknown`). `DelayTo` reaches `executionContext.engine.instance` to detect hosting. | Use two: `Engine` (runs one instance and owns the queue and state) and `ExecContext` (per-call view passed to activities). Pass hosting capabilities explicitly. |
| Hosting callbacks | `WorkflowInstance` installs three trackers that sniff `scope.$activity instanceof BeginMethod` to find which methods were reached. | `BeginMethod` / `EndMethod` report to the engine directly (for example `ctx.host.methodReached(...)`). Trackers should be for observability only. |
| `DelayTo` | A `CustomActivity` that generates ~60 lines of markup (`while` / `beginMethod` / `if` / `assign`), including an in-memory `setTimeout` fallback. | A native activity that creates a **timer bookmark** `{ kind: 'timer', dueAt }`. The host persists `dueAt` and resumes it. The same mechanism works with or without a host. |
| `Repeat` | Builds on `DelayTo` plus drift math. | Built on the native timer, roughly 30 lines. |
| `promiseHelpers` | 12 KB of utilities. Only `retryFor` and `try` are used. | Delete the unused ones (or use `p-retry`). The custom `defer` reimplements `Promise.withResolvers`. |
| Activity lists | `If` / `Try` / `CancellationScope` / `WithBody` each wrap arrays into `Block` in `initializeStructure`. | Normalize once in markup parsing, or with a shared helper, `toBlock(value)`. |
| `Activity.logger` | The getter creates a new pino child **on every access**, which happens many times per `schedule`. | Cache it per class. |
| Dead code | `InstIdPaths` is not used by the host. `Events` duplicates `WorkflowEvent.workflowEvent`. `loadPromotedProperties` is never called. `ExtensibleSet` is a `Set` with a parent. | Remove them or wire them up. |

---

## 4. Concrete defects

### 4.1 Engine

1. **Unhandled rejections in result collection.**
   [Activity.resultCollected](../src/activities/Activity.ts) fires
   `void execContext.resumeBookmarkInScope(...)` without `.catch` (lines ~556–583). If the end
   callback throws (for example the `assert`s in `Declarator.varsGot` or `Merge.argsGot`), the
   promise rejects unhandled. That can crash the Node process, or the workflow hangs and never
   ends. See the matching `TODO` in `ActivityExecutionContext.doResumeBookmark`.
2. **End-callback errors are swallowed.** In `schedule`'s `invokeEndCallback` (line ~332) an
   exception is only `log.warn`ed. The activity never ends, so the workflow hangs silently instead
   of failing.
3. **`Equals` / `NotEquals` `strict` flag does nothing.** Both branches use `===`
   ([Equals.ts](../src/activities/Equals.ts) line 23, the same in `NotEquals`). This bug was in the
   old code too.
4. **Promoted-property "deepest wins" compares strings.** `node.instanceId > promotedEntry.level`
   ([scopeSerializer.ts](../src/activities/runtime/scopeSerializer.ts) line 97) compares numeric
   ids as strings, so `"10" < "9"`. In workflows with 10 or more activities the wrong value can be
   promoted.
5. **`Try` decides catchability by error class.** It never catches `ActivityRuntimeError`, which
   is fine, but `Throw` signals rethrow through a magic scope variable `Try_ReThrow` that
   `ScopeTree` lookup can see from any nested scope. A `Throw` inside a nested `Try`'s finally, or
   inside a nested `Pick`, can see the wrong `Try_ReThrow`. Rethrow should be an explicit
   context/state signal.
6. **Cancelled async `Func`s keep running.** `Pick` / cancel deletes bookmarks and scopes, but a
   pending promise from `Func` (or the `setTimeout` in non-hosted `DelayTo`) still resolves.
   `Activity.end` guards against the late completion, but the timer and its side effects still
   run. An `AbortSignal` in the execution context would fix this.

### 4.2 Versioning

7. **Function bodies are not part of the version hash.**
   [WorkflowRegistry.computeVersion](../src/hosting/WorkflowRegistry.ts) hashes
   `superjson.stringify(value)`, and `superjson` turns every function into `{}` (verified). Every
   `Func` (markup `"function () {…}"` strings become real functions during parsing) contributes
   nothing. Changing workflow logic inside a function therefore **does not create a new version**,
   and existing instances resume on the new code without notice.
8. In the same function, for arrays, `add(value)` hashes the **whole array once for each
   non-activity item** (line ~210). If an array mixes activities and plain values, the activities
   are serialized too, including their random `id` (`randomUUID()`). That makes the version
   nondeterministic across processes and breaks the multi-node goal. It's rare today, because
   `args` is excluded and mixed arrays usually become `Template`, but the code is wrong.
9. The hash depends on `Object.keys` order and on `hideFromScopeProperties`, which is a scope
   concern, not a versioning concern. Hash a **canonical markup form** instead (parse →
   `stringify` with function source → stable key order).

### 4.3 Hosting / distributed semantics

> **Decision:** the persister owns mutual exclusion (locking). There is an existing MongoDB
> persister that implements it. Items 10 and 12 are adjusted accordingly.

10. **Lock loss is not detected, and writes cannot be fenced.** If `KeepLockAlive` fails to
    renew, it only logs ([KeepAlive.ts](../src/hosting/KeepAlive.ts) line 43). The instance keeps
    executing and then persists while another node may hold the lock. Because the persister owns
    the lock, it is also the right place to reject stale writers. But `persistState(state)` and
    `removeState(...)` don't receive the lock id, so a persister can only do this if it tracks
    the holder internally.
    - Contract change: pass the `LockInfo` (or a fencing token) to `persistState` / `removeState`,
      and let the persister reject the write if the lock is no longer held.
    - Host side: if renewal fails, abort the in-flight invocation instead of only logging.
    - To check: does the MongoDB persister already make `persistState` conditional on the lock?
11. **`lazyPersistence` is on by default and acknowledges before durability.** This is
    independent of locking. [WorkflowHost.ts](../src/hosting/WorkflowHost.ts) line ~545 returns
    the method result, then persists in `setImmediate`. If persistence fails, the instance is
    deleted (`endWithError`), but the caller has already received success. This should be opt-in
    at most, and documented as "at-most-once".
12. **The host has a second, lock-free code path when no persister is configured.** Every hosting
    operation (`invokeMethodOnRunningInstance`, `createInstanceAndInvokeMethod`, `stop`,
    `verifyAndRestoreInstanceState`, …) branches on `if (!this.persistence)`. That branch has no
    locking, so two concurrent `invokeMethod` calls on the same in-memory instance both call
    `engine.resumeBookmark` on one engine.
    - Since locking belongs to the persister, **always have one**: use `MemoryPersistence`
      (which already implements locks) as the default when none is configured, and delete the
      no-persistence branches. This fixes the race and removes a large part of `WorkflowHost`.
    - `KnownInstaStore` then becomes a pure cache in front of the persister, not a second
      source of truth.
13. **`WakeUp` sorting and batching:** `getNextWakeupables(batchSize * 1.5)` passes a float to
    persistence implementations, and the in-memory sort compares `updatedOn`, which is never set
    on in-memory items.
14. `invokeMethod` calls `InstanceIdParser.parse`, which **throws** when args are missing, so
    callers get a generic `Error` instead of `MethodNotFoundError` / `ValidationError`.

### 4.4 Security and trust model

> **Decision:** both audiences are supported, so trust depends on context. A developer-authored,
> code-first workflow is trusted. Designer-authored markup from end users may not be. The engine
> must not hard-code either assumption.

15. Code is `eval`ed (`new Function`) from five places: markup function strings
    (`activityMarkup.evalFunctionString`), `=expressions` (`Expression`), `instanceIdPath`
    (`InstanceIdParser`), the generated scope-part factory (`Activity.createScopePart`), and
    **persisted state** (`scopeSerializer.decodeValue` turns every `{$type: code}` back into a
    function). The last one means **anyone who can write to the workflow database can execute
    code on every node**. It also silently loses closures: a function-valued scope variable that
    survives idle is restored without its captured variables.
    - **Never persist code, in any trust mode.** Persist references (activity id + property)
      only, and fail if a raw function reaches the serializer. This is a correctness issue
      (lost closures) as much as a security one.
    - **Make evaluation a pluggable policy.** For example, an `ExpressionEvaluator` (and a
      `CodePolicy`) chosen per host or per workflow registration:
      - `trusted`: the current behavior (`=expr` and function strings compiled with
        `new Function`).
      - `sandboxed`: `=expr` goes to a safe evaluator (for example `jsonata`, `expr-eval`, or
        `vm` with a frozen context), and function strings are rejected at parse time.
      - Code-first workflows (real `Func` closures built in TS) are trusted by construction and
        don't go through the evaluator.
    - Compile expressions once per activity definition, not per execution (today `Expression._f`
      is cached on the scope, so it is recompiled for every run).
    - `instanceIdPath` should be a property path (`[0].id`) resolved without eval, in both modes.
      Correlation doesn't need arbitrary code.
    - `createScopePart`'s `new Function` disappears with the definition/state split (§2), or can
      be replaced with a plain loop today.
16. `@import` in markup performs `import(arbitraryString)`, so markup can load any module. Under
    the policy above: in `trusted` mode the current behavior is allowed, and in `sandboxed` mode
    only modules from an explicit activity registry/allowlist can be used.

---

## 5. TypeScript and code quality

- `any` and `unknown` casts are everywhere activities touch state. This follows from §2 and will
  mostly disappear once it is fixed.
- Activity properties are `unknown` (`condition: unknown`, `then: unknown`). Typed builders would
  help code-first users:
  `new If({ condition: expr('x > 1'), then: [...] })`. Today the code API is "construct, then
  mutate fields", while markup is the real API.
- The `Activity` base class has ~800 lines that mix structure walking, cloning, the scheduler
  state machine, scope-part generation, and lifecycle. Split it into a lifecycle/scheduler module,
  a structure/visitor module, and the class itself.
- Errors: `TypeError` shadows the global `TypeError` (imported as `TypeError` in several files).
  Rename it (`W4NTypeError` is already the alias in places).
- `async initializeStructure` / `children()` make tree walking async only because
  `CustomActivity` and `Template` may parse markup. Parsing could be done eagerly at registration,
  which would make the structure APIs synchronous.
- Positive: the class layout, file-per-export, ESM, the pino-based injectable logger and the test
  suite are all in good shape. 495 green tests give a solid safety net for a refactor.

---

## 6. Suggested order

1. **Quick, low-risk fixes** (no design change): §4.1 items 1–4, §4.2 items 7–8, §4.3 item 14,
   the cached logger, dead code.
2. **Always use a persister** (§4.3 item 12): `MemoryPersistence` by default, and remove the
   no-persistence branches from `WorkflowHost`.
3. **Pluggable evaluation policy** (§4.4): `trusted` / `sandboxed` evaluator, no code in
   persisted state, eval-free `instanceIdPath`, `@import` allowlist in sandboxed mode.
4. **Native timer bookmarks** that replace `DelayTo`'s markup and simplify `Repeat` and `WakeUp`.
5. **Hosting durability:** pass the lock or fencing token to `persistState` / `removeState`,
   abort on lock loss, turn `lazyPersistence` off by default.
6. **The definition/state split** (§2) together with the explicit run queue (§3). Deferred for
   now. The steps above are designed not to block it or make it harder.

## 7. Open decisions for the Main Architect

**Settled:**

- **Compatibility:** there is no released v1, so there are no compatibility constraints. The
  persisted state format, the markup syntax, the public API and the activity names can all change
  freely.
- **Audience / trust:** both developers and designer users are supported. Trust is a per-context
  policy, not a global assumption (§4.4).
- **Scope model:** the definition/state split (§2) is deferred, not rejected.
- **Mutual exclusion:** the persister owns locking (the MongoDB persister already does this).

**Open:**

| Decision | Options | Recommendation |
|---|---|---|
| Where the trust policy is set | per host, per workflow registration, or both | Per registration, with a host-level default. The same host can run developer workflows and designer workflows. |
| Lock fencing contract | (a) persister tracks the lock holder internally, (b) `persistState` / `removeState` receive `LockInfo` | (b): explicit, and testable with `MemoryPersistence`. |
| Default when no persister is configured | (a) keep the lock-free in-memory branch, (b) default to `MemoryPersistence` | (b) — one code path, locking in one place. |
| Delivery semantics of `invokeMethod` | at-most-once (lazy, current default) vs. durable-before-ack | Durable by default, lazy as an opt-in. This is separate from locking. |
| Code-first API | mutate fields vs. typed constructors/builders | Typed builders that produce the same tree as markup. |

---

## 8. Concerns for the derived design

This iteration is closed, and the next design will be derived from it. These are the points I'd
carry over, as risks to design out from the start rather than fix later.

1. **Treat the shape of saved state as the core contract.** Everything that survives an idle
   period must be plain, versioned data: no functions, no proxies, no magic strings. If the
   continuation model ("resume callback X of activity Y with result Z") stays serializable by
   construction, most persistence bugs can't happen.
2. **Keep the definition separate from the instance.** Shared, immutable activity definitions
   plus small per-execution state. Mixing them (today's `this === scope`) is what caused most of
   the complexity, the untyped code and the state bloat.
3. **Keep the variable namespace separate from engine internals.** User variables must never be
   able to collide with engine fields or methods.
4. **Make versioning deterministic and complete.** Hash a canonical form of the definition,
   including function and expression source, with stable key order and no random ids. Otherwise
   instances resume silently on changed logic, or different nodes disagree on the version.
5. **Decide where trust lives on day one.** Supporting both developer and designer audiences means
   the evaluator is a pluggable policy. Retrofitting a sandbox onto a `new Function`-everywhere
   engine is hard.
6. **Handle errors in the engine loop itself.** Every continuation must end in exactly one of
   complete, fail, cancel or idle. No fire-and-forget promises, no "log and continue". A silent
   hang is worse than a crash in a workflow engine.
7. **Make execution deterministic.** One explicit queue per instance instead of chains of
   `setImmediate` and EventEmitter calls. This makes replay, testing and reasoning about idle
   state much easier.
8. **Make cancellation reach side effects.** Async work started by activities (functions,
   timers, I/O) should receive an `AbortSignal`. Cancelling only the bookmarks is not enough.
9. **Make timers first-class.** Model delays as timer bookmarks with a due time owned by the
   persister and host, not as methods generated in markup.
10. **Make the persister contract explicit about concurrency.**
    - Locking belongs to the persister (as decided), but then writes must be fenced: pass the
      lock or token to every write, and abort the invocation on lock loss.
    - Keep one hosting code path, using an in-memory persister for local use.
    - Decide and document the delivery guarantee (durable before acknowledging, or not).
11. **Keep the good primitives:** one `schedule` call for values and activities, continuations
    named by string, `BeginMethod`/`EndMethod` correlation by instance id, the compact markup, and
    deprecated versions running alongside the current one.
12. **Carry the tests over, not just the code.** The 495 behavioral tests (bookmarking,
    cancellation, `Pick`, `Try`, serialization round-trips) are the most valuable artifact to keep.
    They encode the semantics the derived engine should keep.
