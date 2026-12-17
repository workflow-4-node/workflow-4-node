import { ActivityExecutionEngine, activityMarkup } from '../../src/index.js';
import assert from 'assert';

describe('InstanceData', () => {
    it('should return null when the engine has no instance', async () => {
        const engine = new ActivityExecutionEngine({
            '@instanceData': {},
        });

        const result = await engine.invoke();
        assert.equal(result, null);
    });

    it('should return workflow and instance information from the engine instance', async () => {
        const engine = new ActivityExecutionEngine(await activityMarkup.parse({ '@instanceData': {} }), {
            id: '42',
            workflowName: 'myWorkflow',
            workflowVersion: '1.0.0',
        });

        const result = await engine.invoke();
        assert.deepEqual(result, {
            workflowName: 'myWorkflow',
            workflowVersion: '1.0.0',
            instanceId: '42',
        });
    });
});
