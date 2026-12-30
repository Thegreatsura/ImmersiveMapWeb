// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

/**
 * The cloud cover the globe's clouds are sampled from, the package's
 * `blue_marble_clouds.ktx` (ImmersiveMapCore's `CLOUD_MASK`, whose README in
 * `crates/map-assets/clouds` gives the format): a KTX 1 cube of one channel
 * with its mips, read here into texels a texture takes as they are.
 *
 * The file's rows are padded to four bytes, which only the levels narrower
 * than four texels show (a row of 2 and a row of 1), and so is each face.
 * The reader takes the padding out.
 */

/** The cloud cover shipped in the package. */
export const bundledCloudMaskURL = new URL("../../../../assets/blue_marble_clouds.ktx", import.meta.url).href;

export interface CloudMask {
  /** The width and the height of a face of the widest level, in texels. */
  readonly size: number;
  /**
   * A level each, the widest first: its six faces one after another in the
   * order +X, -X, +Y, -Y, +Z, -Z (the order of a cube texture's layers),
   * each its rows from the top with no padding, a byte a texel.
   */
  readonly levels: readonly Uint8Array[];
}

const identifier = [0xab, 0x4b, 0x54, 0x58, 0x20, 0x31, 0x31, 0xbb, 0x0d, 0x0a, 0x1a, 0x0a];
const headerByteLength = 64;
const littleEndian = 0x04030201;
const glR8 = 0x8229;
const faceCount = 6;

export const CloudMask = {
  /**
   * Reads a KTX 1 file holding a cube of one byte a texel (`GL_R8`),
   * little-endian, with any number of its mips. Returns `undefined` for
   * anything else, and for a file cut short.
   */
  read(bytes: Uint8Array): CloudMask | undefined {
    if (bytes.byteLength < headerByteLength || identifier.some((byte, index) => bytes[index] !== byte)) return undefined;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const field = (index: number): number => view.getUint32(identifier.length + index * 4, true);
    // The header's fields after the identifier: endianness, glType, glTypeSize,
    // glFormat, glInternalFormat, glBaseInternalFormat, pixelWidth,
    // pixelHeight, pixelDepth, numberOfArrayElements, numberOfFaces,
    // numberOfMipmapLevels, bytesOfKeyValueData.
    if (field(0) !== littleEndian || field(4) !== glR8) return undefined;
    const size = field(6);
    if (size === 0 || field(7) !== size || field(8) > 1 || field(9) > 1 || field(10) !== faceCount) return undefined;
    // A count of 0 asks the reader to make the mips: the file then holds the widest level alone.
    const levelCount = Math.max(field(11), 1);
    if (levelCount > Math.floor(Math.log2(size)) + 1) return undefined;

    let offset = headerByteLength + field(12);
    const levels: Uint8Array[] = [];
    for (let level = 0; level < levelCount; level++) {
      const width = Math.max(1, size >> level);
      const rowByteLength = Math.ceil(width / 4) * 4;
      if (offset + 4 > bytes.byteLength) return undefined;
      // Of a cube that is no array, the size of one face.
      const imageSize = view.getUint32(offset, true);
      offset += 4;
      if (imageSize !== rowByteLength * width) return undefined;
      const faceByteLength = Math.ceil(imageSize / 4) * 4;
      if (offset + faceByteLength * (faceCount - 1) + imageSize > bytes.byteLength) return undefined;
      const texels = new Uint8Array(width * width * faceCount);
      for (let face = 0; face < faceCount; face++) {
        for (let row = 0; row < width; row++) {
          const from = offset + row * rowByteLength;
          texels.set(bytes.subarray(from, from + width), (face * width + row) * width);
        }
        offset += faceByteLength;
      }
      levels.push(texels);
    }
    return { size, levels };
  },
} as const;
