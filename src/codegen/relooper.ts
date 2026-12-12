interface Branch {
    target: Block;
    condition?: string;
    code: string;
}

class Block {
    readonly branches: Branch[] = [];
    next?: Branch;

    constructor(readonly index: number, readonly code: string, readonly returns: boolean) { }

    get successors(): Branch[] {
        return this.next ? [...this.branches, this.next] : this.branches;
    }
}

interface Component {
    blocks: Block[];
    entries: Block[];
    cyclic: boolean;
}

interface Arm {
    target?: Block;
    indices: number[];
    code: string;
    returns: boolean;
}

type Transfer = (target: Block | undefined) => string;

// Repeated decomposition of exceptionally deep loops can dominate JIT time.
const MAX_LOOP_DEPTH = 128;

function loopLabel(block: Block) { return `reloopLoop${block.index}`; }
function forwardLabel(block: Block) { return `reloopForward${block.index}`; }
function dispatcherLabel(block: Block) { return `reloopDispatch${block.index}`; }

function lines(code: string) { return code && !code.endsWith('\n') ? `${code}\n` : code; }

function renderIf(condition: string, yes: string, no: string) {
    if (!yes && no) return `if (!(${condition})) {\n${no}}\n`;
    return `if (${condition}) {\n${yes}}${no ? ` else {\n${no}}` : ''}\n`;
}

export class Relooper {
    private readonly blocks: Block[] = [];

    addBlock(code: string, returns = false) {
        const block = new Block(this.blocks.length, lines(code), returns);
        this.blocks.push(block);
        return block;
    }

    addBranch(from: Block, to: Block, condition?: string, code = '') {
        const branch = {target: to, condition, code: lines(code)};
        if (condition === undefined) from.next = branch;
        else from.branches.push(branch);
    }

    render(entry = this.blocks[0]) {
        if (!entry) return '';
        if (!entry.successors.length) return entry.code;
        return new ControlFlow(this.blocks).render(entry);
    }
}

class ControlFlow {
    private readonly predecessors = new Map<Block, Set<Block>>();
    private usesDispatcher = false;
    private usesExit = false;

    constructor(blocks: Block[]) {
        for (const block of blocks) this.predecessors.set(block, new Set());
        for (const block of blocks) {
            for (const branch of block.successors) this.predecessors.get(branch.target)!.add(block);
        }
    }

    render(entry: Block) {
        const body = this.renderRegion(entry, undefined, undefined, target => {
            if (target) throw new Error('Invalid branch outside the function');
            this.usesExit = true;
            return 'break reloopExit;\n';
        });
        const code = this.usesExit ? `reloopExit: {\n${body}}\n` : body;
        return this.usesDispatcher ? `let reloopState;\n${code}` : code;
    }

    private postorder(entry: Block, allowed?: Set<Block>, cut?: Block) {
        const stack = [{block: entry, targets: entry.successors, edge: 0}];
        const visited = new Set([entry]);
        const result: Block[] = [];
        while (stack.length) {
            const top = stack[stack.length - 1];
            if (top.edge === top.targets.length) {
                result.push(top.block);
                stack.pop();
                continue;
            }
            const next = top.targets[top.edge++].target;
            if (next === cut || visited.has(next) || (allowed && !allowed.has(next))) continue;
            visited.add(next);
            stack.push({block: next, targets: next.successors, edge: 0});
        }
        return result;
    }

    // Kosaraju's two passes produce components in topological order. Cutting edges
    // to the current loop header makes the remaining loops visible at the next level.
    private components(entry: Block, allowed?: Set<Block>, cut?: Block) {
        const order = this.postorder(entry, allowed, cut).reverse();
        const reachable = new Set(order);
        const componentOf = new Map<Block, number>();
        const components: Component[] = [];
        for (const head of order) {
            if (componentOf.has(head)) continue;
            const index = components.length;
            const blocks = [head];
            componentOf.set(head, index);
            for (let cursor = 0; cursor < blocks.length; cursor++) {
                const block = blocks[cursor];
                if (block === cut) continue;
                for (const previous of this.predecessors.get(block)!) {
                    if (!reachable.has(previous) || componentOf.has(previous)) continue;
                    componentOf.set(previous, index);
                    blocks.push(previous);
                }
            }
            const cyclic = blocks.length > 1 || (head !== cut && head.successors.some(edge => edge.target === head));
            const entries = cyclic ? blocks.filter(block => block === entry || (block !== cut &&
                [...this.predecessors.get(block)!].some(previous => reachable.has(previous) && componentOf.get(previous) !== index))) : [head];
            components.push({blocks, entries, cyclic});
        }
        return {components, componentOf};
    }

    private renderRegion(entry: Block, allowed: Set<Block> | undefined, cut: Block | undefined, outer: Transfer, depth = 0): string {
        const {components, componentOf} = this.components(entry, allowed, cut);
        const jumps = new Map<number, number>();
        const fragments: string[] = [];
        const dispatches = (component: Component) => component.cyclic &&
            (component.entries.length > 1 || depth >= MAX_LOOP_DEPTH);

        const transfer = (target: Block | undefined, from: number, fallthrough: number, exitLabel?: string): string => {
            if (cut && target === cut) {
                return fallthrough === components.length && !exitLabel ? '' : `continue ${loopLabel(cut)};\n`;
            }
            const destination = target && componentOf.get(target);
            if (destination === undefined) {
                if (!target && !cut && fallthrough === components.length && !exitLabel) return '';
                return outer(target);
            }
            const selector = dispatches(components[destination]) ? `reloopState = ${target!.index};\n` : '';
            if (destination === fallthrough) return selector + (exitLabel ? `break ${exitLabel};\n` : '');
            if (destination <= from) throw new Error('Invalid order of structured blocks');
            jumps.set(destination, Math.min(jumps.get(destination) ?? from, from));
            return `${selector}break ${forwardLabel(components[destination].blocks[0])};\n`;
        };

        for (let index = 0; index < components.length; index++) {
            const component = components[index];
            const head = component.blocks[0];
            const next = index + 1;
            if (component.cyclic) {
                const loopEntry = component.entries[0];
                const dispatch = dispatches(component);
                const label = dispatch ? dispatcherLabel(head) : loopLabel(loopEntry);
                const exit: Transfer = target => transfer(target, index, next, label);
                fragments[index] = dispatch
                    ? this.renderDispatcher(component, exit)
                    : `${label}: while (true) {\n${this.renderRegion(loopEntry, new Set(component.blocks), loopEntry, exit, depth + 1)}}\n`;
                continue;
            }

            const branch = this.exclusiveArms(head, index, components, componentOf, cut);
            if (branch) {
                const {yes, no, next} = branch;
                const condition = head.branches[0].condition!;
                if (!yes.returns && !no.returns && yes.target === no.target) {
                    fragments[index] = head.code + renderIf(condition, yes.code, no.code) + transfer(yes.target, index, next);
                } else {
                    const finish = (arm: Arm) => arm.code + (arm.returns ? '' : transfer(arm.target, index, next));
                    fragments[index] = head.code + renderIf(condition, finish(yes), finish(no));
                }
                index = next - 1;
            } else {
                fragments[index] = this.renderBlock(head, target => transfer(target, index, next));
            }
        }
        return this.layout(components, fragments, jumps);
    }

    private arm(source: Block, edge: Branch | undefined, cut: Block | undefined, components: Component[], componentOf: Map<Block, number>): Arm {
        const indices: number[] = [];
        let code = edge?.code ?? '';
        let target = edge?.target;
        let returns = false;
        // A chain with a sole predecessor can move inside its arm. A join, a loop
        // or an external edge stays in the enclosing region.
        while (target && target !== cut && !target.branches.length) {
            const index = componentOf.get(target);
            const incoming = this.predecessors.get(target)!;
            if (index === undefined || components[index].cyclic || incoming.size !== 1 || !incoming.has(source)) break;
            indices.push(index);
            code += target.code + (target.next?.code ?? '');
            returns = target.returns;
            source = target;
            target = target.next?.target;
        }
        return {target, indices, code, returns};
    }

    private exclusiveArms(block: Block, index: number, components: Component[], componentOf: Map<Block, number>, cut?: Block) {
        if (block.branches.length !== 1 || block.next?.target === block.branches[0].target) return undefined;
        const yes = this.arm(block, block.branches[0], cut, components, componentOf);
        const no = this.arm(block, block.next, cut, components, componentOf);
        const branches = [...yes.indices, ...no.indices];
        if (!branches.length) return undefined;
        // Moving consecutive blocks preserves the topological layout for other edges.
        if (branches.some(member => member <= index || member > index + branches.length)) return undefined;
        return {yes, no, next: index + branches.length + 1};
    }

    private renderBlock(block: Block, transfer: Transfer) {
        if (block.returns) return block.code;
        let code = (block.next?.code ?? '') + transfer(block.next?.target);
        for (let i = block.branches.length - 1; i >= 0; i--) {
            const branch = block.branches[i];
            code = renderIf(branch.condition!, branch.code + transfer(branch.target), code);
        }
        return block.code + code;
    }

    private renderDispatcher(component: Component, outer: Transfer) {
        this.usesDispatcher = true;
        const label = dispatcherLabel(component.blocks[0]);
        const members = new Set(component.blocks);
        const cases = component.blocks.map(block => {
            const body = this.renderBlock(block, target => target && members.has(target)
                ? `reloopState = ${target.index};\ncontinue ${label};\n` : outer(target));
            return `case ${block.index}: {\n${body}}\n`;
        });
        return `${label}: while (true) {\nswitch (reloopState) {\n${cases.join('')}}\n}\n`;
    }

    private layout(components: Component[], fragments: string[], jumps: Map<number, number>) {
        const openings = new Map<number, number[]>();
        const destinations = [...jumps.keys()].sort((a, b) => a - b);
        for (let i = 0; i < destinations.length; i++) {
            const end = destinations[i];
            let start = jumps.get(end)!;
            // Enlarge crossing intervals so JavaScript forward-break scopes nest.
            for (let previous = i - 1; start > 0 && previous >= 0 && destinations[previous] > start; previous--) {
                start = Math.min(start, jumps.get(destinations[previous])!);
            }
            jumps.set(end, start);
            const list = openings.get(start);
            if (list) list.push(end);
            else openings.set(start, [end]);
        }

        const code: string[] = [];
        for (let index = 0; index < components.length; index++) {
            if (jumps.has(index)) code.push('}\n');
            const labels = openings.get(index);
            if (labels) {
                for (let i = labels.length - 1; i >= 0; i--) {
                    code.push(`${forwardLabel(components[labels[i]].blocks[0])}: {\n`);
                }
            }
            if (fragments[index]) code.push(fragments[index]);
        }
        return code.join('');
    }
}

export function relooperProcess(build: (relooper: Relooper) => void): string {
    const relooper = new Relooper();
    build(relooper);
    return relooper.render();
}
