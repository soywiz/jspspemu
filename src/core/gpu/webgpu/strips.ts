import {GpuOpCodes as Op} from '../gpu_opcodes';
import {GpuState, PrimitiveType} from '../gpu_state';
import {getResidentTexture, maxTexturePlaneTriangles, OptimizedBatchTransfer} from '../gpu_vertex';

function sameStripState(words: Uint32Array, first: number, next: number) {
    // Addresses and counts have already been resolved into the transfer.
    // Each strip retains its own four texture scale and offset registers.
    for (let i = 0; i < GpuState.contextSize / 4; i++) {
        if (words[first + i] === words[next + i]) continue;
        if (i !== Op.VADDR && i !== Op.PRIM && i !== Op.BASE && (i < Op.TEXSCALEU || i > Op.TEXOFFSETV)) return false;
    }
    return true;
}

// Only called for large strips already eligible for vertex pulling. The high
// byte selects the UV transform and the low 24 bits address the original
// vertex bytes, including any alignment gaps between batches.
export function joinUvStrips(buffer: ArrayBuffer, indices: Uint32Array, batches: OptimizedBatchTransfer[], slot: number, stride: number) {
    const first = batches[slot];
    if (slot + 1 >= batches.length || first.textureLow === first.textureHigh || first.mipmapRanges || getResidentTexture(first)) return;
    const words = new Uint32Array(buffer);
    let end = slot + 1, total = first.indexCount;
    // Reserve 0xff for the shader's rejected vertex sentinel.
    for (; end < batches.length && end - slot < 255; end++) {
        const batch = batches[end];
        if (batch.primType !== PrimitiveType.TriangleStrip || batch.immediate || batch.indexCount <= maxTexturePlaneTriangles + 2 ||
            batch.textureLow !== first.textureLow || batch.textureHigh !== first.textureHigh ||
            batch.clutLow !== first.clutLow || batch.clutHigh !== first.clutHigh || batch.mipmapRanges || getResidentTexture(batch) ||
            batch.dataLow < batches[end - 1].dataHigh || batch.dataHigh - first.dataLow > 0x1000000 ||
            !sameStripState(words, first.stateOffset >>> 2, batch.stateOffset >>> 2)) break;
        total += 2 + (total & 1) + batch.indexCount;
    }
    if (end === slot + 1) return;

    const joined = new Uint32Array(total);
    const uv = new Int32Array((end - slot) * 4);
    let pos = 0;
    for (let i = slot; i < end; i++) {
        const batch = batches[i];
        const address = ((i - slot) << 24) + batch.dataLow - first.dataLow;
        const src = (batch.stateOffset >>> 2) + Op.TEXSCALEU;
        for (let n = 0; n < 4; n++) uv[(i - slot) * 4 + n] = words[src + n] << 8;
        if (pos) {
            // Degenerate connectors restart every strip with even winding.
            joined[pos] = joined[pos - 1];
            pos++;
            const next = address + indices[batch.indexLow] * stride;
            joined[pos++] = next;
            if (pos & 1) joined[pos++] = next;
        }
        const size = batch.dataHigh - batch.dataLow;
        for (let n = batch.indexLow; n < batch.indexHigh; n++) {
            const offset = indices[n] * stride;
            if (offset + stride > size) return;
            joined[pos++] = address + offset;
        }
    }
    return {joined, uv, last: batches[end - 1], skipped: end - slot - 1};
}
