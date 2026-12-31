// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

// For the tests: a GPU device that draws nothing and remembers what a pass
// was told, for what the subsystems decide on the CPU.

/** The flags of WebGPU the engine names, which Node has none of. */
const flags = {
  GPUBufferUsage: { COPY_DST: 8, INDEX: 16, VERTEX: 32, UNIFORM: 64, STORAGE: 128 },
  GPUColorWrite: { RED: 1, GREEN: 2, BLUE: 4, ALPHA: 8, ALL: 15 },
  GPUShaderStage: { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 },
  GPUTextureUsage: { COPY_SRC: 1, COPY_DST: 2, TEXTURE_BINDING: 4, STORAGE_BINDING: 8, RENDER_ATTACHMENT: 16 },
} as const;

export interface FakeBuffer {
  readonly label: string;
  readonly size: number;
  destroyed: boolean;
}

/** A texture as the device was asked for it, with whether it has been let go. */
export interface FakeTexture {
  readonly label: string;
  readonly width: number;
  readonly height: number;
  readonly format: GPUTextureFormat;
  destroyed: boolean;
}

export function makeFakeDevice(): { device: GPUDevice; buffers: FakeBuffer[]; textures: FakeTexture[]; writes: { buffer: FakeBuffer; data: ArrayBuffer }[] } {
  for (const [name, value] of Object.entries(flags)) (globalThis as Record<string, unknown>)[name] ??= value;
  const buffers: FakeBuffer[] = [];
  const textures: FakeTexture[] = [];
  const writes: { buffer: FakeBuffer; data: ArrayBuffer }[] = [];
  const named = (descriptor: { label?: string }) => ({ ...descriptor });
  const device = {
    limits: { maxStorageBufferBindingSize: 134217728 },
    createBuffer({ label = "", size }: GPUBufferDescriptor) {
      const bytes = new ArrayBuffer(size);
      const buffer = { label, size, destroyed: false, getMappedRange: () => bytes, unmap: () => undefined, destroy: () => void (buffer.destroyed = true) };
      buffers.push(buffer);
      return buffer;
    },
    createBindGroup: named,
    createBindGroupLayout: named,
    createPipelineLayout: named,
    createShaderModule: named,
    createRenderPipeline: named,
    createComputePipeline: named,
    createSampler: named,
    createTexture({ label = "", size, format }: GPUTextureDescriptor) {
      const [width = 1, height = 1] = size as number[];
      const texture = { label, width, height, format, destroyed: false, createView: () => ({ label }), destroy: () => void (texture.destroyed = true) };
      textures.push(texture);
      return texture;
    },
    queue: {
      writeTexture: () => undefined,
      writeBuffer(buffer: FakeBuffer & { getMappedRange(): ArrayBuffer }, offset: number, data: ArrayBuffer | ArrayBufferView, start = 0, count?: number) {
        const view = ArrayBuffer.isView(data) ? data : new Uint8Array(data);
        const stride = (view as Uint8Array).BYTES_PER_ELEMENT ?? 1;
        const from = view.byteOffset + start * stride;
        const written = view.buffer.slice(from, count === undefined ? view.byteOffset + view.byteLength : from + count * stride) as ArrayBuffer;
        new Uint8Array(buffer.getMappedRange()).set(new Uint8Array(written), offset);
        writes.push({ buffer, data: written });
      },
    },
  };
  return { device: device as unknown as GPUDevice, buffers, textures, writes };
}

/** One indexed draw as a pass was told it. */
export interface RecordedDraw {
  readonly pipeline: string;
  readonly indexBuffer: FakeBuffer;
  readonly indexFormat: GPUIndexFormat;
  readonly indexCount: number;
  readonly instanceCount: number;
  readonly firstIndex: number;
  readonly baseVertex: number;
  readonly dynamicOffset: number | undefined;
  readonly stencilReference: number;
}

/** One draw without indices as a pass was told it. */
export interface RecordedPlainDraw {
  readonly pipeline: string;
  readonly vertexCount: number;
  readonly instanceCount: number;
  readonly firstInstance: number;
  readonly dynamicOffset: number | undefined;
  readonly stencilReference: number;
}

export function makeFakePass(): { pass: GPURenderPassEncoder; draws: RecordedDraw[]; plainDraws: RecordedPlainDraw[] } {
  const draws: RecordedDraw[] = [];
  const plainDraws: RecordedPlainDraw[] = [];
  let pipeline = "";
  let indexBuffer: FakeBuffer | undefined;
  let indexFormat: GPUIndexFormat = "uint32";
  let dynamicOffset: number | undefined;
  let stencilReference = 0;
  const pass = {
    setPipeline: (p: { label: string }) => void (pipeline = p.label),
    setBindGroup: (_index: number, _group: unknown, offsets?: number[]) => {
      if (offsets !== undefined) dynamicOffset = offsets[0];
    },
    setVertexBuffer: () => undefined,
    setIndexBuffer: (buffer: FakeBuffer, format: GPUIndexFormat) => {
      indexBuffer = buffer;
      indexFormat = format;
    },
    setStencilReference: (reference: number) => void (stencilReference = reference),
    draw: (vertexCount: number, instanceCount = 1, _firstVertex = 0, firstInstance = 0) => void plainDraws.push({ pipeline, vertexCount, instanceCount, firstInstance, dynamicOffset, stencilReference }),
    drawIndexed: (indexCount: number, instanceCount = 1, firstIndex = 0, baseVertex = 0) => void draws.push({ pipeline, indexBuffer: indexBuffer!, indexFormat, indexCount, instanceCount, firstIndex, baseVertex, dynamicOffset, stencilReference }),
  };
  return { pass: pass as unknown as GPURenderPassEncoder, draws, plainDraws };
}
