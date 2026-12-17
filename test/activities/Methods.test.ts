import { ActivityExecutionEngine, ActivityState, EndMethod, activityMarkup, specStrings } from '../../src/index.js';
import assert from 'assert';

describe('Methods', () => {
    it('should invoke BeginMethod and EndMethod through a bookmark', async () => {
        const workflow = await activityMarkup.parse({
            '@workflow': {
                name: 'wf',
                v: null,
                args: [
                    {
                        '@beginMethod': {
                            methodName: 'foo',
                            canCreateInstance: true,
                            instanceIdPath: '[0]',
                            '@to': 'v',
                        },
                    },
                    {
                        '@endMethod': {
                            methodName: 'foo',
                            result: '= this.v[0] * this.v[0]',
                            '@to': 'v',
                        },
                    },
                    '= this.v',
                ],
            },
        });

        const engine = new ActivityExecutionEngine(workflow);
        const idleResult = await engine.invoke();
        assert.ok(engine.isIdle(idleResult), 'Expected workflow to go idle on BeginMethod.');

        const completed = new Promise<unknown>((resolve) => {
            engine.once(ActivityState.complete, (args: { result?: unknown }) => resolve(args.result));
        });

        await engine.resumeBookmark(specStrings.hosting.createBeginMethodBMName('foo'), ActivityState.complete, [5]);
        const result = await completed;

        assert.equal(result, 25);
    });

    it('should run a Method activity and return its result', async () => {
        const workflow = await activityMarkup.parse({
            '@block': {
                v: 25,
                args: [
                    {
                        '@method': {
                            methodName: 'bar',
                            instanceIdPath: '[0]',
                            result: '= this.v * 2',
                        },
                    },
                ],
            },
        });

        const engine = new ActivityExecutionEngine(workflow);
        let methodResult: unknown;
        engine.addTracker({
            activityStateFilter(args) {
                const scope = args.scope as Record<string, any> | undefined;
                return args.reason === ActivityState.complete && scope?.$activity instanceof EndMethod && scope.methodName === 'bar';
            },
            activityStateChanged(args) {
                methodResult = args.result;
            },
        });

        const idleResult = await engine.invoke();
        assert.ok(engine.isIdle(idleResult), 'Expected workflow to go idle on Method BeginMethod.');

        const completed = new Promise<unknown>((resolve) => {
            engine.once(ActivityState.complete, (args: { result?: unknown }) => resolve(args.result));
        });

        await engine.resumeBookmark(specStrings.hosting.createBeginMethodBMName('bar'), ActivityState.complete, [5]);
        const result = await completed;

        assert.equal(methodResult, 50);
        assert.deepEqual(result, [5]);
    });
});
