import { specStrings } from '../common/specStrings.js';
import { CustomActivity } from './CustomActivity.js';
import { type Activity } from './Activity.js';
import { type ActivityExecutionContext } from './runtime/ActivityExecutionContext.js';
import { type CallContext } from './runtime/CallContext.js';

export class DelayTo extends CustomActivity {
    to: unknown = null;
    _inHost = false;

    run(callContext: CallContext, args: unknown[]): void {
        const engine = callContext.executionContext.engine as { instance?: unknown } | undefined;
        (this as { _inHost: boolean })._inHost = !!engine?.instance;
        super.run(callContext, args);
    }

    protected async createImplementation(_execContext: ActivityExecutionContext): Promise<Activity | Record<string, unknown>> {
        const methodName = specStrings.hosting.createDelayToMethodName(this.instanceId);
        return {
            '@block': {
                inHost: '= this.$parent._inHost',
                delayTo: '= this.$parent.to',
                args: {
                    '@if': {
                        condition: '= this.inHost',
                        then: {
                            '@block': {
                                v: null,
                                done: false,
                                args: [
                                    {
                                        '@if': {
                                            condition: '= _.isDate(this.delayTo)',
                                            then: [
                                                {
                                                    '@while': {
                                                        condition: '= !this.done',
                                                        args: [
                                                            {
                                                                '@beginMethod': {
                                                                    methodName,
                                                                    instanceIdPath: '[0]',
                                                                    '@to': 'v',
                                                                },
                                                            },
                                                            {
                                                                '@if': {
                                                                    condition: '= this.v[1].getTime() === this.delayTo.getTime()',
                                                                    then: {
                                                                        '@assign': {
                                                                            to: 'done',
                                                                            value: true,
                                                                        },
                                                                    },
                                                                },
                                                            },
                                                            {
                                                                '@endMethod': {
                                                                    methodName,
                                                                },
                                                            },
                                                        ],
                                                    },
                                                },
                                            ],
                                        },
                                    },
                                ],
                            },
                        },
                        else: async function (this: any) {
                            if (this.delayTo instanceof Date) {
                                let ms = this.delayTo.getTime() - new Date().getTime();
                                if (ms < 0) {
                                    ms = 0;
                                }
                                if (ms) {
                                    return new Promise<void>((resolve) => setTimeout(resolve, ms));
                                }
                            }
                        },
                    },
                },
            },
        };
    }
}
