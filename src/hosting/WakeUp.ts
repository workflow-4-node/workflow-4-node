import { EventEmitter } from 'node:events';
import { w4fLogger } from '../common/w4nLogger.js';
import type { KnownInstaStore, WakeupableItem } from './KnownInstaStore.js';
import type { WorkflowPersistence } from './WorkflowPersistence.js';

export type WakeUpOptions = {
    interval?: number;
    batchSize?: number;
};

export type WakeUpResult = {
    resolve: () => void;
    reject: (error: Error) => void;
};

export type WakeUpItem = WakeupableItem & {
    result: WakeUpResult;
};

export class WakeUp extends EventEmitter {
    constructor(knownInstaStore: KnownInstaStore, persistence: WorkflowPersistence | null, options: WakeUpOptions = {}) {
        super();

        this.knownInstaStore = knownInstaStore;
        this.persistence = persistence;
        this.options = options;
        this.batchSize = options.batchSize || 10;
    }

    private readonly knownInstaStore: KnownInstaStore;
    private readonly persistence: WorkflowPersistence | null;
    private readonly options: WakeUpOptions;
    private readonly batchSize: number;
    private working = false;
    private started = false;
    private timeout: ReturnType<typeof setTimeout> | null = null;

    start(): void {
        if (this.started) {
            return;
        }
        this.started = true;
        this.scheduleNext();
    }

    stop(): void {
        if (!this.started) {
            return;
        }
        this.started = false;
        if (this.timeout !== null) {
            clearTimeout(this.timeout);
            this.timeout = null;
        }
    }

    private scheduleNext(): void {
        this.timeout = setTimeout(() => {
            this.timeout = null;
            void this.step();
        }, this.options.interval || 5000);
    }

    private async step(): Promise<void> {
        if (this.working) {
            w4fLogger.debug('Skipping current wake up step because work is in progress.');
            return;
        }

        this.working = true;
        try {
            const wakeupables = await this.getNextWakeupables();
            if (wakeupables && wakeupables.length) {
                w4fLogger.debug(`${wakeupables.length} selected to wake up.`);
                const tasks = wakeupables.slice(0, this.batchSize).map(async (wakeupable) => await this.wakeUp(wakeupable));
                const results = await Promise.allSettled(tasks);
                for (const result of results) {
                    if (result.status === 'rejected') {
                        throw result.reason;
                    }
                }
            }
        } catch (e) {
            this.emit('error', e instanceof Error ? e : new Error(String(e)));
        } finally {
            this.working = false;
            if (this.started) {
                this.scheduleNext();
            }
        }
    }

    private async wakeUp(wakeupable: WakeupableItem): Promise<void> {
        let resolve!: () => void;
        let reject!: (error: Error) => void;
        const promise = new Promise<void>((res, rej) => {
            resolve = res;
            reject = rej;
        });

        const item = wakeupable as WakeUpItem;
        item.result = { resolve, reject };

        this.emit('continue', item);

        try {
            await promise;
        } catch (e) {
            this.emit('error', e instanceof Error ? e : new Error(String(e)));
        }
    }

    private async getNextWakeupables(): Promise<WakeupableItem[]> {
        if (this.persistence) {
            return await this.persistence.getNextWakeupables(this.batchSize * 1.5);
        }
        return this.knownInstaStore.getNextWakeupables(this.batchSize * 1.5);
    }
}
