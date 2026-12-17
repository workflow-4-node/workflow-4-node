import { ActivityState } from '../../../src/common/enums.js';
import { Activity } from '../../../src/activities/Activity.js';
import { type CallContext } from '../../../src/activities/runtime/CallContext.js';

export class Adder extends Activity {
    run(callContext: CallContext, args: unknown[]) {
        callContext.schedule(args, 'argsGot');
    }

    argsGot(callContext: CallContext, reason: ActivityState, result: unknown) {
        if (reason !== ActivityState.complete) {
            callContext.end(reason, result);
            return;
        }

        let sum = 0;
        if (Array.isArray(result)) {
            for (const item of result) {
                if (typeof item === 'number') {
                    sum += item;
                } else if (Array.isArray(item)) {
                    for (const nested of item) {
                        if (typeof nested === 'number') {
                            sum += nested;
                        }
                    }
                }
            }
        }

        callContext.complete(sum);
    }
}
