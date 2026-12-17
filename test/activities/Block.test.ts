import { ActivityExecutionEngine, Block, Func, activityMarkup } from '../../src/index.js';
import assert from 'assert';

describe('Block', () => {
    it('should handle variables declared programmatically', async () => {
        const block = new Block();
        (block as any).let1 = 1;
        (block as any).let2 = 2;
        (block as any).let3 = 3;

        const f1 = new Func();
        f1.code = function (this: any) {
            return (this.let3 = this.let3 + this.let1 * 2);
        };

        const f2 = new Func();
        f2.code = function (this: any) {
            return (this.let3 = this.let3 + this.let2 * 3);
        };

        const f3 = new Func();
        f3.code = function (this: any) {
            return this.let3 * 4;
        };

        block.args = [f1, f2, f3];

        const engine = new ActivityExecutionEngine(block);
        const result = await engine.invoke();

        assert.equal(result, 44);
    });

    it('should be generated from markup', async () => {
        const block = await activityMarkup.parse({
            '@block': {
                let1: 1,
                let2: {
                    '@func': {
                        code: function () {
                            return 2;
                        },
                    },
                },
                let3: 3,
                args: [
                    {
                        '@func': {
                            code: function (this: any) {
                                return (this.let3 += this.let1 * 2);
                            },
                        },
                    },
                    {
                        '@func': {
                            code: function (this: any) {
                                return (this.let3 += this.let2 * 3);
                            },
                        },
                    },
                    {
                        '@func': {
                            code: function (this: any) {
                                return this.let3 * 4;
                            },
                        },
                    },
                ],
            },
        });

        const engine = new ActivityExecutionEngine(block);
        const result = await engine.invoke();

        assert.equal(result, 44);
    });

    it('should be generated from markup string', async () => {
        const markup = {
            '@block': {
                let1: 1,
                let2: 2,
                let3: 3,
                args: [
                    {
                        '@func': {
                            code: function bubu(this: any) {
                                return (this.let3 = this.let3 + this.let1 * 2);
                            },
                        },
                    },
                    {
                        '@func': {
                            code: function kittyfuck(this: any) {
                                return (this.let3 = this.let3 + this.let2 * 3);
                            },
                        },
                    },
                    {
                        '@func': {
                            code: function (this: any) {
                                return this.let3 * 4;
                            },
                        },
                    },
                ],
            },
        };

        const markupString = activityMarkup.stringify(markup);
        assert.equal(typeof markupString, 'string');

        const block = await activityMarkup.parse(markupString);
        const engine = new ActivityExecutionEngine(block);
        const result = await engine.invoke();

        assert.equal(result, 44);
    });

    it('should complete with undefined when there are no args', async () => {
        const block = new Block();
        block.args = [];

        const engine = new ActivityExecutionEngine(block);
        const result = await engine.invoke();

        assert.equal(result, undefined);
    });
});
