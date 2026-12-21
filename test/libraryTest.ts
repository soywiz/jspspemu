import {assert, describe, it} from './@microtest';
import {Config, pspLanguageTags} from '../src/hle/config';
import {PspLanguages} from '../src/hle/structs';
import {StorageVfs} from '../src/hle/vfs/vfs_storage';
import {isSavePath} from '../src/ui/cloud';

describe('game library', () => {
    it('matches browser language preferences to all twelve PSP language IDs', () => {
        assert.equal(Config.detectLanguage(['ca-ES', 'es_ES']), PspLanguages.SPANISH);
        assert.equal(Config.detectLanguage(['pt-BR']), PspLanguages.PORTUGUESE);
        assert.equal(Config.detectLanguage(['zh-CN']), PspLanguages.SIMPLIFIED_CHINESE);
        assert.equal(Config.detectLanguage(['zh_HK']), PspLanguages.TRADITIONAL_CHINESE);
        assert.equal(Config.detectLanguage(['zh-Hans-TW']), PspLanguages.SIMPLIFIED_CHINESE);
        assert.equal(Config.detectLanguage(['zh-Hant-CN']), PspLanguages.TRADITIONAL_CHINESE);
        assert.equal(Config.detectLanguage(['unknown']), PspLanguages.ENGLISH);
        assert.equal(Config.detectLanguage([]), PspLanguages.ENGLISH);
        assert.equal(pspLanguageTags.length, 12);
        pspLanguageTags.forEach((tag, id) => assert.equal(Config.detectLanguage([tag]), id));
    });

    it('browses only immediate Memory Stick children without opening handles or changing contents', async () => {
        const card = new StorageVfs('browse-test', ['PSP', 'PSP/SAVEDATA', 'PSP/SAVESTATES']);
        await card.mkdirAsync('PSP/SAVEDATA/Empty');
        await card.writeAllAsync('PSP/SAVEDATA/data.bin', new Uint8Array([0, 7, 255]).buffer);
        await card.writeAllAsync('PSP/SAVESTATES/other.state', new ArrayBuffer(16));
        const entries = await card.browseAsync('psp/savedata');
        assert.equal(entries.length, 2);
        assert.equal(entries.find(item => item.isDirectory)?.name, 'Empty');
        assert.equal(entries.find(item => !item.isDirectory)?.size, 3);
        assert.equal((await card.browseAsync('PSP/SAVEDATA/Empty')).length, 0);
        assert.equal(new Uint8Array(await card.readAllAsync('psp/savedata/DATA.BIN')).join(','), '0,7,255');
        assert.equal(card.getOpenFileEntries().length, 0);
    });

    it('backs up only PSP saves and emulator states, excluding installed games and unrelated files', () => {
        const keys = [
            'PSP/SAVEDATA/TEST00001', 'PSP/SAVEDATA/TEST00001/ICON0.PNG', 'psp/savestates/TEST-slot-3.state',
            'ISO/game.iso', 'PSP/GAME/Test/EBOOT.PBP', 'PSP/SAVEDATA/../GAME/Test.PBP', 'PSP/SAVEDATA2/file',
            'PSP/SAVESTATES/../../ISO/game.iso', 'PSP/SAVEDATA/..\\GAME\\EBOOT.PBP', 'PSP/SYSTEM/BROWSER',
        ];
        assert.equal(keys.filter(isSavePath).join(','), keys.slice(0, 3).join(','));
    });
});
