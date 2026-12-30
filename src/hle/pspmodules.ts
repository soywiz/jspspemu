import * as ExceptionManagerForKernel from './module/ExceptionManagerForKernel'
import * as DmacManForKernel from './module/DmacManForKernel';
import * as InitForKernel from './module/InitForKernel';
import * as InterruptManager from './module/InterruptManager';
import * as KDebugForKernel from './module/KDebugForKernel';
import * as KUBridge from './module/KUBridge';
import * as Kernel_Library from './module/Kernel_Library';
import * as LoadCoreForKernel from './module/LoadCoreForKernel';
import * as LoadExecForKernel from './module/LoadExecForKernel';
import * as LoadExecForUser from './module/LoadExecForUser';
import * as ModuleMgrForUser from './module/ModuleMgrForUser';
import * as sceAac from './module/sceAac';
import * as sceAtrac3plus from './module/sceAtrac3plus';
import * as sceAudio from './module/sceAudio';
import * as sceAudiocodec from './module/sceAudiocodec';
import * as sceCcc from './module/sceCcc';
import * as sceChnnlsv from './module/sceChnnlsv';
import * as sceChkreg from './module/sceChkreg';
import * as sceClockgen from './module/sceClockgen';
import * as sceCtrl from './module/sceCtrl';
import * as sceDeflt from './module/sceDeflt';
import * as sceDisplay from './module/sceDisplay';
import * as sceDmac from './module/sceDmac';
import * as sceGe_user from './module/sceGe_user';
import * as sceHeap from './module/sceHeap';
import * as sceLed from './module/sceLed';
import * as sceHprm from './module/sceHprm';
import * as sceHttp from './module/sceHttp';
import * as sceGameUpdate from './module/sceGameUpdate';
import * as sceParseHttp from './module/sceParseHttp';
import * as sceParseUri from './module/sceParseUri';
import * as sceImpose from './module/sceImpose';
import * as sceJpeg from './module/sceJpeg';
import * as sceSyscon from './module/sceSyscon';
import * as sceIdStorage from './module/sceIdStorage';
import * as sceSysEventForKernel from './module/sceSysEventForKernel';
import * as sceUsbCam from './module/sceUsbCam';
import * as sceUsbGps from './module/sceUsbGps';
import * as sceLibFont from './module/sceLibFont';
import * as sceMd5 from './module/sceMd5';
import * as sceMp3 from './module/sceMp3';
import * as sceMeMemory from './module/sceMeMemory';
import * as sceMePower from './module/sceMePower';
import * as sceMpeg from './module/sceMpeg';
import * as sceMt19937 from './module/sceMt19937';
import * as sceMp4 from './module/sceMp4';
import * as sceMpegbase from './module/sceMpegbase';
import * as sceNand from './module/sceNand';
import {sceFpu} from './module/sceFpu';
import * as sceNet from './module/sceNet';
import * as sceNetLibc from './module/sceNetLibc';
import * as sceNetAdhoc from './module/sceNetAdhoc';
import * as sceNetAdhocctl from './module/sceNetAdhocctl';
import * as sceNetAdhocDiscover from './module/sceNetAdhocDiscover';
import * as sceNetAdhocMatching from './module/sceNetAdhocMatching';
import * as sceNetApctl from './module/sceNetApctl';
import * as sceNetApDialogDummy from './module/sceNetApDialogDummy';
import * as sceNetInet from './module/sceNetInet';
import {sceNetUpnp} from './module/sceNetUpnp';
import * as sceNetResolver from './module/sceNetResolver';
import * as sceNp from './module/sceNp';
import * as sceNpAuth from './module/sceNpAuth';
import * as sceNpMatching2 from './module/sceNpMatching2';
import * as sceNpService from './module/sceNpService';
import * as sceOpenPSID from './module/sceOpenPSID';
import {sceP3da} from './module/sceP3da';
import {scePaf} from './module/scePaf';
import * as scePower from './module/scePower';
import * as scePsmf from './module/scePsmf';
import * as scePsmfPlayer from './module/scePsmfPlayer';
import * as scePspNpDrm_user from './module/scePspNpDrm_user';
import * as sceReg from './module/sceReg';
import * as sceRtc from './module/sceRtc';
import * as sceSasCore from './module/sceSasCore';
import * as sceSfmt19937 from './module/sceSfmt19937';
import * as sceSha1 from './module/sceSha1';
import * as sceSha256 from './module/sceSha256';
import {sceSircs} from './module/sceSircs';
import * as sceSsl from './module/sceSsl';
import * as sceSuspendForKernel from './module/sceSuspendForKernel';
import * as sceSuspendForUser from './module/sceSuspendForUser';
import * as sceUmdUser from './module/sceUmdUser';
import * as sceUtility from './module/sceUtility';
import * as sceVaudio from './module/sceVaudio';
import * as sceVshBridge from './module/sceVshBridge';
import {sceMeVideo_driver, sceVideocodec} from './module/sceVideocodec';
import * as sceWlanDrv from './module/sceWlanDrv';
import * as StdioForUser from './module/StdioForUser';
import * as SystemCtrlForKernel from './module/SystemCtrlForKernel';
import * as SysclibForKernel from './module/SysclibForKernel';
import * as SysclibForUser from './module/SysclibForUser';
import * as SysMemUserForUser from './module/SysMemUserForUser';
import * as SysMemForKernel from './module/SysMemForKernel';
import * as UtilsForKernel from './module/UtilsForKernel';
import * as UtilsForUser from './module/UtilsForUser';

import * as IoFileMgrForUser from './module/iofilemgr/IoFileMgrForUser';
import * as ThreadManForUser from './module/threadman/ThreadManForUser';
import * as ThreadManForUser_callbacks from './module/threadman/ThreadManForUser_callbacks';
import * as ThreadManForUser_sema from './module/threadman/ThreadManForUser_sema';
import * as ThreadManForUser_mbx from './module/threadman/ThreadManForUser_mbx';
import * as ThreadManForUser_msgpipe from './module/threadman/ThreadManForUser_msgpipe';
import * as ThreadManForUser_tls from './module/threadman/ThreadManForUser_tls';
import * as ThreadManForUser_vtimer from './module/threadman/ThreadManForUser_vtimer';
import * as ThreadManForUser_eventflag from './module/threadman/ThreadManForUser_eventflag';
import * as ThreadManForUser_vpl from './module/threadman/ThreadManForUser_vpl';
import * as ThreadManForUser_fpl from './module/threadman/ThreadManForUser_fpl';
import * as ThreadManForUser_mutex from './module/threadman/ThreadManForUser_mutex';
import {SyscallManager} from "../core/cpu/cpu_core";
import {unimplementedHle} from "./unimplemented_hle";
import {ModuleManager} from "./manager/module";

function _registerModules(manager: ModuleManager) {
}

function _registerSyscall(syscallManager: SyscallManager, moduleManager: ModuleManager, id: number, moduleName: string, functionName: string) {
	syscallManager.registerWithId(id, moduleManager.getByName(moduleName).getByName(functionName));
}

// Old driver NIDs match the user NIDs. The 6.60 driver exports use separate NIDs.
const audioDriverNids = [
    [0xCB2E439E, 0x093C7A46], // sceAudioSetChannelDataLen
    [0x7DE61688, 0x10900742], // sceAudioInputInit
    [0xE2D56B2D, 0x17D856B9], // sceAudioOutputPanned
    [0x086E5895, 0x42CC2D83], // sceAudioInputBlocking
    [0xA2BEAA6C, 0x4A0FE97D], // sceAudioSetFrequency
    [0xE926D3FB, 0x4AFA04D9], // sceAudioInputInitEx
    [0x5EC81C55, 0x4F959094], // sceAudioChReserve
    [0x136CAF51, 0x5CDEF9A4], // sceAudioOutputBlocking
    [0xA633048E, 0x60B750B2], // sceAudioPollInputEnd
    [0x95FD0C2D, 0x63B5A460], // sceAudioChangeChannelConfig
    [0x8C1009B2, 0x671E97E8], // sceAudioOutput
    [0x6D4BEC68, 0x76BBA42E], // sceAudioInput
    [0x38553111, 0x837701CC], // sceAudioSRCChReserve
    [0xB011922F, 0x9D77949E], // sceAudioGetChannelRestLength
    [0xE0727056, 0xAC81DE4F], // sceAudioSRCOutputBlocking
    [0x13F592BC, 0xB7CCF1D7], // sceAudioOutputPannedBlocking
    [0x5C37C0AE, 0xB7F5A1B2], // sceAudioSRCChRelease
    [0xE9D97901, 0xCF62029E], // sceAudioGetChannelRestLen
    [0x87B2E651, 0xD2F5A41A], // sceAudioWaitInputEnd
    [0x6FC46853, 0xDA16FF61], // sceAudioChRelease
    [0x41EFADE7, 0xE440DF7D], // sceAudioOneshotOutput
    [0xA708C6A6, 0xFA05EF51], // sceAudioGetInputLength
    [0xB7E1D8E7, 0xFAD7B114], // sceAudioChangeChannelVolume
] as const;

function registerModules(manager: ModuleManager) {
	manager.registerModule(DmacManForKernel);
	manager.registerModule(ExceptionManagerForKernel);
	manager.registerModule(InitForKernel);
	manager.registerModule(InterruptManager);
	manager.registerModule(KDebugForKernel);
	manager.registerModule(KUBridge);
	manager.registerModule(Kernel_Library);
	manager.registerModule(LoadCoreForKernel);
	manager.registerModule(LoadExecForKernel);
	manager.registerModule(LoadExecForUser);
	manager.registerModule(ModuleMgrForUser);
	manager.registerModule(sceAac);
	manager.registerModule(sceAtrac3plus);
	manager.registerAlias('sceATRAC3plus_Library', 'sceAtrac3plus');
	manager.registerModule(sceAudio);
	manager.registerReexports('sceAudio_driver', 'sceAudio', [
        ...audioDriverNids.map(([nid]) => nid),
        ...audioDriverNids.map(([sourceNid, nid]) => ({sourceNid, nid, firmwareVersion: 660})),
        {sourceNid: 0x647CEF33, nid: 0x8A7CD9C6, firmwareVersion: 660}, // sceAudioOutput2GetRestSample
    ]);
	manager.registerReexports('sceAudio', 'sceAudioRouting', [0x28235C56, 0x36FD8AA9, 0x39240E7D, 0xBB548475]);
	manager.registerAlias('sceUsbMic_driver', 'sceUsbMic');
	manager.registerModule(sceAudiocodec);
	manager.registerModule(sceMeMemory);
	manager.registerModule(sceMePower);
	manager.registerReexports('sceMeWrapper_driver', 'sceMePower_driver', [0x1862B784, 0x984E2608, 0xB37562AA, 0xE9F69ACF]);
	manager.registerReexports('sceMeWrapper_driver', 'sceMeMemory_driver', [0xC4EDA9F4, 0x92D3BAA1, 0x6ED69327]);
	manager.registerModule(sceCcc);
	manager.registerModule(sceChnnlsv);
	manager.registerAlias('sceChnnlsv_driver', 'sceChnnlsv');
	manager.registerModule(sceChkreg);
	manager.registerModule(sceClockgen);
	manager.registerModule(sceCtrl);
    manager.registerAlias('sceCtrl_driver', 'sceCtrl');
	manager.registerModule(sceDeflt);
	manager.registerModule(sceDisplay);
    manager.registerAlias('sceDisplay_driver', 'sceDisplay');
	manager.registerModule(sceDmac);
	manager.registerModule(sceGe_user);
	manager.registerModule(sceHeap);
	manager.registerModule(sceLed);
	manager.registerModule(sceHprm);
    manager.registerReexports('sceHprm_driver', 'sceHprm', [
        0x1910B327, 0x208DB1BD, 0x219C58F1, 0x2BCEC83E, 0x444ED0B7, 0x71B5FB67, 0x7E69EDA4, 0xC7154136,
        0x40D2F9F0, 0xF0AA1FB9, 0x8C728076, 0xA6E8D4F0, 0x605DEA7A, 0x5FC5E53B, 0xA3A87975, 0xE9B776BE,
    ]);
	manager.registerModule(sceHttp);
	manager.registerModule(sceGameUpdate);
	manager.registerModule(sceParseHttp);
	manager.registerModule(sceParseUri);
	manager.registerModule(sceImpose);
    manager.registerReexports('sceImpose_driver', 'sceImpose');
	manager.registerModule(sceJpeg);
    manager.registerModule(sceSyscon);
    manager.registerModule(sceIdStorage);
    manager.registerModule(sceSysEventForKernel);
    manager.registerModule(sceUsbCam);
    manager.registerAlias('sceUsbBus_driver', 'sceUsb', [0xB1644BE7, 0xC1E2A540, 0xC21645A4]);
    manager.registerAlias('sceUsbCam_driver', 'sceUsbCam', [0x1E958148, 0x6784E6A8, 0xAA7D94BA]);
    manager.registerAlias('sceUsb_driver', 'sceUsb', [
        0x112CC951, 0x1C360735, 0x4E537366, 0x586DB82C, 0x5BE0E002, 0x616F2B61, 0xAE5DE6AF, 0xC21645A4, 0xC2464FA0, 0xC572A9C8, 0xE20B23A6,
    ]);
    manager.registerModule(sceUsbGps);
    manager.registerAlias('sceUsbGps_driver', 'sceUsbGps', [
        0x268F95CA, 0x54D26AA4, 0x5881C826, 0x69E4AAA8, 0x6EED4811,
        0x7C16AC3A, 0x934EC2B2, 0x9F267D34, 0xA259CD67, 0xA8ED0BC2,
    ]);
	manager.registerModule(sceLibFont);
	manager.registerAlias('sceLibFttt', 'sceLibFont');
	manager.registerAlias('sceFont', 'sceLibFont');
	manager.registerClass(sceFpu);
	manager.registerModule(sceMd5);
	manager.registerModule(sceMp3);
	manager.registerModule(sceMpeg);
	manager.registerModule(sceMp4);
	manager.registerModule(sceMpegbase);
	manager.registerAlias('sceMpegbase_driver', 'sceMpegbase');
	manager.registerModule(sceNand);
	manager.registerModule(sceNet);
	manager.registerReexports('sceNetIfhandle_driver', 'sceNetIfhandle', [0xC80181A2, 0xFD8585E1]);
	manager.registerAlias('sceNetIfhandle_lib', 'sceNetIfhandle_driver', [
		0x0296C7D6, 0x0C391E9F, 0x0FB8AE0D, 0x1560F143, 0x15CFE3C0, 0x2162EE67, 0x29ED84C5, 0x30602CE9,
		0x30F69334, 0x3E8DD3F8, 0x456E3146, 0x49EDBB18, 0x4C2886CB, 0x4CF15C43, 0x4FB43BCE, 0x59F0D619,
		0x5FB31C72, 0x62B20015, 0x6AB53C27, 0x76BAD213, 0x8FCB05A1, 0x9A6261EC, 0xA493AA5F, 0xB1F5BB87,
		0xB8188F96, 0xB9096E48, 0xBFF3CEA5, 0xC3325FDC, 0xD5DA7B3C, 0xE440A7D8, 0xE80F00A4, 0xEAD3A759,
		0xF56FAC82, 0xF8825DC4,
	]);
	manager.registerModule(sceNetLibc);
	manager.registerReexports('sceNet_lib', 'sceNet', [
		0x1858883D, 0x2A73ADDC, 0x4753D878, 0x80C9F02A, 0x94DCA9F0, 0x9CFBC7E3,
		0xA0F16ABD, 0xB5CE388A, 0xBCBE14CF, 0xD8722983, 0xE0A81C7C, 0xEF097716,
	]);
	manager.registerModule(sceNetAdhoc);
	manager.registerModule(sceNetAdhocctl);
	manager.registerModule(sceNetAdhocDiscover);
	manager.registerModule(sceNetAdhocMatching);
	manager.registerModule(sceNetApctl);
	manager.registerModule(sceNetApDialogDummy);
	manager.registerAlias('sceNetApctl_internal_user', 'sceNetApctl');
	manager.registerModule(sceNetInet);
	manager.registerModule(sceNetResolver);
	manager.registerClass(sceNetUpnp);
	manager.registerModule(sceNp);
	manager.registerModule(sceNpAuth);
	manager.registerModule(sceNpMatching2);
	manager.registerModule(sceNpService);
	manager.registerModule(sceOpenPSID);
	manager.registerReexports('sceOpenPSID_driver', 'sceOpenPSID', [0xC69BEBCE]);
	manager.registerClass(sceP3da);
	manager.registerAlias('sceP3da_driver', 'sceP3da', [0x374500A5, 0x43F756A2]);
	manager.registerClass(scePaf);
	manager.registerModule(scePower);
    manager.registerReexports('scePower_driver', 'scePower');
	manager.registerModule(scePsmf);
	manager.registerModule(scePsmfPlayer);
	manager.registerModule(scePspNpDrm_user);
	manager.registerModule(sceReg);
	manager.registerModule(sceRtc);
    manager.registerAlias('sceRtc_driver', 'sceRtc');
	manager.registerModule(sceSasCore);
	manager.registerReexports('sceMeWrapper_driver', 'sceMeCore_driver', [0x635397BB, 0xFA398D71]);
	manager.registerModule(sceSfmt19937);
	manager.registerModule(sceMt19937);
	manager.registerModule(sceSha1);
	manager.registerModule(sceSha256);
	manager.registerClass(sceSircs);
	manager.registerAlias('sceSircs_driver', 'sceSircs', [0x71EEF62D]);
	manager.registerModule(sceSsl);
	manager.registerModule(sceSuspendForKernel);
	manager.registerModule(sceSuspendForUser);
	manager.registerModule(sceUmdUser);
	manager.registerReexports('sceUmd', 'sceUmdUser', [0x4A9E5E29, 0x56202973, 0x6AF9B50A, 0x8EF08FCE, 0xC6183D47, 0xE83742BA]);
	manager.registerModule(sceUtility);
	manager.registerModule(sceVaudio);
	manager.registerAlias('sceVaudio_driver', 'sceVaudio');
	manager.registerModule(sceVshBridge);
	manager.registerModule({sceMeVideo_driver, sceVideocodec});
	manager.registerModule(sceWlanDrv);
	manager.registerAlias('sceWlanDrv_lib', 'sceWlanDrv_driver', [
		0x5E7C8D94, 0x5ED4049A, 0xA447103A, 0xB4D7CB74, 0xEB3235B5, 0x44A99F9D, 0xFBD385FB,
	]);
	manager.registerModule(StdioForUser);
	manager.registerReexports('StdioForKernel', 'StdioForUser', [0xA6BAB2E9]);
	manager.registerModule(SysclibForKernel);
	manager.registerModule(SysclibForUser);
	manager.registerModule(SystemCtrlForKernel);
	manager.registerAlias('SystemCtrlForUser', 'SystemCtrlForKernel', [0x159AF5CC, 0x16C3B7EE, 0x17691875, 0x1C90BECB, 0x1DDDAD0C,
		0x22A45DB7, 0x2D10FB28, 0x31C6160D, 0x5A35C948, 0x70B92B45, 0x72F47790, 0x76C382FF, 0xABEF849B, 0xB00B1E55, 0xBA21998E, 0xBC939DC1, 0xDB39A3EC]);
	manager.registerReexports('ArkCtrl', 'SystemCtrlForKernel', [0xB00B1E55]);
	manager.registerReexports('SystemCtrlForKernel', 'SysclibForUser', [0xA65E8BC4]);
	manager.registerModule(SysMemUserForUser);
	manager.registerModule(SysMemForKernel);
	manager.registerModule(UtilsForKernel);
	manager.registerModule(UtilsForUser);
	manager.registerModule(IoFileMgrForUser);
    manager.registerAlias('IoFileMgrForKernel', 'IoFileMgrForUser');
    manager.registerReexports('LoadExecForKernel', 'LoadExecForUser', [0x05572A5F, 0x2AC9954B, 0xBD2F1094, 0x4AC57943, 0x362A956B]);
    manager.registerReexports('ModuleMgrForKernel', 'ModuleMgrForUser');
    manager.registerReexports('ThreadManForKernel', 'ThreadManForUser');
	manager.registerModule(ThreadManForUser);
	manager.registerModule(ThreadManForUser_callbacks);
	manager.registerModule(ThreadManForUser_sema);
	manager.registerModule(ThreadManForUser_mbx);
	manager.registerModule(ThreadManForUser_msgpipe);
	manager.registerModule(ThreadManForUser_tls);
	manager.registerModule(ThreadManForUser_vtimer);
	manager.registerModule(ThreadManForUser_eventflag);
	manager.registerModule(ThreadManForUser_vpl);
    manager.registerModule(ThreadManForUser_fpl);
	manager.registerModule(ThreadManForUser_mutex);

	manager.registerReexports('Kernel_Library', 'LoadExecForUser', [0x05572A5F, 0x4AC57943]);
	manager.registerReexports('Kernel_Library', 'SysMemForKernel', [0x8AE776AF]);
	manager.registerReexports('Kernel_Library', 'ThreadManForUser', [0xD13BDE95]);
	manager.registerReexports('ThreadManForUser', 'UtilsForUser', [0x71EC4271, 0x79D1C3FA, 0x91E4F6A7, 0xB435DEC5]);
	manager.registerReexports('InterruptManager', 'InterruptManagerForKernel', [0xFE28C6D9]);
	manager.registerReexports('sceSuspendForKernel', 'sceSuspendForUser', [0x090CCB3F, 0x3E0271D3, 0xA14F40B2, 0xA569E425]);
}

function registerSyscalls(syscallManager: SyscallManager, moduleManager: ModuleManager) {
	_registerSyscall(syscallManager, moduleManager, 0x206D, "ThreadManForUser", "sceKernelCreateThread");
	_registerSyscall(syscallManager, moduleManager, 0x206F, "ThreadManForUser", "sceKernelStartThread");
	_registerSyscall(syscallManager, moduleManager, 0x2071, "ThreadManForUser", "sceKernelExitDeleteThread");
	
	_registerSyscall(syscallManager, moduleManager, 0x20BF, "UtilsForUser", "sceKernelUtilsMt19937Init");
	_registerSyscall(syscallManager, moduleManager, 0x20C0, "UtilsForUser", "sceKernelUtilsMt19937UInt");
	
	_registerSyscall(syscallManager, moduleManager, 0x213A, "sceDisplay", "sceDisplaySetMode");
	_registerSyscall(syscallManager, moduleManager, 0x2147, "sceDisplay", "sceDisplayWaitVblankStart");
	_registerSyscall(syscallManager, moduleManager, 0x213F, "sceDisplay", "sceDisplaySetFrameBuf");
	
	_registerSyscall(syscallManager, moduleManager, 0x20EB, "LoadExecForUser", "sceKernelExitGame");
	
	_registerSyscall(syscallManager, moduleManager, 0x2150, "sceCtrl", "sceCtrlPeekBufferPositive");
}

export function registerModulesAndSyscalls(syscallManager: SyscallManager, moduleManager: ModuleManager) {
	moduleManager.registerUnimplemented(unimplementedHle);
	registerModules(moduleManager);
	registerSyscalls(syscallManager, moduleManager);
}
