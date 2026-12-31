// lib.dom declares the WebGPU flag types but omits their namespace constants.
// https://gpuweb.github.io/gpuweb/#buffer-usage
export const enum GPUBufferUsage {
    MAP_READ = 1, MAP_WRITE = 2, COPY_SRC = 4, COPY_DST = 8, INDEX = 16, UNIFORM = 64, STORAGE = 128, QUERY_RESOLVE = 512,
}
export const enum GPUTextureUsage {
    COPY_SRC = 1, COPY_DST = 2, TEXTURE_BINDING = 4, STORAGE_BINDING = 8, RENDER_ATTACHMENT = 16,
}
export const enum GPUShaderStage { VERTEX = 1, FRAGMENT = 2 }
export const enum GPUMapMode { READ = 1, WRITE = 2 }
