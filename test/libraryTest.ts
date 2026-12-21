import {assert, describe, it} from './@microtest';
import {isSavePath} from '../src/ui/cloud';

describe('game library', () => {
    it('backs up only PSP saves and emulator states, excluding installed games and unrelated files', () => {
        const keys = [
            'PSP/SAVEDATA/TEST00001', 'PSP/SAVEDATA/TEST00001/ICON0.PNG', 'psp/savestates/TEST-slot-3.state',
            'ISO/game.iso', 'PSP/GAME/Test/EBOOT.PBP', 'PSP/SAVEDATA/../GAME/Test.PBP', 'PSP/SAVEDATA2/file',
            'PSP/SAVESTATES/../../ISO/game.iso', 'PSP/SAVEDATA/..\\GAME\\EBOOT.PBP', 'PSP/SYSTEM/BROWSER',
        ];
        assert.equal(keys.filter(isSavePath).join(','), keys.slice(0, 3).join(','));
    });
});
