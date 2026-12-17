import { describeHostConfig, hostingTestCommon, type TestHostConfig } from './hostingTestCommon.js';

const allConfigs: TestHostConfig[] = [
    {
        persistence: false,
        lazyPersistence: false,
        serializer: false,
        alwaysLoadState: false,
    },
    {
        persistence: true,
        lazyPersistence: false,
        serializer: false,
        alwaysLoadState: false,
    },
    {
        persistence: true,
        lazyPersistence: true,
        serializer: false,
        alwaysLoadState: false,
    },
    {
        persistence: true,
        lazyPersistence: false,
        serializer: false,
        alwaysLoadState: true,
    },
    {
        persistence: true,
        lazyPersistence: true,
        serializer: false,
        alwaysLoadState: true,
    },
    {
        persistence: true,
        lazyPersistence: false,
        serializer: true,
        alwaysLoadState: false,
    },
    {
        persistence: true,
        lazyPersistence: true,
        serializer: true,
        alwaysLoadState: false,
    },
    {
        persistence: true,
        lazyPersistence: false,
        serializer: true,
        alwaysLoadState: true,
    },
    {
        persistence: true,
        lazyPersistence: true,
        serializer: true,
        alwaysLoadState: true,
    },
];

describe('WorkflowHost', () => {
    for (const config of allConfigs) {
        describe(`with options (${describeHostConfig(config)})`, () => {
            it('should run basic workflow registration and method invocation', async () => {
                const options = hostingTestCommon.createHostOptions(config);
                await hostingTestCommon.doBasicHostTest(options);
            });

            it('should run the calculator workflow', async () => {
                const options = hostingTestCommon.createHostOptions(config);
                await hostingTestCommon.doCalculatorTest(options);
            });

            it('should handle delays and wake-ups', async () => {
                const options = hostingTestCommon.createHostOptions(config);
                await hostingTestCommon.doDelayTest(options);
            });

            it('should stop outdated workflow versions', async () => {
                const options = hostingTestCommon.createHostOptions(config);
                await hostingTestCommon.doStopOutdatedVersionsTest(options);
            });
        });
    }
});
