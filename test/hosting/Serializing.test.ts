import assert from 'node:assert';
import { DefaultSerializer, MemoryPersistence, WorkflowHost } from '../../src/index.js';

describe('serializing', () => {
    it('should round-trip Date, code, Map, Set, RegExp through persistence', async () => {
        const hostOptions = {
            persistence: new MemoryPersistence(),
            lazyPersistence: true,
            serializer: new DefaultSerializer(),
            alwaysLoadState: false,
        };

        const now = new Date();
        const rex = /abc/gi;
        let host = new WorkflowHost(hostOptions);
        let err: unknown = null;
        host.on(WorkflowHost.events.warn, (e: unknown) => {
            err = e;
        });

        const captured: {
            aDate?: Date;
            aMap?: Map<number, string>;
            aSet?: Set<number>;
            aResult?: unknown;
            aRegExp?: RegExp;
            aProp?: unknown;
        } = {};

        const wf = {
            '@workflow': {
                name: 'serializerWF',
                aDate: null,
                aMap: null,
                aSet: null,
                aResult: null,
                aRegExp: null,
                '`aCode': function () {
                    return 'Hello!';
                },
                args: {
                    '@block': {
                        p: '= this.$parent',
                        args: [
                            function (this: any) {
                                assert.equal(this.p.name, 'serializerWF');
                            },
                            {
                                '@method': {
                                    methodName: 'start',
                                    canCreateInstance: true,
                                    instanceIdPath: '[0]',
                                },
                            },
                            {
                                '@assign': {
                                    to: 'aDate',
                                    value: now,
                                },
                            },
                            {
                                '@assign': {
                                    to: 'aMap',
                                    value: function () {
                                        const map = new Map<number, string>();
                                        map.set(1, '1');
                                        map.set(2, '2');
                                        return map;
                                    },
                                },
                            },
                            {
                                '@assign': {
                                    to: 'aSet',
                                    value: function () {
                                        const set = new Set<number>();
                                        set.add(1);
                                        set.add(2);
                                        return set;
                                    },
                                },
                            },
                            {
                                '@assign': {
                                    to: 'aRegExp',
                                    value: rex,
                                },
                            },
                            {
                                '@method': {
                                    methodName: 'getArr',
                                    instanceIdPath: '[0]',
                                    result: [
                                        '= this.aDate',
                                        '= this.aMap',
                                        '= this.aSet',
                                        '= this.aRegExp',
                                        '= this.aCode.code',
                                        '= this.p.name',
                                    ],
                                },
                            },
                            {
                                '@method': {
                                    methodName: 'getObj',
                                    instanceIdPath: '[0]',
                                    result: {
                                        aDate: '= this.aDate',
                                        aMap: '= this.aMap',
                                        aSet: '= this.aSet',
                                        aRegExp: '= this.aRegExp',
                                        code: '= this.aCode.code',
                                        name: '= this.p.name',
                                    },
                                },
                            },
                            {
                                '@assign': {
                                    to: 'aResult',
                                    value: {
                                        '@func': {
                                            code: '= this.aCode.code',
                                        },
                                    },
                                },
                            },
                            function (this: any) {
                                captured.aDate = this.aDate;
                                captured.aMap = this.aMap;
                                captured.aSet = this.aSet;
                                captured.aResult = this.aResult;
                                captured.aRegExp = this.aRegExp;
                                captured.aProp = this.p.name;
                            },
                        ],
                    },
                },
            },
        };

        try {
            await host.registerWorkflow(wf);

            await host.invokeMethod('serializerWF', 'start', '0');
            host.shutdown();

            host = new WorkflowHost(hostOptions);
            await host.registerWorkflow(wf);
            host.on(WorkflowHost.events.warn, (e: unknown) => {
                err = e;
            });

            const arrayResult = (await host.invokeMethod('serializerWF', 'getArr', '0')) as unknown[];
            assert(Array.isArray(arrayResult));
            assert.equal(arrayResult.length, 6);

            const objResult = (await host.invokeMethod('serializerWF', 'getObj', '0')) as Record<string, unknown>;
            assert.equal(typeof objResult, 'object');
            assert.equal(Object.keys(objResult).length, 6);

            assert(captured.aDate instanceof Date);
            assert.equal(captured.aDate.getTime(), now.getTime());

            assert(arrayResult[0] instanceof Date);
            assert.equal(arrayResult[0].getTime(), now.getTime());

            assert(captured.aMap instanceof Map);
            assert.equal(captured.aMap.get(1), '1');
            assert.equal(captured.aMap.get(2), '2');
            assert.equal(captured.aMap.size, 2);

            assert(arrayResult[1] instanceof Map);
            assert.equal(arrayResult[1].get(1), '1');
            assert.equal(arrayResult[1].size, 2);

            assert(objResult.aMap instanceof Map);

            assert(captured.aSet instanceof Set);
            assert(captured.aSet.has(1));
            assert(captured.aSet.has(2));
            assert.equal(captured.aSet.size, 2);

            assert(arrayResult[2] instanceof Set);
            assert(arrayResult[2].has(1));
            assert(objResult.aSet instanceof Set);

            assert(captured.aRegExp instanceof RegExp);
            assert.equal(captured.aRegExp.source, rex.source);
            assert.equal(captured.aRegExp.flags, rex.flags);

            assert(arrayResult[3] instanceof RegExp);
            assert.equal(arrayResult[3].source, rex.source);
            assert(objResult.aRegExp instanceof RegExp);

            assert.equal(captured.aResult, 'Hello!');

            assert.equal(captured.aProp, 'serializerWF');

            assert.equal(typeof arrayResult[4], 'function');
            assert.equal((arrayResult[4] as () => string)(), 'Hello!');

            assert.equal(typeof objResult.code, 'function');
            assert.equal((objResult.code as () => string)(), 'Hello!');

            assert.equal(arrayResult[5], 'serializerWF');
            assert.equal(objResult.name, 'serializerWF');
        } finally {
            host.shutdown();
        }

        assert.equal(err, null);
    });
});
