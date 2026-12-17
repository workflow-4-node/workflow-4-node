import { randomUUID } from 'node:crypto';
import { specStrings } from '../common/specStrings.js';
import { w4fLogger } from '../common/w4nLogger.js';
import { WorkflowNotFoundError } from '../errors/WorkflowNotFoundError.js';
import type { InstanceHeader, WakeupableItem } from './KnownInstaStore.js';
import type { LockInfo, PersistedState, WorkflowPersistence } from './WorkflowPersistence.js';

type StoredState = Omit<PersistedState, 'state'> & {
    state: string;
};

/**
 * In-memory {@link WorkflowPersistence} implementation for tests and
 * standalone (non-clustered) host usage.
 */
export class MemoryPersistence implements WorkflowPersistence {
    constructor() {
        this.instanceData = new Map<string, StoredState>();
        this.locksById = new Map<string, LockInfo>();
        this.locksByName = new Map<string, LockInfo>();
    }

    private readonly instanceData: Map<string, StoredState>;
    private readonly locksById: Map<string, LockInfo>;
    private readonly locksByName: Map<string, LockInfo>;

    clear(): void {
        this.instanceData.clear();
        this.locksById.clear();
        this.locksByName.clear();
    }

    async enterLock(lockName: string, inLockTimeoutMs: number): Promise<LockInfo | null> {
        w4fLogger.debug(`enterLock(${lockName}, ${inLockTimeoutMs})`);

        const now = new Date();
        const currentLock = this.locksByName.get(lockName);
        if (!currentLock || currentLock.heldTo.getTime() < now.getTime()) {
            const lockInfo: LockInfo = {
                id: randomUUID(),
                name: lockName,
                heldTo: new Date(now.getTime() + inLockTimeoutMs),
            };

            this.locksById.set(lockInfo.id, lockInfo);
            this.locksByName.set(lockInfo.name, lockInfo);

            return lockInfo;
        }

        return null;
    }

    async renewLock(lockId: string, inLockTimeoutMs: number): Promise<void> {
        w4fLogger.debug(`renewLock(${lockId}, ${inLockTimeoutMs})`);

        const currentLock = this.getLockById(lockId);
        currentLock.heldTo = new Date(Date.now() + inLockTimeoutMs);
    }

    async exitLock(lockId: string): Promise<void> {
        w4fLogger.debug(`exitLock(${lockId})`);

        const currentLock = this.getLockById(lockId);
        this.locksById.delete(currentLock.id);
        this.locksByName.delete(currentLock.name);
    }

    async isRunning(workflowName: string, instanceId: string): Promise<boolean> {
        return this.instanceData.has(specStrings.hosting.doubleKeys(workflowName, instanceId));
    }

    async persistState(state: PersistedState): Promise<void> {
        const stored: StoredState = {
            ...state,
            state: JSON.stringify(state.state) ?? '',
        };

        this.instanceData.set(specStrings.hosting.doubleKeys(state.workflowName, state.instanceId), stored);
    }

    async getRunningInstanceIdHeader(workflowName: string, instanceId: string): Promise<InstanceHeader | null> {
        const state = this.instanceData.get(specStrings.hosting.doubleKeys(workflowName, instanceId));
        if (!state) {
            return null;
        }

        return {
            updatedOn: state.updatedOn,
            workflowName: state.workflowName,
            workflowVersion: state.workflowVersion,
            instanceId: state.instanceId,
        };
    }

    async loadState(workflowName: string, instanceId: string): Promise<PersistedState> {
        const stored = this.loadStoredState(workflowName, instanceId);
        return {
            ...stored,
            state: JSON.parse(stored.state) as unknown,
        };
    }

    async removeState(workflowName: string, instanceId: string, _succeeded: boolean, _error?: string): Promise<void> {
        this.instanceData.delete(specStrings.hosting.doubleKeys(workflowName, instanceId));
    }

    async loadPromotedProperties(workflowName: string, instanceId: string): Promise<Record<string, unknown> | null> {
        const state = this.instanceData.get(specStrings.hosting.doubleKeys(workflowName, instanceId));
        return state ? (state.promotedProperties ?? null) : null;
    }

    async getNextWakeupables(count: number): Promise<WakeupableItem[]> {
        const now = new Date();
        const result: WakeupableItem[] = [];

        for (const data of this.instanceData.values()) {
            if (data.activeDelays) {
                for (const ad of data.activeDelays) {
                    if (ad.delayTo <= now) {
                        result.push({
                            instanceId: data.instanceId,
                            workflowName: data.workflowName,
                            updatedOn: data.updatedOn,
                            activeDelay: {
                                methodName: ad.methodName,
                                delayTo: ad.delayTo,
                            },
                        });
                    }
                }
            }
        }

        result.sort((i1, i2) => {
            if (i1.updatedOn && i2.updatedOn) {
                if (i1.updatedOn < i2.updatedOn) {
                    return -1;
                }
                if (i1.updatedOn > i2.updatedOn) {
                    return 1;
                }
            }
            if (i1.activeDelay.delayTo < i2.activeDelay.delayTo) {
                return -1;
            }
            if (i1.activeDelay.delayTo > i2.activeDelay.delayTo) {
                return 1;
            }
            return 0;
        });

        return result.slice(0, count);
    }

    async getRunningInstanceHeadersForOtherVersion(workflowName: string, version: string): Promise<InstanceHeader[]> {
        const result: InstanceHeader[] = [];

        for (const data of this.instanceData.values()) {
            if (data.workflowName === workflowName && data.workflowVersion !== version) {
                result.push({
                    workflowName: data.workflowName,
                    workflowVersion: data.workflowVersion,
                    instanceId: data.instanceId,
                    updatedOn: data.updatedOn,
                });
            }
        }

        return result;
    }

    private getLockById(lockId: string): LockInfo {
        const currentLock = this.locksById.get(lockId);
        if (!currentLock || Date.now() > currentLock.heldTo.getTime()) {
            throw new Error("Lock by id '" + lockId + "' doesn't exists.");
        }
        return currentLock;
    }

    private loadStoredState(workflowName: string, instanceId: string): StoredState {
        const state = this.instanceData.get(specStrings.hosting.doubleKeys(workflowName, instanceId));
        if (!state) {
            throw new WorkflowNotFoundError("Instance data of workflow '" + workflowName + "' by id '" + instanceId + "' is not found.");
        }
        return state;
    }
}
