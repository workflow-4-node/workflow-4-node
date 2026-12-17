import { ActivityState } from '../common/enums.js';
import { DelayTo } from './DelayTo.js';
import { WithBody } from './WithBody.js';
import { type CallContext } from './runtime/CallContext.js';

export type RepeatIntervalType = 'secondly' | 'minutely' | 'hourly' | 'daily' | 'weekly';

export class Repeat extends WithBody {
    static readonly intervalTypes = {
        secondly: 'secondly',
        minutely: 'minutely',
        hourly: 'hourly',
        daily: 'daily',
        weekly: 'weekly',
    } as const;

    startOn: unknown = null;
    intervalType: unknown = null;
    intervalValue: unknown = null;
    nextPropName = 'next';

    _delayTo: DelayTo | null = null;
    _next: Date | null = null;
    _intervalType: RepeatIntervalType = Repeat.intervalTypes.daily;
    _intervalValue = 1;

    async initializeStructure(): Promise<void> {
        await super.initializeStructure();
        this._delayTo = new DelayTo();
    }

    run(callContext: CallContext, _args: unknown[]): void {
        callContext.schedule([this.startOn, this.intervalType, this.intervalValue], 'initialValuesGot');
    }

    initialValuesGot(callContext: CallContext, reason: ActivityState, result: unknown): void {
        if (reason !== ActivityState.complete) {
            callContext.end(reason, result);
            return;
        }

        const values = Array.isArray(result) ? result : [result];
        const now = new Date();
        const startOn = (values[0] || new Date(now.getFullYear(), now.getMonth(), now.getDate())) as Date;
        this._intervalType = (values[1] || Repeat.intervalTypes.daily) as RepeatIntervalType;
        this._intervalValue = (values[2] || 1) as number;
        this._next = startOn;
        this.scheduleDelay(callContext, startOn);
    }

    delayCompleted(callContext: CallContext, reason: ActivityState, result: unknown): void {
        if (reason !== ActivityState.complete) {
            callContext.end(reason, result);
            return;
        }
        this.runBody(callContext);
    }

    bodyCompleted(callContext: CallContext, reason: ActivityState, result: unknown): void {
        if (reason !== ActivityState.complete) {
            callContext.end(reason, result);
            return;
        }

        const now = new Date();
        const previous = this._next ?? now;
        const next = this.calculateNext(previous, now);
        this._next = next;
        this.scheduleDelay(callContext, next);
    }

    private scheduleDelay(callContext: CallContext, next: Date): void {
        const delayTo = this._delayTo;
        if (!delayTo) {
            throw new Error('Repeat activity has not been initialized.');
        }
        delayTo.to = next;
        callContext.schedule(delayTo, 'delayCompleted');
    }

    private calculateNext(previous: Date, now: Date): Date {
        const intervalType = this._intervalType;
        const intervalValue = this._intervalValue;
        const next = addInterval(previous, intervalType, intervalValue);
        if (next.getTime() > now.getTime()) {
            return next;
        }

        const distanceSeconds = (now.getTime() - next.getTime()) / 1000.0;
        const intervalSeconds = intervalToSeconds(intervalType, intervalValue);
        const remainder = distanceSeconds % intervalSeconds;
        const toAdd = intervalSeconds - remainder;
        return new Date(now.getTime() + toAdd * 1000);
    }
}

function addInterval(date: Date, intervalType: RepeatIntervalType, value: number): Date {
    switch (intervalType) {
        case 'secondly':
            return new Date(date.getTime() + value * 1000);
        case 'minutely':
            return new Date(date.getTime() + value * 60 * 1000);
        case 'hourly':
            return new Date(date.getTime() + value * 60 * 60 * 1000);
        case 'weekly':
            return new Date(date.getTime() + value * 7 * 24 * 60 * 60 * 1000);
        default:
            return new Date(date.getTime() + value * 24 * 60 * 60 * 1000);
    }
}

function intervalToSeconds(intervalType: RepeatIntervalType, value: number): number {
    switch (intervalType) {
        case 'secondly':
            return value;
        case 'minutely':
            return value * 60;
        case 'hourly':
            return value * 60 * 60;
        case 'weekly':
            return value * 7 * 24 * 60 * 60;
        default:
            return value * 24 * 60 * 60;
    }
}
