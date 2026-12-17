import { EventEmitter } from 'node:events';
import { activityMarkup } from '../activities/runtime/activityMarkup.js';
import type { ActivityExecutionContext } from '../activities/runtime/ActivityExecutionContext.js';
import type { ActivityStateTracker } from '../activities/runtime/ActivityStateTracker.js';
import { Workflow } from '../activities/Workflow.js';
import { ActivityState, WorkflowEvent } from '../common/enums.js';
import { specStrings } from '../common/specStrings.js';
import { w4fLogger } from '../common/w4nLogger.js';
import { LockError } from '../errors/LockError.js';
import { MethodIsNotAccessibleError } from '../errors/MethodIsNotAccessibleError.js';
import { MethodNotFoundError } from '../errors/MethodNotFoundError.js';
import { TimeoutError } from '../errors/TimeoutError.js';
import { TypeError } from '../errors/TypeError.js';
import { WorkflowError } from '../errors/WorkflowError.js';
import { WorkflowNotFoundError } from '../errors/WorkflowNotFoundError.js';
import { KeepLockAlive } from './KeepLockAlive.js';
import { KnownInstaStore, type InstanceHeader } from './KnownInstaStore.js';
import { InstanceIdParser } from './InstanceIdParser.js';
import { WorkflowInstance } from './WorkflowInstance.js';
import { WorkflowPersistenceSocket } from './WorkflowPersistenceSocket.js';
import { WorkflowRegistry, type MethodInfo } from './WorkflowRegistry.js';
import type { LockInfo, WorkflowPersistence } from './WorkflowPersistence.js';
import type { Serializer } from '../serialization/Serializer.js';
import { DefaultSerializer } from '../serialization/DefaultSerializer.js';
import { WakeUp, type WakeUpItem, type WakeUpOptions } from './WakeUp.js';

export type ResolvedWakeUpOptions = {
    interval: number;
    batchSize: number;
};

export type WorkflowHostOptions = {
    enterLockTimeout?: number;
    lockRenewalTimeout?: number;
    alwaysLoadState?: boolean;
    lazyPersistence?: boolean;
    persistence?: WorkflowPersistence | null;
    serializer?: Serializer | null;
    enablePromotions?: boolean;
    wakeUpOptions?: WakeUpOptions | null;
};

export type ResolvedWorkflowHostOptions = {
    enterLockTimeout: number;
    lockRenewalTimeout: number;
    alwaysLoadState: boolean;
    lazyPersistence: boolean;
    persistence: WorkflowPersistence | null;
    serializer: Serializer;
    enablePromotions: boolean;
    wakeUpOptions: ResolvedWakeUpOptions | null;
};

type MethodCallResult = {
    info: MethodInfo;
    id: string;
};

export class WorkflowHost extends EventEmitter {
    constructor(options: WorkflowHostOptions = {}) {
        super();

        this.optionsValue = {
            enterLockTimeout: options.enterLockTimeout ?? 10000,
            lockRenewalTimeout: options.lockRenewalTimeout ?? 5000,
            alwaysLoadState: options.alwaysLoadState ?? false,
            lazyPersistence: options.lazyPersistence ?? true,
            persistence: options.persistence ?? null,
            serializer: options.serializer ?? new DefaultSerializer(),
            enablePromotions: options.enablePromotions ?? false,
            wakeUpOptions:
                options.wakeUpOptions === null
                    ? null
                    : {
                          interval: options.wakeUpOptions?.interval ?? 5000,
                          batchSize: options.wakeUpOptions?.batchSize ?? 10,
                      },
        };

        this.registry = new WorkflowRegistry(this.optionsValue.serializer);
        this.instanceIdParserValue = new InstanceIdParser();
        this.knownRunningInstances = new KnownInstaStore();
        this.persistenceValue = this.optionsValue.persistence
            ? new WorkflowPersistenceSocket(this.optionsValue.persistence, this.optionsValue.enterLockTimeout)
            : null;
    }

    static readonly events = WorkflowEvent;

    private readonly optionsValue: ResolvedWorkflowHostOptions;
    private readonly registry: WorkflowRegistry;
    private readonly hostTrackers: ActivityStateTracker[] = [];
    private readonly instanceIdParserValue: InstanceIdParser;
    private readonly knownRunningInstances: KnownInstaStore;
    private readonly persistenceValue: WorkflowPersistenceSocket | null;
    private initialized = false;
    private wakeUp: WakeUp | null = null;
    private shutdownFlag = false;

    get options(): ResolvedWorkflowHostOptions {
        return this.optionsValue;
    }

    get isInitialized(): boolean {
        return this.initialized;
    }

    get instanceIdParser(): InstanceIdParser {
        return this.instanceIdParserValue;
    }

    get persistence(): WorkflowPersistenceSocket | null {
        return this.persistenceValue;
    }

    get trackers(): readonly ActivityStateTracker[] {
        return this.hostTrackers;
    }

    private get inLockTimeout(): number {
        return this.options.lockRenewalTimeout + Math.max(this.options.lockRenewalTimeout * 0.4, 3000);
    }

    async registerWorkflow(workflow: Workflow | Record<string, unknown> | string, deprecated = false): Promise<string> {
        this.verify();

        let wf: Workflow;
        if (workflow instanceof Workflow) {
            wf = workflow;
        } else if (typeof workflow === 'string' || (typeof workflow === 'object' && workflow !== null)) {
            const parsed = await activityMarkup.parse(workflow);
            if (!(parsed instanceof Workflow)) {
                throw new TypeError('Workflow instance argument expected.');
            }
            wf = parsed;
        } else {
            throw new TypeError('Workflow instance argument expected.');
        }

        const desc = await this.registry.register(wf, deprecated);
        w4fLogger.debug(`Workflow registered. name: ${desc.name}, version: ${desc.version}`);
        return desc.version;
    }

    async registerDeprecatedWorkflow(workflow: Workflow | Record<string, unknown> | string): Promise<string> {
        return await this.registerWorkflow(workflow, true);
    }

    onWorkflowEvent(args: unknown): void {
        this.emit(WorkflowEvent.workflowEvent, args);
    }

    onWarn(error: Error): void {
        this.emit(WorkflowEvent.warn, error);
    }

    onStart(instance: WorkflowInstance, methodName: string, args: unknown): void {
        this.emit(WorkflowEvent.start, {
            instance,
            methodName,
            args,
        });
    }

    onInvoke(instance: WorkflowInstance, methodName: string, args: unknown, _result: unknown, idle: boolean, error: unknown): void {
        this.emit(WorkflowEvent.invoke, {
            instance,
            methodName,
            args,
            idle,
            error,
        });
    }

    onEnd(instance: WorkflowInstance, result: unknown, cancelled: boolean, error?: unknown): void {
        this.emit(WorkflowEvent.end, {
            instance,
            result,
            cancelled,
            error,
        });
    }

    async stop(workflowName: string, instanceId: string): Promise<void> {
        const remove = (id: string): void => {
            const knownInsta = this.getKnownInstance(workflowName, id);
            if (knownInsta) {
                this.deleteWFInstance(knownInsta);
                this.onEnd(knownInsta, undefined, true);
            }
        };

        w4fLogger.debug(`Stopping workflow '${workflowName}' with id: '${instanceId}'.`);

        try {
            if (this.persistence) {
                const lockName = specStrings.hosting.doubleKeys(workflowName, instanceId);
                const lockInfo = await this.persistence.enterLock(lockName, this.inLockTimeout);
                if (!lockInfo) {
                    throw new LockError(`Entering lock '${lockName}' has timed out.`);
                }
                const keepLockAlive = new KeepLockAlive(this.persistence, lockInfo, this.inLockTimeout, this.options.lockRenewalTimeout);
                keepLockAlive.start();
                try {
                    await this.persistence.removeState(workflowName, instanceId, false, 'STOPPED.');
                    remove(instanceId);
                } finally {
                    keepLockAlive.end();
                    await this.persistence.exitLock(lockInfo.id);
                }
            } else {
                remove(instanceId);
            }
        } catch (e) {
            const err = toError(e);
            throw new WorkflowError(
                `Cannot stop instance of workflow '${workflowName}' with id: '${instanceId}' because of an internal error:\n${err.stack ?? err.message}`,
                err,
            );
        }
    }

    async stopDeprecatedVersions(workflowName: string): Promise<number> {
        this.verify();
        w4fLogger.debug(`Stopping outdated versions of workflow '${workflowName}'.`);

        let count = 0;
        const currentVersion = this.registry.getCurrentVersion(workflowName);
        if (currentVersion) {
            const oldVersionHeaders = await this.getRunningInstanceHeadersForOtherVersion(workflowName, currentVersion);
            if (oldVersionHeaders.length) {
                w4fLogger.debug(`There is ${oldVersionHeaders.length} old version running. Stopping them.`);
                for (const header of oldVersionHeaders) {
                    await this.stop(header.workflowName ?? workflowName, header.instanceId);
                    count++;
                }
            }
        }
        return count;
    }

    async invokeMethod(workflowName: string, methodName: string, args?: unknown): Promise<unknown> {
        this.verify();
        w4fLogger.debug(`Invoking method: '${methodName}' of workflow: '${workflowName}' by arguments '${JSON.stringify(args)}'`);

        if (typeof workflowName !== 'string') {
            throw new TypeError("Argument 'workflowName' is not a string.");
        }
        workflowName = workflowName.trim();
        if (typeof methodName !== 'string') {
            throw new TypeError("Argument 'methodName' is not a string.");
        }
        methodName = methodName.trim();

        if (args !== undefined && !Array.isArray(args)) {
            args = [args];
        }

        this.initialize();

        const results: MethodCallResult[] = [];
        for (const info of this.registry.methodInfos(workflowName, methodName)) {
            if (!info.instanceIdPath) {
                continue;
            }
            const tryId = this.instanceIdParser.parse(info.instanceIdPath, args);
            if (tryId !== undefined) {
                results.push({
                    info,
                    id: tryId,
                });
            }
        }

        let instanceId: string | null = null;
        let creatable: MethodInfo | null = null;

        for (const result of results) {
            if (result.info.canCreateInstance && !this.registry.getDesc(workflowName, result.info.version).deprecated) {
                creatable = result.info;
            }
            if (instanceId === null && (await this.checkIfInstanceRunning(workflowName, result.id))) {
                instanceId = result.id;
                break;
            }
        }

        if (instanceId) {
            return await this.invokeMethodOnRunningInstance(instanceId, workflowName, methodName, args);
        } else if (creatable) {
            return await this.createInstanceAndInvokeMethod(creatable.execContext, creatable.version, methodName, args);
        } else {
            throw new MethodNotFoundError(
                "Cannot create or continue workflow '" + workflowName + "' by calling method '" + methodName + "'.",
            );
        }
    }

    /**
     * @internal
     */
    async enterLockForCreatedInstance(insta: WorkflowInstance, lockInfo: LockInfo): Promise<void> {
        const persistence = this.requirePersistence();
        const lockName = specStrings.hosting.doubleKeys(insta.workflowName, insta.id);
        const li = await persistence.enterLock(lockName, this.inLockTimeout);
        if (!li) {
            throw new LockError(`Entering lock '${lockName}' has timed out.`);
        }

        try {
            if (await persistence.isRunning(insta.workflowName, insta.id)) {
                throw new WorkflowError(
                    "Cannot create instance of workflow '" + insta.workflowName + "' by id '" + insta.id + "' because it's already exists.",
                );
            }
            lockInfo.id = li.id;
            lockInfo.name = li.name;
            lockInfo.heldTo = li.heldTo;
        } catch (e) {
            try {
                await persistence.exitLock(li.id);
            } catch (exitE) {
                this.onWarn(toError(exitE));
            }
            throw e;
        }
    }

    addTracker(tracker: ActivityStateTracker): void {
        this.verify();

        if (typeof tracker !== 'object' || tracker === null) {
            throw new TypeError('Argument is not an object.');
        }
        this.hostTrackers.push(tracker);
        this.knownRunningInstances.addTracker(tracker);
    }

    shutdown(): void {
        if (this.shutdownFlag) {
            return;
        }
        if (this.wakeUp) {
            this.wakeUp.stop();
        }
        this.shutdownFlag = true;
        this.removeAllListeners();
    }

    private initialize(): void {
        if (!this.initialized) {
            if (this.options.wakeUpOptions && this.options.wakeUpOptions.interval > 0) {
                this.wakeUp = new WakeUp(this.knownRunningInstances, this.persistence, this.options.wakeUpOptions);
                this.wakeUp.on('continue', (item: WakeUpItem) => {
                    void this.continueWokeUpInstance(item).catch((e: unknown) => {
                        const err = toError(e);
                        this.onWarn(err);
                        item.result.reject(err);
                    });
                });
                this.wakeUp.on('error', (e: unknown) => {
                    this.onWarn(toError(e));
                });
                this.wakeUp.start();
            }

            this.initialized = true;
        }
    }

    private async createInstanceAndInvokeMethod(
        execContext: ActivityExecutionContext,
        workflowVersion: string,
        methodName: string,
        args: unknown,
    ): Promise<unknown> {
        const workflowName = ((execContext.rootActivity as { name?: string | null }).name ?? '').trim();

        if (!this.persistence) {
            const insta = this.createWFInstance();
            const result = await insta.create(execContext, workflowVersion, methodName, args, null);
            this.knownRunningInstances.add(workflowName, insta);
            this.onStart(insta, methodName, args);
            return result;
        }

        const persistence = this.requirePersistence();
        const lockInfo: LockInfo = {
            id: '',
            name: '',
            heldTo: new Date(0),
        };
        const keepLockAlive = new KeepLockAlive(persistence, lockInfo, this.inLockTimeout, this.options.lockRenewalTimeout);
        keepLockAlive.start();
        let lockReleased = false;
        const releaseLock = async (): Promise<void> => {
            if (lockReleased || !lockInfo.id) {
                return;
            }
            lockReleased = true;
            try {
                await persistence.exitLock(lockInfo.id);
            } catch (e) {
                this.onWarn(toError(e));
            }
        };

        try {
            const insta = this.createWFInstance();
            const result = await insta.create(execContext, workflowVersion, methodName, args, lockInfo);

            if (insta.execState === ActivityState.idle) {
                this.knownRunningInstances.add(workflowName, insta);

                let err: Error | null = null;
                try {
                    await persistence.persistState(await insta.getStateToPersist());
                    this.onStart(insta, methodName, args);
                } catch (e) {
                    w4fLogger.error(toError(e), `Cannot persist instance of workflow name: '${workflowName}' instance id '${insta.id}'.`);
                    this.knownRunningInstances.remove(workflowName, insta.id);
                    err = toError(e);
                }
                await releaseLock();
                if (err) {
                    throw err;
                }

                return result;
            } else {
                await releaseLock();
                return result;
            }
        } catch (e) {
            await releaseLock();
            throw e;
        } finally {
            keepLockAlive.end();
        }
    }

    private async invokeMethodOnRunningInstance(
        instanceId: string,
        workflowName: string,
        methodName: string,
        args: unknown,
    ): Promise<unknown> {
        if (!this.persistence) {
            const insta = await this.verifyAndRestoreInstanceState(instanceId, workflowName);
            try {
                const result = await insta.callMethod(methodName, args);
                if (insta.execState === ActivityState.idle) {
                    this.onInvoke(insta, methodName, args, result, true, null);
                    return result;
                } else if (insta.execState === ActivityState.complete) {
                    this.deleteWFInstance(insta);
                    this.onInvoke(insta, methodName, args, result, false, null);
                    this.onEnd(insta, result, false, null);
                    return result;
                } else {
                    throw new WorkflowError(
                        "Instance '" +
                            insta.id +
                            "' is in an invalid state '" +
                            String(insta.execState) +
                            "' after invocation of the method '" +
                            methodName +
                            "'.",
                    );
                }
            } catch (e) {
                this.throwIfRecoverable(e);
                const err = toError(e);
                this.deleteWFInstance(insta);
                this.onInvoke(insta, methodName, args, undefined, false, err);
                this.onEnd(insta, undefined, false, err);
                throw e;
            }
        }

        const persistence = this.requirePersistence();
        const lockName = specStrings.hosting.doubleKeys(workflowName, instanceId);
        let lockInfo: LockInfo | null = null;
        let keepLockAlive: KeepLockAlive | null = null;
        let keepAliveEnded = false;
        let lockReleased = false;

        const endKeepAlive = (): void => {
            if (keepLockAlive && !keepAliveEnded) {
                keepAliveEnded = true;
                keepLockAlive.end();
            }
        };
        const releaseLock = async (): Promise<void> => {
            if (lockReleased) {
                return;
            }
            lockReleased = true;
            try {
                if (lockInfo?.id) {
                    await persistence.exitLock(lockInfo.id);
                }
            } catch (e) {
                this.onWarn(toError(e));
            } finally {
                endKeepAlive();
            }
        };

        try {
            w4fLogger.debug('Locking instance.');
            lockInfo = await persistence.enterLock(lockName, this.inLockTimeout);
            if (!lockInfo) {
                throw new LockError(`Entering lock '${lockName}' has timed out.`);
            }
            w4fLogger.debug(`Locked: ${JSON.stringify(lockInfo)}`);

            keepLockAlive = new KeepLockAlive(persistence, lockInfo, this.inLockTimeout, this.options.lockRenewalTimeout);
            keepLockAlive.start();

            const insta = await this.verifyAndRestoreInstanceState(instanceId, workflowName);

            const endWithError = async (err: Error): Promise<void> => {
                this.deleteWFInstance(insta);
                try {
                    await persistence.removeState(workflowName, insta.id, false, err.message);
                } catch (removeE) {
                    this.onWarn(toError(removeE));
                }
                this.onInvoke(insta, methodName, args, undefined, false, err);
                this.onEnd(insta, undefined, false, err);
            };

            try {
                const persistAndUnlock = async (): Promise<void> => {
                    try {
                        await persistence.persistState(await insta.getStateToPersist());
                    } finally {
                        await releaseLock();
                    }
                };

                const result = await insta.callMethod(methodName, args);
                if (insta.execState === ActivityState.idle) {
                    if (this.options.lazyPersistence) {
                        setImmediate(() => {
                            void persistAndUnlock().then(
                                () => {
                                    this.onInvoke(insta, methodName, args, result, true, null);
                                },
                                (e: unknown) => {
                                    void endWithError(toError(e)).catch((endE: unknown) => {
                                        this.onWarn(toError(endE));
                                    });
                                },
                            );
                        });
                    } else {
                        await persistAndUnlock();
                        this.onInvoke(insta, methodName, args, result, true, null);
                    }

                    return result;
                } else if (insta.execState === ActivityState.complete) {
                    this.deleteWFInstance(insta);
                    this.onInvoke(insta, methodName, args, result, false, null);
                    this.onEnd(insta, result, false, null);
                    try {
                        try {
                            await persistence.removeState(workflowName, insta.id, true);
                        } catch (e) {
                            this.onWarn(toError(e));
                        }
                    } finally {
                        await releaseLock();
                    }
                    return result;
                } else {
                    throw new WorkflowError(
                        "Instance '" +
                            insta.id +
                            "' is in an invalid state '" +
                            String(insta.execState) +
                            "' after invocation of the method '" +
                            methodName +
                            "'.",
                    );
                }
            } catch (e) {
                this.throwIfRecoverable(e);
                const err = toError(e);
                await endWithError(err);
                throw e;
            }
        } catch (e) {
            await releaseLock();
            if (e instanceof TimeoutError || e instanceof LockError) {
                const msg = "Cannot call method of workflow '" + workflowName + "', because '" + methodName + "' is locked.";
                throw new MethodIsNotAccessibleError(msg, toError(e));
            }
            throw e;
        }
    }

    private async verifyAndRestoreInstanceState(instanceId: string, workflowName: string): Promise<WorkflowInstance> {
        let insta: WorkflowInstance | undefined;
        if (this.persistence) {
            const header = await this.persistence.getRunningInstanceIdHeader(workflowName, instanceId);
            if (header) {
                insta = await this.restoreInstanceState(instanceId, workflowName, header.workflowVersion, header.updatedOn);
            }
        } else {
            insta = this.getKnownInstance(workflowName, instanceId);
        }

        if (!insta) {
            throw new WorkflowNotFoundError(
                `Workflow (name: '${workflowName}', id: '${instanceId}') has been deleted since the lock has been taken.`,
            );
        }

        return insta;
    }

    private async restoreInstanceState(
        instanceId: string,
        workflowName: string,
        workflowVersion: string | undefined,
        actualTimestamp?: Date,
    ): Promise<WorkflowInstance> {
        const persistence = this.requirePersistence();

        let insta = this.getKnownInstance(workflowName, instanceId);
        if (!insta) {
            const version = workflowVersion ?? this.registry.getDesc(workflowName).version;
            const wfDesc = this.registry.getDesc(workflowName, version);
            insta = this.createWFInstance();
            insta.setWorkflow(wfDesc.execContext, version, instanceId);
        }

        if (
            insta.updatedOn === null ||
            insta.updatedOn === undefined ||
            actualTimestamp === undefined ||
            insta.updatedOn.getTime() !== actualTimestamp.getTime() ||
            this.options.alwaysLoadState
        ) {
            const state = await persistence.loadState(workflowName, instanceId);
            await insta.restoreState(state);
            return insta;
        }

        return insta;
    }

    private async checkIfInstanceRunning(workflowName: string, instanceId: string): Promise<boolean> {
        if (this.persistence) {
            return await this.persistence.isRunning(workflowName, instanceId);
        }
        return this.knownRunningInstances.exists(workflowName, instanceId);
    }

    private async getRunningInstanceHeadersForOtherVersion(workflowName: string, version: string): Promise<InstanceHeader[]> {
        if (this.persistence) {
            return await this.persistence.getRunningInstanceHeadersForOtherVersion(workflowName, version);
        }
        return this.knownRunningInstances.getRunningInstanceHeadersForOtherVersion(workflowName, version);
    }

    private async continueWokeUpInstance(wakeupable: WakeUpItem): Promise<void> {
        if (this.shutdownFlag) {
            wakeupable.result.resolve();
            return;
        }
        if (!this.persistence) {
            wakeupable.result.reject(new WorkflowError('Handling Delays in host is not supported without persistence.'));
            return;
        }

        try {
            w4fLogger.debug(
                `Invoking DelayTo instanceId: ${wakeupable.instanceId}, workflowName:${wakeupable.workflowName}, methodName: ${wakeupable.activeDelay.methodName}`,
            );
            await this.invokeMethodOnRunningInstance(wakeupable.instanceId, wakeupable.workflowName, wakeupable.activeDelay.methodName, [
                wakeupable.instanceId,
                wakeupable.activeDelay.delayTo,
            ]);
            wakeupable.result.resolve();
        } catch (e) {
            if (e instanceof MethodIsNotAccessibleError || e instanceof WorkflowNotFoundError) {
                w4fLogger.debug("DelayTo's method is not accessible since it got selected for continuation.");
                wakeupable.result.resolve();
                return;
            }
            w4fLogger.error(
                toError(e),
                `DelayTo instanceId: ${wakeupable.instanceId}, workflowName:${wakeupable.workflowName}, methodName: ${wakeupable.activeDelay.methodName} error.`,
            );
            wakeupable.result.reject(toError(e));
        }
    }

    private createWFInstance(): WorkflowInstance {
        const insta = new WorkflowInstance(this);
        insta.on(WorkflowEvent.workflowEvent, (args: unknown) => {
            this.onWorkflowEvent(args);
        });
        return insta;
    }

    private deleteWFInstance(insta: WorkflowInstance): void {
        insta.removeAllListeners();
        this.knownRunningInstances.remove(insta.workflowName, insta.id);
    }

    private getKnownInstance(workflowName: string, instanceId: string): WorkflowInstance | undefined {
        return this.knownRunningInstances.get(workflowName, instanceId) as unknown as WorkflowInstance | undefined;
    }

    private requirePersistence(): WorkflowPersistence {
        if (!this.persistence) {
            throw new WorkflowError('Workflow host has no persistence configured.');
        }
        return this.persistence;
    }

    private throwIfRecoverable(error: unknown): void {
        if (error instanceof MethodIsNotAccessibleError) {
            throw error;
        }
    }

    private verify(): void {
        if (this.shutdownFlag) {
            throw new WorkflowError('Workflow host has been shut down.');
        }
    }
}

function toError(e: unknown): Error {
    return e instanceof Error ? e : new Error(String(e));
}
