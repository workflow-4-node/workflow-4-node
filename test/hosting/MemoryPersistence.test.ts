import { MemoryPersistence } from '../../src/index.js';
import type { PersistedState } from '../../src/index.js';

function createState(overrides: Partial<PersistedState> = {}): PersistedState {
    return {
        instanceId: 'inst1',
        createdOn: new Date(2024, 0, 1),
        workflowName: 'wf1',
        workflowVersion: 'v1',
        updatedOn: new Date(2024, 0, 2),
        state: { activityStates: [], bookmarks: [], scope: [] },
        ...overrides,
    };
}

describe('MemoryPersistence', () => {
    describe('loadPromotedProperties', () => {
        it('should return null for an unknown instance', async () => {
            const persistence = new MemoryPersistence();
            expect(await persistence.loadPromotedProperties('wf1', 'inst1')).toBeNull();
        });

        it('should return null when persisted state has no promoted properties', async () => {
            const persistence = new MemoryPersistence();
            await persistence.persistState(createState());
            expect(await persistence.loadPromotedProperties('wf1', 'inst1')).toBeNull();
        });

        it('should return promoted properties after persistState', async () => {
            const persistence = new MemoryPersistence();
            await persistence.persistState(createState({ promotedProperties: { v: 25, x: 666 } }));

            const promoted = await persistence.loadPromotedProperties('wf1', 'inst1');

            expect(promoted).toEqual({ v: 25, x: 666 });
        });

        it('should keep promoted properties per workflow and instance', async () => {
            const persistence = new MemoryPersistence();
            await persistence.persistState(createState({ instanceId: 'inst1', promotedProperties: { v: 1 } }));
            await persistence.persistState(createState({ instanceId: 'inst2', promotedProperties: { v: 2 } }));
            await persistence.persistState(createState({ workflowName: 'wf2', instanceId: 'inst1', promotedProperties: { v: 3 } }));

            expect(await persistence.loadPromotedProperties('wf1', 'inst1')).toEqual({ v: 1 });
            expect(await persistence.loadPromotedProperties('wf1', 'inst2')).toEqual({ v: 2 });
            expect(await persistence.loadPromotedProperties('wf2', 'inst1')).toEqual({ v: 3 });
        });

        it('should return updated promoted properties after re-persisting', async () => {
            const persistence = new MemoryPersistence();
            await persistence.persistState(createState({ promotedProperties: { i: 1 } }));
            await persistence.persistState(createState({ promotedProperties: { i: 2 } }));

            expect(await persistence.loadPromotedProperties('wf1', 'inst1')).toEqual({ i: 2 });
        });

        it('should return null after removeState', async () => {
            const persistence = new MemoryPersistence();
            await persistence.persistState(createState({ promotedProperties: { v: 1 } }));

            await persistence.removeState('wf1', 'inst1', false, 'STOPPED.');

            expect(await persistence.loadPromotedProperties('wf1', 'inst1')).toBeNull();
        });

        it('should return null after clear', async () => {
            const persistence = new MemoryPersistence();
            await persistence.persistState(createState({ promotedProperties: { v: 1 } }));

            persistence.clear();

            expect(await persistence.loadPromotedProperties('wf1', 'inst1')).toBeNull();
        });
    });

    describe('loadState', () => {
        it('should round-trip promoted properties through loadState', async () => {
            const persistence = new MemoryPersistence();
            await persistence.persistState(createState({ promotedProperties: { v: 25 } }));

            const state = await persistence.loadState('wf1', 'inst1');

            expect(state.promotedProperties).toEqual({ v: 25 });
        });
    });
});
