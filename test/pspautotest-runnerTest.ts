import {assert, describe, it} from './@microtest';
import {compareOutput, normalizeSchedulingTrace} from './pspautotest-runner';

describe('PSP scheduling traces', () => {
    it('accepts either entry phase for the five checkpoint timing samples', async () => {
        const fixture = 'threads/scheduling/costs';
        const reference = '[r] [x] [x] [x] [x]   checkpoint(NULL): 25-50us';
        const actual = '[x] [x] [x] [x] [x]   checkpoint(NULL): 10-25us';
        compareOutput(actual, reference, fixture);
        await assert.catchExceptionAsync(() => compareOutput(actual.replace('10-25us', '50-100us'), reference, fixture));
        await assert.catchExceptionAsync(() => compareOutput(actual.replace('[x] [x]', '[x] [r]'), reference, fixture));
    });

    it('accepts a VBlank wake before the main thread logs its wait', () => {
        const reference = [
            '[x] testSimpleVblankScheduling:',
            '[x]   FFFFFF00 @3',
            '[x]   FFFFFF01 @3',
            '[x]   FFFFFF02 @3',
            '[x]   Waiting',
            '[r]   FFFFFF00 @2',
            '[x]   FFFFFF01 @2',
            '[x]   FFFFFF02 @2',
            '[r]   FFFFFF00 @1',
            '[x]   FFFFFF01 @1',
            '[x]   FFFFFF02 @1',
            '[r]   FFFFFF00 @0',
            '[x]   FFFFFF01 @0',
            '[x]   FFFFFF02 @0',
            '[r]   Finished',
        ].join('\n');
        const interrupted = reference.replace('[x]   Waiting\n[r]   FFFFFF00 @2\n[x]   FFFFFF01 @2',
            '[x]   FFFFFF00 @2\n[x]   Waiting\n[r]   FFFFFF01 @2');
        const expected = normalizeSchedulingTrace(reference);
        assert.equal(normalizeSchedulingTrace(interrupted), expected);

        const reversed = interrupted.replace('[r]   FFFFFF01 @2\n[x]   FFFFFF02 @2',
            '[x]   FFFFFF02 @2\n[r]   FFFFFF01 @2');
        assert.notEqual(normalizeSchedulingTrace(reversed), expected);
        assert.notEqual(normalizeSchedulingTrace(interrupted.replace('[r]   Finished', '[x]   Finished')), expected);
    });
});
