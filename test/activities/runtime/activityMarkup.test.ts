import {
    ActivityExecutionEngine,
    ActivityMarkupError,
    type Block,
    Expression,
    ValidationError,
    activityMarkup,
} from '../../../src/index.js';
import assert from 'assert';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const customActivitiesPath = path.join(__dirname, '..', 'customActivities');

describe('activityMarkup', () => {
    describe('@import', () => {
        it('should load custom activity type from string', async () => {
            const activity = await activityMarkup.parse({
                '@import': path.join(customActivitiesPath, 'Adder.ts'),
                '@block': {
                    a: 10,
                    b: 20,
                    c: 30,
                    args: [{ '@adder': ['= this.a', '= this.b', '= this.c'] }],
                },
            });

            const engine = new ActivityExecutionEngine(activity);
            const result = await engine.invoke();

            assert.equal(result, 10 + 20 + 30);
        });

        it('should load custom activity types from array', async () => {
            const activity = await activityMarkup.parse({
                '@import': [path.join(customActivitiesPath, 'Hello.ts'), path.join(customActivitiesPath, 'Adder.ts')],
                '@block': {
                    a: 1,
                    b: 2,
                    c: 3,
                    args: [{ '@adder': ['= this.a', '= this.b', '= this.c'] }],
                },
            });

            const engine = new ActivityExecutionEngine(activity);
            const result = await engine.invoke();

            assert.equal(result, 1 + 2 + 3);
        });

        it('should fail with invalid import value', async () => {
            await assert.rejects(
                activityMarkup.parse({
                    '@import': 42,
                    '@block': {},
                }),
                (err: unknown) => {
                    assert(err instanceof ActivityMarkupError);
                    return true;
                },
            );
        });
    });

    describe('promoted properties', () => {
        it('should parse and declare promoted property value from markup', async () => {
            const block = (await activityMarkup.parse({
                '@block': {
                    '!v': 5,
                },
            })) as Block;

            assert.equal((block as any).v, 5);
            assert.equal((block as any).promotedProperties.has('v'), true);
        });

        it('should parse array value of promoted property', async () => {
            const block = (await activityMarkup.parse({
                '@block': {
                    '!items': [1, 2, 3],
                },
            })) as Block;

            assert.deepEqual((block as any).items, [1, 2, 3]);
        });

        it('should parse expression value of promoted property', async () => {
            const block = (await activityMarkup.parse({
                '@block': {
                    '!v': '= 1 + 2',
                },
            })) as Block;

            assert((block as any).v instanceof Expression);
            assert.equal((block as any).v.expr.trim(), '1 + 2');
        });

        it('should parse promoted property markup from string', async () => {
            const block = (await activityMarkup.parse('{"@block":{"!v":7}}')) as Block;

            assert.equal((block as any).v, 7);
            assert.equal((block as any).promotedProperties.has('v'), true);
        });

        it('should fail when activity cannot have promoted properties', async () => {
            await assert.rejects(
                activityMarkup.parse({
                    '@func': {
                        '!v': 5,
                    },
                }),
                (err: unknown) => {
                    assert(err instanceof ActivityMarkupError);
                    assert(/cannot have promoted properties/.test(err.message));
                    return true;
                },
            );
        });

        it('should fail when promoted property is already reserved', async () => {
            await assert.rejects(
                activityMarkup.parse({
                    '@workflow': {
                        '!name': 'wf',
                    },
                }),
                (err: unknown) => {
                    assert(err instanceof ValidationError);
                    assert.equal(err.message, "Property 'name' cannot be promoted because it's reserved.");
                    return true;
                },
            );
        });
    });

    describe('reserved properties', () => {
        it('should parse and declare reserved property value from markup', async () => {
            const block = (await activityMarkup.parse({
                '@block': {
                    '`custom': 42,
                },
            })) as Block;

            assert.equal((block as any).custom, 42);
            assert.equal((block as any).reservedProperties.has('custom'), true);
        });

        it('should parse reserved property markup from string', async () => {
            const block = (await activityMarkup.parse('{"@block":{"`custom":"hi"}}')) as Block;

            assert.equal((block as any).custom, 'hi');
            assert.equal((block as any).reservedProperties.has('custom'), true);
        });

        it('should fail when activity cannot have reserved properties', async () => {
            await assert.rejects(
                activityMarkup.parse({
                    '@func': {
                        '`v': 5,
                    },
                }),
                (err: unknown) => {
                    assert(err instanceof ActivityMarkupError);
                    assert(/cannot have reserved properties/.test(err.message));
                    return true;
                },
            );
        });

        it('should fail when reserved property is already promoted', async () => {
            await assert.rejects(
                activityMarkup.parse({
                    '@block': {
                        '!v': 1,
                        '`v': 2,
                    },
                }),
                (err: unknown) => {
                    assert(err instanceof ValidationError);
                    assert.equal(err.message, "Property 'v' cannot be reserved because it's promoted.");
                    return true;
                },
            );
        });
    });
});
