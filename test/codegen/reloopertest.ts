import {Relooper} from '../../src/codegen/relooper';
import {assert, describe, it} from '../@microtest';

function run(code: string, take = false) {
    return new Function('take', `const trace = []; let i = 0, j = 0; ${code}\nreturn trace.join('');`)(take);
}

function includes(code: string, token: string) {
    assert.equal(code.includes(token), true);
}

function excludes(code: string, token: string) {
    assert.equal(code.includes(token), false);
}

function count(code: string, token: string) {
    return code.split(token).length - 1;
}

describe('relooper', () => {
    it('emits a diamond as if/else with a shared join', () => {
        const graph = new Relooper();
        const entry = graph.addBlock("trace.push('a');");
        const yes = graph.addBlock("trace.push('c');");
        const no = graph.addBlock("trace.push('e');");
        const join = graph.addBlock("trace.push('f');");
        graph.addBranch(entry, yes, 'take', "trace.push('b');");
        graph.addBranch(entry, no, undefined, "trace.push('d');");
        graph.addBranch(yes, join);
        graph.addBranch(no, join);
        const code = graph.render(entry);
        assert.equal(run(code, true), 'abcf');
        assert.equal(run(code, false), 'adef');
        assert.equal(count(code, "trace.push('f')"), 1);
        includes(code, 'else {');
        excludes(code, 'switch');
        excludes(code, 'reloopForward');
    });

    it('preserves timing of a self-loop branch and its taken-edge code', () => {
        const graph = new Relooper();
        const loop = graph.addBlock("trace.push(++i);");
        const after = graph.addBlock("trace.push('z');");
        graph.addBranch(loop, loop, 'i < 5', "trace.push('x'); i++;");
        graph.addBranch(loop, after);
        const code = graph.render(loop);
        assert.equal(run(code), '1x3x5z');
        assert.equal(count(code, 'while (true)'), 1);
        excludes(code, 'switch');
        excludes(code, 'continue');
    });

    it('emits nested loops and exits that jump over an intervening block', () => {
        const graph = new Relooper();
        const outer = graph.addBlock("i++; j = 0; trace.push('o');");
        const inner = graph.addBlock("trace.push(++j);");
        const latch = graph.addBlock("trace.push('l');");
        const skipped = graph.addBlock("trace.push('s');");
        const after = graph.addBlock("trace.push('z');");
        graph.addBranch(outer, inner);
        graph.addBranch(inner, after, 'take && i === 2 && j === 1');
        graph.addBranch(inner, inner, 'j < 2');
        graph.addBranch(inner, latch);
        graph.addBranch(latch, outer, 'i < 2');
        graph.addBranch(latch, skipped);
        graph.addBranch(skipped, after);
        const code = graph.render(outer);
        assert.equal(run(code), 'o12lo12lsz');
        assert.equal(run(code, true), 'o12lo1z');
        assert.equal(count(code, 'while (true)'), 2);
        excludes(code, 'switch');
    });

    it('uses one local dispatcher for a cyclic region with two entries', () => {
        const graph = new Relooper();
        const entry = graph.addBlock("trace.push('a');");
        const one = graph.addBlock("trace.push('b'); i++;");
        const two = graph.addBlock("trace.push('c'); i++;");
        const loop = graph.addBlock("trace.push(++j);");
        const after = graph.addBlock("trace.push('z');");
        graph.addBranch(entry, one, 'take');
        graph.addBranch(entry, two);
        graph.addBranch(one, two, 'i < 3');
        graph.addBranch(one, loop);
        graph.addBranch(two, one, 'i < 3');
        graph.addBranch(two, loop);
        graph.addBranch(loop, loop, 'j < 2');
        graph.addBranch(loop, after);
        const code = graph.render(entry);
        assert.equal(run(code, true), 'abcb12z');
        assert.equal(run(code), 'acbc12z');
        assert.equal(count(code, 'switch (reloopState)'), 1);
        assert.equal(count(code, 'case '), 2);
        includes(code, 'reloopLoop');
    });

    it('structures forward edges whose break scopes overlap', () => {
        const graph = new Relooper();
        const entry = graph.addBlock("trace.push('a');");
        const first = graph.addBlock("trace.push('b');");
        const second = graph.addBlock("trace.push('c');");
        const third = graph.addBlock("trace.push('d');");
        const fourth = graph.addBlock("trace.push('e');");
        graph.addBranch(entry, second, 'take');
        graph.addBranch(entry, first);
        graph.addBranch(first, fourth, 'take');
        graph.addBranch(first, second);
        graph.addBranch(second, third, 'take');
        graph.addBranch(second, fourth);
        graph.addBranch(third, fourth);
        const code = graph.render(entry);
        assert.equal(run(code, true), 'acde');
        assert.equal(run(code), 'abce');
        excludes(code, 'switch');
    });
});
