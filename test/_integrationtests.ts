

import '../src/emu/global';
import {LoggerLevel, loggerPolicies} from "../src/global/utils";

loggerPolicies.minLogLevel = LoggerLevel.WARN

import {includeStandaloneTests} from './pspautotests';

// These regressions do not depend on a PSP fixture. Run them once in CI.
if (includeStandaloneTests) {
    if (!process.argv.includes('--skip-network')) {
        require('./httpLanTest');
        require('./npMatching2LanTest');
        require('./netUpnpLanTest');
    }
    require('./saveStateMediaTest');
    require('./gpuStripTest');
    require('./gpuEdgesTest');
    require('./gpuDepthTest');
    require('./gpuRestoreTest');
    require('./gpuPresentationTest');
}
