import assert from 'node:assert';
import { Declarator, ValidationError } from '../../src/index.js';
import type { CallContext } from '../../src/activities/runtime/CallContext.js';

class TestDeclarator extends Declarator {
    varsDeclared(_callContext: CallContext, _args: unknown[]): void {
        // no-op
    }

    promote(name: string, value?: unknown): void {
        this.declarePromotedProperty(name, value);
    }

    reserve(name: string, value?: unknown): void {
        this.declareReservedProperty(name, value);
    }

    promotedNames(): string[] {
        return [...this.promotedProperties.values()];
    }

    reservedNames(): string[] {
        return [...this.reservedProperties.values()];
    }
}

describe('Declarator', () => {
    describe('declarePromotedProperty', () => {
        it('should add the property name and set its value', () => {
            const declarator = new TestDeclarator();
            declarator.promote('v', 5);

            assert.deepEqual(declarator.promotedNames(), ['v']);
            assert.equal((declarator as any).v, 5);
        });

        it('should add the property name without setting a value when value is undefined', () => {
            const declarator = new TestDeclarator();
            declarator.promote('v');

            assert.deepEqual(declarator.promotedNames(), ['v']);
            assert.equal((declarator as any).v, undefined);
        });

        it('should be idempotent when declaring an already promoted property', () => {
            const declarator = new TestDeclarator();
            declarator.promote('v', 1);
            declarator.promote('v', 2);

            assert.deepEqual(declarator.promotedNames(), ['v']);
            assert.equal((declarator as any).v, 2);
        });

        it('should throw ValidationError when the property is already reserved', () => {
            const declarator = new TestDeclarator();
            declarator.reserve('v', 1);

            assert.throws(
                () => declarator.promote('v', 2),
                (err: unknown) => {
                    assert(err instanceof ValidationError);
                    assert.equal(err.message, "Property 'v' cannot be promoted because it's reserved.");
                    return true;
                },
            );
            assert.deepEqual(declarator.promotedNames(), []);
            assert.equal((declarator as any).v, 1);
        });
    });

    describe('declareReservedProperty', () => {
        it('should add the property name and set its value', () => {
            const declarator = new TestDeclarator();
            declarator.reserve('v', 5);

            assert.deepEqual(declarator.reservedNames(), ['v']);
            assert.equal((declarator as any).v, 5);
        });

        it('should add the property name without setting a value when value is undefined', () => {
            const declarator = new TestDeclarator();
            declarator.reserve('v');

            assert.deepEqual(declarator.reservedNames(), ['v']);
            assert.equal((declarator as any).v, undefined);
        });

        it('should throw ValidationError when the property is already promoted', () => {
            const declarator = new TestDeclarator();
            declarator.promote('v', 1);

            assert.throws(
                () => declarator.reserve('v', 2),
                (err: unknown) => {
                    assert(err instanceof ValidationError);
                    assert.equal(err.message, "Property 'v' cannot be reserved because it's promoted.");
                    return true;
                },
            );
            assert.deepEqual(declarator.reservedNames(), []);
            assert.equal((declarator as any).v, 1);
        });
    });
});
