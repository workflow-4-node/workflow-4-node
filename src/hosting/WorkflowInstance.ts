import { EventEmitter } from 'node:events';
import { ActivityExecutionEngine } from '../activities/runtime/ActivityExecutionEngine.js';
import type { ActivityExecutionContext } from '../activities/runtime/ActivityExecutionContext.js';
import type { ActivityStateEvent } from '../activities/runtime/ActivityExecutionState.js';
import type { ActivityStateTracker } from '../activities/runtime/ActivityStateTracker.js';
import { BeginMethod } from '../activities/BeginMethod.js';
import { EndMethod } from '../activities/EndMethod.js';
import { ActivityState, WorkflowEvent } from '../common/enums.js';
import { specStrings } from '../common/specStrings.js';
import { BookmarkNotFoundError } from '../errors/BookmarkNotFoundError.js';
import { LockError } from '../errors/LockError.js';
import { MethodIsNotAccessibleError } from '../errors/MethodIsNotAccessibleError.js';
import { TimeoutError } from '../errors/TimeoutError.js';
import { TypeError } from '../errors/TypeError.js';
import { WorkflowError } from '../errors/WorkflowError.js';
import type { ActiveDelay, WorkflowInstance as WorkflowInstanceState } from './KnownInstaStore.js';
import type { LockInfo, PersistedState, WorkflowPersistence } from './WorkflowPersistence.js';
import type { WorkflowHost } from './WorkflowHost.js';

type BeginMethodCallback = (methodName: string, instanceIdPath: string | null) => void;
type EndMethodCallback = (methodName: string, instanceIdPath: string | null, result: unknown) => void;
type IdleInstanceIdPathCallback = (methodName: string, instanceIdPath: string) => void;

export class WorkflowInstance extends EventEmitter implements WorkflowInstanceState {
    constructor(host: WorkflowHost) {
        super();
        this.host = host;
    }

    private readonly host: WorkflowHost;
    private engine: ActivityExecutionEngine | null = null;
    private instanceId: string | null = null;
    private createdOnValue: Date | null = null;
    private beginMethodWithCreateInstCallback: BeginMethodCallback | null = null;
    private endMethodCallback: EndMethodCallback | null = null;
    private idleInstanceIdPathCallback: IdleInstanceIdPathCallback | null = null;

    workflowVersion: string | undefined;
    workflowName = '';
    activeDelays: ActiveDelay[] = [];

    get id(): string {
        return this.instanceId as string;
    }

    get version(): string | undefined {
        return this.workflowVersion;
    }

    get createdOn(): Date | null {
        return this.createdOnValue;
    }

    set createdOn(value: Date | null) {
        this.createdOnValue = value;
    }

    get execState(): ActivityState | null {
        return this.engine ? this.engine.execState : null;
    }

    get updatedOn(): Date | null {
        return this.engine ? this.engine.updatedOn : null;
    }

    get persistence(): WorkflowPersistence | null {
        return this.host.persistence;
    }

    async create(
        execContext: ActivityExecutionContext,
        workflowVersion: string,
        methodName: string,
        args: unknown,
        lockInfo: LockInfo | null,
    ): Promise<unknown> {
        this.setWorkflow(execContext, workflowVersion);
        this.resetCallbacksAndState();

        const createState: { reached: boolean; instanceIdPath: string | null } = {
            reached: false,
            instanceIdPath: null,
        };
        this.beginMethodWithCreateInstCallback = (mn, ip) => {
            if (mn === methodName) {
                createState.reached = true;
                createState.instanceIdPath = ip;
            }
        };

        this.createdOn = new Date();

        try {
            const engine = this.requireEngine();
            if (engine.isIdle(await engine.invoke())) {
                if (createState.reached) {
                    this.resetCallbacksAndState();

                    if (createState.instanceIdPath) {
                        const beginInstanceIdPath = createState.instanceIdPath;
                        const parsedId = this.host.instanceIdParser.parse(beginInstanceIdPath, args);
                        if (parsedId === undefined || parsedId === null) {
                            throw new WorkflowError(
                                "Cannot parse BeginMethod's instanceIdPath '" +
                                    beginInstanceIdPath +
                                    "' on arguments of method '" +
                                    methodName +
                                    "'.",
                            );
                        }
                        this.instanceId = parsedId;
                        await this.enterLockForCreatedInstance(lockInfo);
                    }

                    const endState: { reached: boolean; instanceIdPath: string | null; result: unknown } = {
                        reached: false,
                        instanceIdPath: null,
                        result: undefined,
                    };
                    this.endMethodCallback = (mn, ip, r) => {
                        if (mn === methodName) {
                            endState.reached = true;
                            endState.instanceIdPath = ip;
                            endState.result = r;
                        }
                    };

                    const idleMethods: { methodName: string; instanceIdPath: string | null }[] = [];
                    this.idleInstanceIdPathCallback = (mn, ip) => {
                        idleMethods.push({
                            methodName: mn,
                            instanceIdPath: ip,
                        });
                    };

                    await engine.resumeBookmark(specStrings.hosting.createBeginMethodBMName(methodName), ActivityState.complete, args);

                    if (endState.reached) {
                        if (this.instanceId === null) {
                            if (endState.instanceIdPath) {
                                const endInstanceIdPath = endState.instanceIdPath;
                                const parsedId = this.host.instanceIdParser.parse(endInstanceIdPath, endState.result);
                                if (parsedId === undefined || parsedId === null) {
                                    throw new WorkflowError(
                                        "Cannot parse EndMethod's instanceIdPath '" +
                                            endInstanceIdPath +
                                            "' on arguments of method '" +
                                            methodName +
                                            "'.",
                                    );
                                }
                                this.instanceId = parsedId;
                                await this.enterLockForCreatedInstance(lockInfo);
                            } else {
                                throw new WorkflowError(
                                    "BeginMethod or EndMethod of method '" +
                                        methodName +
                                        "' doesn't specify an instanceIdPath property value.",
                                );
                            }
                        }
                    } else {
                        throw new WorkflowError(
                            "Workflow has been completed or gone to idle without reaching an EndMethod activity of method '" +
                                methodName +
                                "'.",
                        );
                    }

                    if (this.execState === ActivityState.idle) {
                        if (idleMethods.length === 0) {
                            throw new WorkflowError(
                                'Workflow has gone to idle, but there is no active BeginMethod activities to wait for.',
                            );
                        }
                    } else {
                        if (idleMethods.length !== 0) {
                            throw new WorkflowError('Workflow has completed, but there is active BeginMethod activities to wait for.');
                        }
                    }

                    return endState.result;
                } else {
                    throw new WorkflowError(
                        "Workflow has gone to idle without reaching an instance creator BeginMethod activity of method '" +
                            methodName +
                            "'.",
                    );
                }
            } else {
                throw new WorkflowError('Workflow has been completed without reaching an instance creator BeginMethod activity.');
            }
        } catch (e) {
            if (e instanceof TimeoutError || e instanceof LockError) {
                throw new MethodIsNotAccessibleError(
                    "Cannot create instance of workflow '" + this.workflowName + "', because '" + methodName + "' is locked.",
                    e instanceof Error ? e : undefined,
                );
            }
            if (e instanceof BookmarkNotFoundError) {
                throw new MethodIsNotAccessibleError(
                    "Cannot create instance of workflow '" +
                        this.workflowName +
                        "', because bookmark of '" +
                        methodName +
                        "' doesn't exist.",
                    e,
                );
            }
            throw e;
        } finally {
            this.resetCallbacks();
        }
    }

    setWorkflow(execContext: ActivityExecutionContext, workflowVersion: string, instanceId?: string): void {
        if (!execContext || typeof execContext !== 'object' || !('rootActivity' in execContext)) {
            throw new TypeError('Workflow argument expected.');
        }
        if (typeof workflowVersion !== 'string' || !workflowVersion) {
            throw new TypeError('Workflow version expected.');
        }

        this.workflowVersion = workflowVersion;
        const rootActivity = execContext.rootActivity;
        this.workflowName = ((rootActivity as { name?: string | null }).name ?? '').trim();

        const engine = new ActivityExecutionEngine(rootActivity, this);
        this.engine = engine;
        engine.on(WorkflowEvent.workflowEvent, (args: unknown) => {
            const arr = Array.isArray(args) ? args : [args];
            this.emit(WorkflowEvent.workflowEvent, [this.id, ...arr]);
        });

        this.addMyTrackers();
        if (instanceId !== undefined) {
            this.instanceId = instanceId;
        }
        this.copyParsFromHost();
    }

    async callMethod(methodName: string, args: unknown): Promise<unknown> {
        this.resetCallbacksAndState(methodName);

        let endMethodReached = false;
        let result: unknown = null;
        this.endMethodCallback = (mn, _ip, r) => {
            if (mn === methodName) {
                endMethodReached = true;
                result = r;
            }
        };

        const idleMethods: { methodName: string; instanceIdPath: string | null }[] = [];
        this.idleInstanceIdPathCallback = (mn, ip) => {
            idleMethods.push({
                methodName: mn,
                instanceIdPath: ip,
            });
        };

        try {
            await this.requireEngine().resumeBookmark(
                specStrings.hosting.createBeginMethodBMName(methodName),
                ActivityState.complete,
                args,
            );

            if (!endMethodReached) {
                throw new WorkflowError(
                    "Workflow has been completed or gone to idle without reaching an EndMethod activity of method name '" +
                        methodName +
                        "'.",
                );
            }

            if (this.execState === ActivityState.idle) {
                if (idleMethods.length === 0) {
                    throw new WorkflowError('Workflow has gone to idle, but there is no active BeginMethod activities to wait for.');
                }
            } else {
                if (idleMethods.length !== 0) {
                    throw new WorkflowError('Workflow has completed, but there is active BeginMethod activities to wait for.');
                }
            }

            return result;
        } catch (e) {
            if (e instanceof BookmarkNotFoundError) {
                throw new MethodIsNotAccessibleError(
                    "Cannot call method '" + methodName + "' of workflow '" + this.workflowName + "', because its bookmark doesn't exist.",
                    e,
                );
            }
            throw e;
        } finally {
            this.resetCallbacks();
        }
    }

    async getStateToPersist(): Promise<PersistedState> {
        const engine = this.requireEngine();
        const sp = await engine.getStateAndPromotions(this.host.options.serializer, this.host.options.enablePromotions);
        return {
            instanceId: this.id,
            createdOn: this.createdOn ?? new Date(),
            workflowName: this.workflowName,
            workflowVersion: this.workflowVersion ?? '',
            updatedOn: this.updatedOn ?? new Date(),
            state: sp.state,
            promotedProperties: sp.promotedProperties,
            activeDelays: this.activeDelays,
        };
    }

    async restoreState(json: PersistedState): Promise<void> {
        if (typeof json !== 'object' || json === null) {
            throw new TypeError("Argument 'json' is not an object.");
        }
        if (json.instanceId !== this.id) {
            throw new Error(
                "State instanceId property value of '" + json.instanceId + "' is different than the current instance id '" + this.id + "'.",
            );
        }
        if (json.workflowName !== this.workflowName) {
            throw new Error(
                "State workflowName property value of '" +
                    json.workflowName +
                    "' is different than the current Workflow name '" +
                    this.workflowName +
                    "'.",
            );
        }
        if (json.workflowVersion !== this.workflowVersion) {
            throw new Error(
                "State workflowVersion property value of '" +
                    json.workflowVersion +
                    "' is different than the current Workflow version '" +
                    this.workflowVersion +
                    "'.",
            );
        }
        if (!(json.createdOn instanceof Date)) {
            throw new Error("State createdOn property value of '" + String(json.createdOn) + "' is not a Date.");
        }

        this.createdOn = json.createdOn;
        this.activeDelays = (json.activeDelays ?? []).map((ad) => ({
            methodName: ad.methodName,
            delayTo: ad.delayTo instanceof Date ? ad.delayTo : new Date(ad.delayTo as unknown as string),
        }));

        await this.requireEngine().setState(this.host.options.serializer, json.state as string);
    }

    addTracker(tracker: ActivityStateTracker): void {
        this.requireEngine().addTracker(tracker);
    }

    private requireEngine(): ActivityExecutionEngine {
        if (!this.engine) {
            throw new WorkflowError('Workflow instance has no engine.');
        }
        return this.engine;
    }

    private async enterLockForCreatedInstance(lockInfo: LockInfo | null): Promise<void> {
        if (lockInfo) {
            await this.host.enterLockForCreatedInstance(this, lockInfo);
        }
    }

    private copyParsFromHost(): void {
        for (const tracker of this.host.trackers) {
            this.requireEngine().addTracker(tracker);
        }
    }

    private addMyTrackers(): void {
        this.addBeginMethodWithCreateInstHelperTracker();
        this.addEndMethodHelperTracker();
        this.addIdleInstanceIdPathTracker();
    }

    private resetCallbacks(): void {
        this.beginMethodWithCreateInstCallback = null;
        this.endMethodCallback = null;
        this.idleInstanceIdPathCallback = null;
    }

    private resetCallbacksAndState(methodName?: string): void {
        this.resetCallbacks();
        if (typeof methodName === 'string') {
            this.activeDelays = this.activeDelays.filter((elem) => elem.methodName !== methodName);
        } else {
            this.activeDelays = [];
        }
    }

    private addBeginMethodWithCreateInstHelperTracker(): void {
        const tracker: ActivityStateTracker = {
            activityStateFilter: (args: ActivityStateEvent) => {
                const scope = args.scope as Record<string, any> | undefined;
                return (
                    !!this.beginMethodWithCreateInstCallback &&
                    scope?.$activity instanceof BeginMethod &&
                    scope.canCreateInstance &&
                    typeof scope.methodName === 'string' &&
                    (!scope.instanceIdPath || typeof scope.instanceIdPath === 'string') &&
                    args.reason === ActivityState.idle
                );
            },
            activityStateChanged: (args: ActivityStateEvent) => {
                const scope = args.scope as Record<string, any>;
                const methodName = (scope.methodName as string).trim();
                const instanceIdPath = scope.instanceIdPath ? (scope.instanceIdPath as string).trim() : null;
                this.beginMethodWithCreateInstCallback?.(methodName, instanceIdPath);
            },
        };
        this.requireEngine().addTracker(tracker);
    }

    private addEndMethodHelperTracker(): void {
        const tracker: ActivityStateTracker = {
            activityStateFilter: (args: ActivityStateEvent) => {
                const scope = args.scope as Record<string, any> | undefined;
                return (
                    !!this.endMethodCallback &&
                    scope?.$activity instanceof EndMethod &&
                    typeof scope.methodName === 'string' &&
                    (!scope.instanceIdPath || typeof scope.instanceIdPath === 'string') &&
                    args.reason === ActivityState.complete
                );
            },
            activityStateChanged: (args: ActivityStateEvent) => {
                const scope = args.scope as Record<string, any>;
                const methodName = (scope.methodName as string).trim();
                const instanceIdPath = scope.instanceIdPath ? (scope.instanceIdPath as string).trim() : null;
                this.endMethodCallback?.(methodName, instanceIdPath, args.result);
            },
        };
        this.requireEngine().addTracker(tracker);
    }

    private addIdleInstanceIdPathTracker(): void {
        const tracker: ActivityStateTracker = {
            activityStateFilter: (args: ActivityStateEvent) => {
                const scope = args.scope as Record<string, any> | undefined;
                return (
                    !!this.idleInstanceIdPathCallback &&
                    scope?.$activity instanceof BeginMethod &&
                    typeof scope.methodName === 'string' &&
                    typeof scope.instanceIdPath === 'string' &&
                    args.reason === ActivityState.idle
                );
            },
            activityStateChanged: (args: ActivityStateEvent) => {
                const scope = args.scope as Record<string, any>;
                const methodName = (scope.methodName as string).trim();
                const instanceIdPath = (scope.instanceIdPath as string).trim();
                this.idleInstanceIdPathCallback?.(methodName, instanceIdPath);

                if (specStrings.hosting.isDelayToMethodName(methodName)) {
                    this.activeDelays = this.activeDelays.filter((ad) => ad.methodName !== methodName);
                    this.activeDelays.push({
                        methodName,
                        delayTo: scope.delayTo as Date,
                    });
                }
            },
        };
        this.requireEngine().addTracker(tracker);
    }
}
