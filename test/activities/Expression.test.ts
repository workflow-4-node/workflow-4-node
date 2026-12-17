import { ActivityExecutionEngine, ActivityRuntimeError, Block, Expression, activityMarkup } from '../../src/index.js';
import assert from 'assert';

describe('Expression', () => {
    it('should multiply two numbers', async () => {
        const expr = new Expression('this.v * this.v');
        const block = new Block();
        (block as any).v = 2;
        block.args = [expr];

        const engine = new ActivityExecutionEngine(block);
        const result = await engine.invoke();

        assert.equal(result, 4);
    });

    it('should work from markup', async () => {
        const block = await activityMarkup.parse({
            '@block': {
                v: 2,
                args: ['= this.v * this.v'],
            },
        });

        const engine = new ActivityExecutionEngine(block);
        const result = await engine.invoke();

        assert.equal(result, 4);
    });

    it('should access $parent', async () => {
        const block = await activityMarkup.parse({
            '@block': {
                v: 2,
                args: [
                    {
                        '@func': {
                            args: ['= this.v', '= this.$parent.v'],
                            code: function (a: number, b: number) {
                                return a + b;
                            },
                        },
                    },
                ],
            },
        });

        const engine = new ActivityExecutionEngine(block);
        const result = await engine.invoke();

        assert.equal(result, 4);
    });

    it('should evaluate es-toolkit expression', async () => {
        const block = await activityMarkup.parse({
            '@block': {
                id: 'me',
                v: 2.11,
                args: [
                    {
                        '@func': {
                            args: ['= this.v', '= this.$parent.v', '= _.round(this.me.v)'],
                            code: function (a: number, b: number, c: number) {
                                return a + b + c;
                            },
                        },
                    },
                ],
            },
        });

        const engine = new ActivityExecutionEngine(block);
        const result = await engine.invoke();

        assert.equal(result, 2.11 + 2.11 + 2);
    });

    it('should complete with null when expr is not set', async () => {
        const block = new Block();
        block.args = [new Expression()];

        const engine = new ActivityExecutionEngine(block);
        const result = await engine.invoke();

        assert.equal(result, null);
    });

    it('should propagate evaluation errors', async () => {
        const block = new Block();
        (block as any).obj = undefined;
        block.args = [new Expression('this.obj.missing')];

        const engine = new ActivityExecutionEngine(block);
        await assert.rejects(engine.invoke(), (err: unknown) => {
            assert(err instanceof Error);
            return true;
        });
    });

    it('should fail when referencing itself without a parent', async () => {
        const engine = new ActivityExecutionEngine(new Expression('this.$activity'));
        await assert.rejects(engine.invoke(), (err: unknown) => {
            assert(err instanceof ActivityRuntimeError);
            assert.match(err.message, /reference itself/);
            return true;
        });
    });
});
