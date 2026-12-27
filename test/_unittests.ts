

import '../src/emu/global';
import {LoggerLevel, loggerPolicies} from "../src/global/utils";

loggerPolicies.minLogLevel = LoggerLevel.WARN

import './@microtest';
import './pspautotest-shardTest';
import './adhocInternetTest';

import './format/pspTest';
import './format/csoTest';
import './format/chdTest';
import './format/isoTest';
import './format/pbpTest';
import './format/psfTest';
import './format/savedataCryptoTest';
import './format/zipTest';
import './format/vagTest';
import './hle/atracTest';
import './hle/audioInputTest';
import './hle/audioFrequencyTest';
import './hle/referenceTest';
import './hle/defltTest';
import './hle/kernelDmaTest';
import './hle/kernelDebugTest';
import './hle/hashRandomTest';
import './hle/httpParsingTest';
import './hle/sysclibTest';
import './hle/cccTest';
import './hle/userHeapTest';
import './hle/kernelMemoryTest';
import './hle/netLibcTest';
import './hle/kernelEventsTest';
import './hle/kernelUtilsTest';
import './hle/kernelAliasTest';
import './hle/registryTest';
import './hle/inputImposeTest';
import './hle/fontTest';
import './hle/libraryAliasTest';
import './hle/memorymanagerTest';
import './hle/mediaEngineMemoryTest';
import './hle/mpegTest';
import './hle/psmfTest';
import './hle/vfsTest';
import './hle/cloudStorageTest';
import './hle/savedataTest';
import './hle/threadTest';
import './hle/umdTest';
import './hle/usbCameraTest';
import './hle/usbGpsTest';
import './hle/sysEventTest';
import './hle/openPSIDTest';
import './util/utilsTest';
import './testasm';
import './gpuTest';
import './instructionTest';
import './memorytest';
import './saveStateTest';
import './hle/elfTest';
import './promisetest';
import './cpu/cpu_interpreterTest';
import './cpu/cpu_dynarecTest';
import './cpu/cpu_wasmTest';
import './displayTest';
import './audioOutputTest';
import './libraryTest';
import './codegen/reloopertest';
