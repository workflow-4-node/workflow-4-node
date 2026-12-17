import { ActivityExecutionEngine, ActivityMarkupError, activityMarkup } from '../../../src/index.js';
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
});
