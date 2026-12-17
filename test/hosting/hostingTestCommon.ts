import assert from 'node:assert';
import {
    type Workflow,
    WorkflowHost,
    activityMarkup,
    DefaultSerializer,
    MemoryPersistence,
    MethodNotFoundError,
    promiseHelpers,
} from '../../src/index.js';
import type { WorkflowHostOptions } from '../../src/index.js';

export type HostTestOptions = WorkflowHostOptions;

export const hostingTestCommon = {
    async doBasicHostTest(hostOptions: HostTestOptions): Promise<void> {
        const options: HostTestOptions = {
            enablePromotions: true,
            ...hostOptions,
        };

        const workflow = {
            '@workflow': {
                name: 'wf',
                '!v': null,
                '!x': 0,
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
                    {
                        '@assign': {
                            value: 666,
                            to: 'x',
                        },
                    },
                    {
                        '@method': {
                            methodName: 'bar',
                            instanceIdPath: '[0]',
                            result: '= this.v * 2',
                        },
                    },
                    'some string for wf result but not for the method result',
                ],
            },
        };

        let error: unknown = null;
        const host = new WorkflowHost(options);
        host.once(WorkflowHost.events.warn, (e: unknown) => {
            error = e;
        });

        try {
            await host.registerWorkflow(workflow);
            let result = await host.invokeMethod('wf', 'foo', [5]);

            assert.equal(result, 25);

            if (options.persistence) {
                const promotedProperties = await host.persistence?.loadPromotedProperties('wf', '5');
                assert.ok(promotedProperties);
                assert.equal(promotedProperties.v, 25);
                assert.equal(promotedProperties.x, 666);
                assert.equal(Object.keys(promotedProperties).length, 2);
            }

            result = await host.invokeMethod('wf', 'bar', [5]);

            assert.equal(result, 50);
        } finally {
            host.shutdown();
        }

        assert.deepEqual(error, null);
    },

    async doCalculatorTest(hostOptions: HostTestOptions): Promise<void> {
        const workflow = {
            '@workflow': {
                name: 'calculator',
                running: true,
                inputArgs: null,
                currentValue: 0,
                args: [
                    {
                        '@while': {
                            condition: '= this.running',
                            args: {
                                '@pick': [
                                    {
                                        '@block': {
                                            displayName: 'Add block',
                                            args: [
                                                {
                                                    '@method': {
                                                        displayName: 'Add method',
                                                        methodName: 'add',
                                                        instanceIdPath: '[0].id',
                                                        canCreateInstance: true,
                                                        '@to': 'inputArgs',
                                                    },
                                                },
                                                {
                                                    '@assign': {
                                                        value: '= this.currentValue + this.inputArgs[0].value',
                                                        to: 'currentValue',
                                                    },
                                                },
                                            ],
                                        },
                                    },
                                    {
                                        '@block': {
                                            displayName: 'Subtract block',
                                            args: [
                                                {
                                                    '@method': {
                                                        displayName: 'Subtract method',
                                                        methodName: 'subtract',
                                                        instanceIdPath: '[0].id',
                                                        canCreateInstance: true,
                                                        '@to': 'inputArgs',
                                                    },
                                                },
                                                {
                                                    '@assign': {
                                                        value: '= this.currentValue - this.inputArgs[0].value',
                                                        to: 'currentValue',
                                                    },
                                                },
                                            ],
                                        },
                                    },
                                    {
                                        '@block': {
                                            displayName: 'Multiply block',
                                            args: [
                                                {
                                                    '@method': {
                                                        displayName: 'Multiply method',
                                                        methodName: 'multiply',
                                                        instanceIdPath: '[0].id',
                                                        canCreateInstance: true,
                                                        '@to': 'inputArgs',
                                                    },
                                                },
                                                {
                                                    '@assign': {
                                                        value: '= this.currentValue * this.inputArgs[0].value',
                                                        to: 'currentValue',
                                                    },
                                                },
                                            ],
                                        },
                                    },
                                    {
                                        '@block': {
                                            displayName: 'Divide block',
                                            args: [
                                                {
                                                    '@method': {
                                                        displayName: 'Divide method',
                                                        methodName: 'divide',
                                                        instanceIdPath: '[0].id',
                                                        canCreateInstance: true,
                                                        '@to': 'inputArgs',
                                                    },
                                                },
                                                {
                                                    '@assign': {
                                                        value: '= this.currentValue / this.inputArgs[0].value',
                                                        to: 'currentValue',
                                                    },
                                                },
                                            ],
                                        },
                                    },
                                    {
                                        '@method': {
                                            displayName: 'Equals method',
                                            methodName: 'equals',
                                            instanceIdPath: '[0].id',
                                            canCreateInstance: true,
                                            result: '= this.currentValue',
                                        },
                                    },
                                    {
                                        '@block': {
                                            displayName: 'Reset block',
                                            args: [
                                                {
                                                    '@method': {
                                                        displayName: 'Reset method',
                                                        methodName: 'reset',
                                                        instanceIdPath: '[0].id',
                                                    },
                                                },
                                                {
                                                    '@assign': {
                                                        value: false,
                                                        to: 'running',
                                                    },
                                                },
                                            ],
                                        },
                                    },
                                ],
                            },
                        },
                    },
                ],
            },
        };

        let error: unknown = null;
        let host = new WorkflowHost(hostOptions);
        host.once(WorkflowHost.events.warn, (e: unknown) => {
            error = e;
        });

        try {
            await host.registerWorkflow(workflow);

            const arg = { id: Math.floor(Math.random() * 1000000000 + 1), value: undefined as number | undefined };

            let result = await host.invokeMethod('calculator', 'equals', [arg]);
            assert.equal(result, 0);

            arg.value = 55;
            await host.invokeMethod('calculator', 'add', [arg]);

            if (hostOptions.persistence) {
                host.shutdown();
                host = new WorkflowHost(hostOptions);
                host.once(WorkflowHost.events.warn, (e: unknown) => {
                    error = e;
                });
                await host.registerWorkflow(workflow);
            }

            result = await host.invokeMethod('calculator', 'equals', [arg]);
            assert.equal(result, 55);

            arg.value = 5;
            await host.invokeMethod('calculator', 'divide', [arg]);
            result = await host.invokeMethod('calculator', 'equals', [arg]);
            assert.equal(result, 11);

            arg.value = 1;
            await host.invokeMethod('calculator', 'subtract', [arg]);
            result = await host.invokeMethod('calculator', 'equals', [arg]);
            assert.equal(result, 10);

            arg.value = 100;
            await host.invokeMethod('calculator', 'multiply', [arg]);
            result = await host.invokeMethod('calculator', 'equals', [arg]);
            assert.equal(result, 1000);

            delete arg.value;
            await host.invokeMethod('calculator', 'reset', [arg]);
            result = await host.invokeMethod('calculator', 'equals', [arg]);
            assert.equal(result, 0);

            delete arg.value;
            await host.invokeMethod('calculator', 'reset', [arg]);
        } finally {
            host.shutdown();
        }

        assert.deepEqual(error, null);
    },

    async doDelayTest(hostOptions: HostTestOptions): Promise<void> {
        const options: HostTestOptions = {
            enablePromotions: true,
            wakeUpOptions: {
                interval: 500,
            },
            ...hostOptions,
        };

        let i = 0;
        const workflow = {
            '@workflow': {
                name: 'wf',
                done: false,
                '!i': 0,
                args: {
                    '@while': {
                        condition: '= !this.done',
                        args: {
                            '@pick': [
                                {
                                    '@method': {
                                        canCreateInstance: true,
                                        methodName: 'start',
                                        instanceIdPath: '[0]',
                                    },
                                },
                                {
                                    '@block': [
                                        {
                                            '@method': {
                                                methodName: 'stop',
                                                instanceIdPath: '[0]',
                                            },
                                        },
                                        {
                                            '@assign': {
                                                to: 'done',
                                                value: true,
                                            },
                                        },
                                    ],
                                },
                                {
                                    '@block': [
                                        {
                                            '@delay': {
                                                ms: 100,
                                            },
                                        },
                                        {
                                            '@assign': {
                                                to: 'i',
                                                value: '= this.i + 1',
                                            },
                                        },
                                        function (this: any) {
                                            i = this.i;
                                        },
                                    ],
                                },
                            ],
                        },
                    },
                },
            },
        };

        let error: unknown = null;
        const host = new WorkflowHost(options);
        host.once(WorkflowHost.events.warn, (e: unknown) => {
            error = e;
        });

        try {
            await host.registerWorkflow(workflow);

            const id = '1';

            let result = await host.invokeMethod('wf', 'start', id);
            assert(!result);

            result = await host.invokeMethod('wf', 'start', id);
            assert(!result);

            await assert.rejects(
                host.invokeMethod('wf', 'pupu', id),
                (e: unknown) => e instanceof MethodNotFoundError,
                'Calling a non-existent method should throw MethodNotFoundError.',
            );

            result = await host.invokeMethod('wf', 'start', id);
            assert(!result);

            await promiseHelpers.delay(1000);

            if (error) {
                const innerError = error;
                error = null;
                throw innerError instanceof Error
                    ? innerError
                    : new Error(typeof innerError === 'string' ? innerError : 'Host warning occurred.');
            }

            if (options.persistence) {
                const promotedProperties = await host.persistence?.loadPromotedProperties('wf', id);
                assert.ok(promotedProperties);
                assert.ok((promotedProperties.i as number) > 0);
                assert.equal(Object.keys(promotedProperties).length, 1);
            } else {
                assert(i > 0);
            }

            result = await host.invokeMethod('wf', 'start', id);
            assert(!result);

            result = await host.invokeMethod('wf', 'stop', id);
            assert(!result);
        } catch (e) {
            const err = e instanceof Error ? e : new Error(String(e));
            if (!/is not supported without persistence/.test(err.message)) {
                throw e;
            }
            assert(!options.persistence);
        } finally {
            host.shutdown();
        }

        assert.deepEqual(error, null);
    },

    async doStopOutdatedVersionsTest(hostOptions: HostTestOptions): Promise<void> {
        if (!hostOptions.persistence) {
            return;
        }

        const options: HostTestOptions = {
            enablePromotions: true,
            wakeUpOptions: {
                interval: 1000,
            },
            ...hostOptions,
        };

        const trace: Array<{ workflowName: string; workflowVersion: string; instanceId: string }> = [];
        const def = {
            '@workflow': {
                name: 'wf',
                '!i': 0,
                args: [
                    function (this: any) {
                        this.i++;
                    },
                    {
                        '@method': {
                            canCreateInstance: true,
                            methodName: 'start',
                            instanceIdPath: '[0]',
                        },
                    },
                    {
                        '@func': {
                            args: {
                                '@instanceData': {},
                            },
                            code: function (data: { workflowName: string; workflowVersion: string; instanceId: string }) {
                                trace.push(data);
                            },
                        },
                    },
                    {
                        '@delay': {
                            ms: 100000,
                        },
                    },
                    {
                        '@func': {
                            args: {
                                '@instanceData': {},
                            },
                            code: function (data: { workflowName: string; workflowVersion: string; instanceId: string }) {
                                trace.push(data);
                            },
                        },
                    },
                    function (this: any) {
                        this.i++;
                    },
                    { '@throw': { error: 'Huh.' } },
                ],
            },
        };
        const workflow0 = (await activityMarkup.parse(def)) as Workflow;
        (def['@workflow'] as Record<string, any>).version = 1;
        const workflow1 = (await activityMarkup.parse(def)) as Workflow;

        let error: unknown;
        let host = new WorkflowHost(options);
        host.once(WorkflowHost.events.warn, (e: unknown) => {
            error = e;
        });

        try {
            await host.registerWorkflow(workflow0);

            const id = '1';

            let result = await host.invokeMethod('wf', 'start', id);
            assert(!result);

            await assert.rejects(host.invokeMethod('wf', 'start', id), /bookmark doesn't exist/);
            error = null;

            await promiseHelpers.delay(100);

            let promotedProperties = await host.persistence?.loadPromotedProperties('wf', id);
            assert.ok(promotedProperties);
            assert.equal(promotedProperties.i, 1);
            assert.equal(Object.keys(promotedProperties).length, 1);

            host.shutdown();
            host = new WorkflowHost(options);
            host.once(WorkflowHost.events.warn, (e: unknown) => {
                error = e;
            });

            await host.registerWorkflow(workflow1);

            await assert.rejects(host.invokeMethod('wf', 'start', id), /has not been registered/);
            error = null;

            await host.stopDeprecatedVersions('wf');

            promotedProperties = await host.persistence?.loadPromotedProperties('wf', id);
            assert.equal(promotedProperties, null);

            result = await host.invokeMethod('wf', 'start', id);
            assert(!result);

            await assert.rejects(host.invokeMethod('wf', 'start', id), /bookmark doesn't exist/);
            error = null;

            await promiseHelpers.delay(100);

            promotedProperties = await host.persistence?.loadPromotedProperties('wf', id);
            assert.ok(promotedProperties);
            assert.equal(promotedProperties.i, 1);
            assert.equal(Object.keys(promotedProperties).length, 1);

            assert.equal(trace.length, 2);
            assert.equal(trace[0].workflowName, 'wf');
            assert.equal(typeof trace[0].workflowVersion, 'string');
            assert.ok(trace[0].workflowVersion.length > 0);
            assert.equal(trace[0].instanceId, id);
            assert.equal(trace[1].workflowName, 'wf');
            assert.equal(typeof trace[1].workflowVersion, 'string');
            assert.ok(trace[1].workflowVersion.length > 0);
            assert.equal(trace[1].instanceId, id);
            assert.notEqual(trace[0].workflowVersion, trace[1].workflowVersion);
        } finally {
            host.shutdown();
        }

        assert.deepEqual(error, null);
    },

    createHostOptions(config: TestHostConfig): HostTestOptions {
        return {
            persistence: config.persistence ? new MemoryPersistence() : null,
            lazyPersistence: config.lazyPersistence,
            serializer: config.serializer ? new DefaultSerializer() : null,
            alwaysLoadState: config.alwaysLoadState,
        };
    },
};

export type TestHostConfig = {
    persistence: boolean;
    lazyPersistence: boolean;
    serializer: boolean;
    alwaysLoadState: boolean;
};

export function describeHostConfig(config: TestHostConfig): string {
    return `persistence: ${config.persistence ? 'on' : 'off'}, lazy: ${config.lazyPersistence ? 'yes' : 'no'}, serializer: ${config.serializer ? 'yes' : 'no'}, alwaysLoad: ${config.alwaysLoadState ? 'yes' : 'no'}`;
}
