

import '../src/emu/global';
import {LoggerLevel, loggerPolicies} from "../src/global/utils";

loggerPolicies.minLogLevel = LoggerLevel.WARN

import {includeMediaTests} from './pspautotests';

// The media regressions do not depend on a PSP fixture. Run them once in CI.
if (includeMediaTests) require('./saveStateMediaTest');
