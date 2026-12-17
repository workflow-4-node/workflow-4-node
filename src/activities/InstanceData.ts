import { Activity } from './Activity.js';
import { type CallContext } from './runtime/CallContext.js';

type InstanceDataResult = {
    workflowName: string | null | undefined;
    workflowVersion: number | string | null | undefined;
    instanceId: string;
};

type EngineWithInstance = {
    instance?: {
        id: string;
        workflowName?: string | null;
        workflowVersion?: number | string | null;
    } | null;
};

export class InstanceData extends Activity {
    run(callContext: CallContext, _args: unknown[]): void {
        const engine = callContext.executionContext.engine as EngineWithInstance | undefined;
        const instance = engine?.instance;
        if (instance) {
            const result: InstanceDataResult = {
                workflowName: instance.workflowName,
                workflowVersion: instance.workflowVersion,
                instanceId: instance.id,
            };
            callContext.complete(result);
        } else {
            callContext.complete(null);
        }
    }
}
