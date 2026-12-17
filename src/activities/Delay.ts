import { CustomActivity } from './CustomActivity.js';
import { type ActivityExecutionContext } from './runtime/ActivityExecutionContext.js';
import { type Activity } from './Activity.js';

export class Delay extends CustomActivity {
    ms: unknown = null;

    protected async createImplementation(_execContext: ActivityExecutionContext): Promise<Activity | Record<string, unknown>> {
        return {
            '@delayTo': {
                to: '= new Date(new Date().getTime() + (this.$parent.ms || 0))',
            },
        };
    }
}
