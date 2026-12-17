import { ActivityExecutionEngine, ActivityState, BeginMethod, DelayTo, activityMarkup, specStrings } from '../../src/index.js';
import assert from 'assert';

describe('Delays', () => {
    describe('Delay', () => {
        it('should wait for the specified milliseconds', async () => {
            const engine = new ActivityExecutionEngine({
                '@delay': {
                    ms: 120,
                },
            });

            const start = Date.now();
            const result = await engine.invoke();
            const elapsed = Date.now() - start;

            assert.equal(result, undefined);
            assert.ok(elapsed >= 100, `Expected at least ~120ms delay, got ${elapsed}ms.`);
            assert.ok(elapsed < 2000, `Expected delay to finish promptly, got ${elapsed}ms.`);
        });
    });

    describe('DelayTo', () => {
        it('should wait until the specified date', async () => {
            const engine = new ActivityExecutionEngine({
                '@delayTo': {
                    to: '= new Date(new Date().getTime() + 120)',
                },
            });

            const start = Date.now();
            await engine.invoke();
            const elapsed = Date.now() - start;

            assert.ok(elapsed >= 100, `Expected at least ~120ms delay, got ${elapsed}ms.`);
            assert.ok(elapsed < 2000, `Expected delay to finish promptly, got ${elapsed}ms.`);
        });

        it('should complete immediately for a past date', async () => {
            const engine = new ActivityExecutionEngine({
                '@delayTo': {
                    to: new Date(2000, 0, 1),
                },
            });

            const start = Date.now();
            await engine.invoke();
            const elapsed = Date.now() - start;

            assert.ok(elapsed < 500, `Expected immediate completion, got ${elapsed}ms.`);
        });

        it('should idle in a host and wait for the delayTo method invocation', async () => {
            const target = new Date(Date.now() + 60_000);
            const delayTo = new DelayTo();
            delayTo.to = target;

            const engine = new ActivityExecutionEngine(delayTo, {
                id: 'inst-1',
                workflowName: 'wf',
                workflowVersion: 'v1',
            });

            const activeDelays: Array<{ methodName: string; delayTo: Date }> = [];
            engine.addTracker({
                activityStateFilter(args) {
                    const scope = args.scope as Record<string, any> | undefined;
                    return args.reason === ActivityState.idle && scope?.$activity instanceof BeginMethod;
                },
                activityStateChanged(args) {
                    const scope = args.scope as Record<string, any>;
                    activeDelays.push({
                        methodName: String(scope.methodName),
                        delayTo: scope.delayTo,
                    });
                },
            });

            const result = await engine.invoke();
            assert.ok(engine.isIdle(result), 'Expected DelayTo to go idle in host mode.');
            assert.equal(activeDelays.length, 1, 'Expected the active delay to be reported.');
            const activeDelay = activeDelays[0];
            assert.equal(activeDelay.methodName, specStrings.hosting.createDelayToMethodName(delayTo.instanceId));
            assert.equal(activeDelay.delayTo.getTime(), target.getTime());

            const completed = new Promise<unknown>((resolve) => {
                engine.once(ActivityState.end, (args) => resolve(args.result));
            });

            await engine.resumeBookmark(specStrings.hosting.createBeginMethodBMName(activeDelay.methodName), ActivityState.complete, [
                'inst-1',
                target,
            ]);
            await completed;

            assert.equal(engine.execState, ActivityState.complete);
        });
    });

    describe('Repeat', () => {
        it('should repeat its args', async () => {
            let i = 0;
            const engine = new ActivityExecutionEngine({
                '@repeat': {
                    intervalType: 'secondly',
                    intervalValue: 0.1,
                    args: [
                        function () {
                            if (++i < 4) {
                                return i;
                            }
                            throw new Error('OK');
                        },
                    ],
                },
            });

            const start = Date.now();
            await assert.rejects(engine.invoke(), (err: unknown) => {
                assert.ok(err instanceof Error);
                assert.equal(err.message, 'OK');
                return true;
            });
            const elapsed = Date.now() - start;

            assert.equal(i, 4);
            assert.ok(elapsed >= 150, `Expected repeating to take some time, got ${elapsed}ms.`);
            assert.ok(elapsed < 2000, `Expected repeating to finish promptly, got ${elapsed}ms.`);
        });

        it('should work when created from markup with a start date', async () => {
            let i = 0;
            const startOn = new Date(Date.now() - 5000);
            const repeat = await activityMarkup.parse({
                '@repeat': {
                    startOn,
                    intervalType: 'secondly',
                    intervalValue: 0.05,
                    args: [
                        function () {
                            if (++i < 3) {
                                return i;
                            }
                            throw new Error('DONE');
                        },
                    ],
                },
            });

            const engine = new ActivityExecutionEngine(repeat);
            await assert.rejects(engine.invoke(), /DONE/);
            assert.equal(i, 3);
        });
    });
});
