import { ProxyBackendObject, proxy, type ProxyBackend } from '../../src/common/proxy.js';

type BackendData = Record<string | symbol, any>;

function createBackend(initial: BackendData = {}) {
    const data: BackendData = { ...initial };
    const backend: ProxyBackend = {
        getKeys: () => Object.keys(data),
        hasKey: (property) => property in data,
        getValue: (property) => data[property],
        setValue: (property, value) => {
            data[property] = value;
        },
        delete: (property) => {
            delete data[property];
        },
    };
    return { backend, data };
}

describe('proxy', () => {
    it('should read and write properties through the backend', () => {
        const { backend, data } = createBackend({ name: 'Gabor' });
        const obj = proxy.create<BackendData>({}, backend);

        expect(obj.name).toBe('Gabor');

        obj.name = 33;
        expect(obj.name).toBe(33);
        expect(data.name).toBe(33);

        obj.foo = 'bar';
        expect(obj.foo).toBe('bar');
        expect(data.foo).toBe('bar');

        expect(obj.missing).toBeUndefined();
    });

    it('should reflect backend changes immediately without update', () => {
        const { backend, data } = createBackend({ name: 'Gabor' });
        const obj = proxy.create<BackendData>({}, backend);

        obj.klow = 'mudz';
        expect(data.klow).toBe('mudz');

        data.klow = 'foo';
        expect(obj.klow).toBe('foo');

        data.added = 42;
        expect(obj.added).toBe(42);
    });

    it('should support has checks and key enumeration', () => {
        const { backend, data } = createBackend({ name: 'Gabor' });
        const obj = proxy.create<BackendData>({}, backend);

        obj.foo = 'bar';
        data.punci = 'je';

        expect('foo' in obj).toBe(true);
        expect('name' in obj).toBe(true);
        expect('missing' in obj).toBe(false);

        expect(Object.keys(obj).sort()).toEqual(['foo', 'name', 'punci']);

        const forInKeys: string[] = [];
        for (const key in obj) {
            if (Object.prototype.hasOwnProperty.call(obj, key)) {
                forInKeys.push(key);
            }
        }
        expect(forInKeys.sort()).toEqual(['foo', 'name', 'punci']);
    });

    it('should delete backend properties', () => {
        const { backend, data } = createBackend({ name: 'Gabor', punci: 'je' });
        const obj = proxy.create<BackendData>({}, backend);

        delete obj.punci;

        expect(data.punci).toBeUndefined();
        expect('punci' in obj).toBe(false);
        expect(obj.punci).toBeUndefined();
        expect(Object.keys(obj)).toEqual(['name']);
    });

    it('should keep target object properties separate from the backend', () => {
        const target = { local: 'own' };
        const { backend, data } = createBackend({ name: 'Gabor' });
        const obj = proxy.create<BackendData>(target, backend);

        expect(obj.local).toBe('own');
        expect(obj.name).toBe('Gabor');

        obj.local = 'changed';
        expect(obj.local).toBe('changed');
        expect(data.local).toBeUndefined();
    });

    it('should work with an isolated default backend', () => {
        const a = proxy.obj();
        const b = proxy.obj();

        a.foo = 'bar';
        expect(a.foo).toBe('bar');
        expect(b.foo).toBeUndefined();
        expect(Object.keys(a)).toEqual(['foo']);

        delete a.foo;
        expect(a.foo).toBeUndefined();
        expect(Object.keys(a)).toEqual([]);
    });

    describe('ProxyBackendObject', () => {
        it('should store, enumerate and delete values', () => {
            const backend = new ProxyBackendObject();

            backend.setValue('a', 1);
            expect(backend.hasKey('a')).toBe(true);
            expect(backend.getValue('a')).toBe(1);
            expect(backend.getKeys()).toEqual(['a']);
            expect(backend.entries()).toEqual([['a', 1]]);

            backend.delete('a');
            expect(backend.hasKey('a')).toBe(false);
            expect(backend.getKeys()).toEqual([]);
        });
    });
});
