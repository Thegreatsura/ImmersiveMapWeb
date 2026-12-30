// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

/// <reference types="node" />
// Node's fs reads the package's asset: the package's own types are the browser's.

import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { CloudMask } from "./cloud-mask.ts";

const faceCount = 6;

/** The texel the test's cube holds at a place: every one its own value. */
const texelAt = (level: number, face: number, row: number, column: number): number => (level * 64 + face * 16 + row * 4 + column + 1) & 0xff;

/**
 * A KTX 1 cube of one channel as the format writes it: the header, then a
 * level each with its size of one face, the faces padded to four bytes and
 * each of their rows too.
 */
function ktxCube(size: number, levelCount: number, options: { keyValueBytes?: number; internalFormat?: number; faces?: number; height?: number } = {}): Uint8Array {
  const keyValueBytes = options.keyValueBytes ?? 0;
  const bytes: number[] = [0xab, 0x4b, 0x54, 0x58, 0x20, 0x31, 0x31, 0xbb, 0x0d, 0x0a, 0x1a, 0x0a];
  const u32 = (value: number) => bytes.push(value & 0xff, (value >>> 8) & 0xff, (value >>> 16) & 0xff, (value >>> 24) & 0xff);
  // endianness, glType (unsigned byte), glTypeSize, glFormat (red), glInternalFormat, glBaseInternalFormat.
  for (const value of [0x04030201, 0x1401, 1, 0x1903, options.internalFormat ?? 0x8229, 0x1903]) u32(value);
  // pixelWidth, pixelHeight, pixelDepth, numberOfArrayElements, numberOfFaces, numberOfMipmapLevels, bytesOfKeyValueData.
  for (const value of [size, options.height ?? size, 0, 0, options.faces ?? faceCount, levelCount, keyValueBytes]) u32(value);
  for (let i = 0; i < keyValueBytes; i++) bytes.push(0xee);
  for (let level = 0; level < levelCount; level++) {
    const width = Math.max(1, size >> level);
    const rowByteLength = Math.ceil(width / 4) * 4;
    u32(rowByteLength * width);
    for (let face = 0; face < faceCount; face++) {
      for (let row = 0; row < width; row++) {
        for (let column = 0; column < rowByteLength; column++) bytes.push(column < width ? texelAt(level, face, row, column) : 0xee);
      }
    }
  }
  return Uint8Array.from(bytes);
}

describe("CloudMask", () => {
  test("reads every level of a cube with the padding of its rows taken out", () => {
    // Faces of 4, 2 and 1: the rows of the two smallest levels are padded to four bytes.
    const mask = CloudMask.read(ktxCube(4, 3))!;
    expect(mask.size).toBe(4);
    expect(mask.levels.map((level) => level.byteLength)).toEqual([4 * 4 * 6, 2 * 2 * 6, 6]);
    mask.levels.forEach((texels, level) => {
      const width = 4 >> level;
      for (let face = 0; face < faceCount; face++) {
        for (let row = 0; row < width; row++) {
          for (let column = 0; column < width; column++) {
            expect(texels[(face * width + row) * width + column], `level ${level} face ${face} row ${row} column ${column}`).toBe(texelAt(level, face, row, column));
          }
        }
      }
    });
  });

  test("reads a width that is no multiple of four, a file with key and value data, and one in the middle of a buffer", () => {
    const odd = CloudMask.read(ktxCube(6, 3))!;
    expect(odd.levels.map((level) => level.byteLength)).toEqual([6 * 6 * 6, 3 * 3 * 6, 6]);
    expect(odd.levels[0]![(2 * 6 + 5) * 6 + 5]).toBe(texelAt(0, 2, 5, 5));
    expect(odd.levels[1]![(5 * 3 + 2) * 3 + 2]).toBe(texelAt(1, 5, 2, 2));
    const keyed = CloudMask.read(ktxCube(4, 3, { keyValueBytes: 8 }))!;
    expect(keyed.levels[2]![5]).toBe(texelAt(2, 5, 0, 0));
    const file = ktxCube(4, 3);
    const buffer = new Uint8Array(file.byteLength + 7);
    buffer.set(file, 3);
    expect(CloudMask.read(buffer.subarray(3, 3 + file.byteLength))).toEqual(CloudMask.read(file));
  });

  test("a file with fewer levels than the whole chain holds what it has, and one that names none holds the widest", () => {
    expect(CloudMask.read(ktxCube(4, 2))!.levels.length).toBe(2);
    const widest = ktxCube(4, 1);
    // numberOfMipmapLevels, the twelfth field after the identifier.
    new DataView(widest.buffer).setUint32(12 + 11 * 4, 0, true);
    expect(CloudMask.read(widest)!.levels.map((level) => level.byteLength)).toEqual([96]);
  });

  test("refuses what is no cube of one channel, and a file cut short", () => {
    const file = ktxCube(4, 3);
    expect(CloudMask.read(new Uint8Array(0))).toBeUndefined();
    expect(CloudMask.read(new TextEncoder().encode("not a KTX file at all, though as long as the header of one is, and longer"))).toBeUndefined();
    expect(CloudMask.read(ktxCube(4, 3, { internalFormat: 0x8058 })), "RGBA8").toBeUndefined();
    expect(CloudMask.read(ktxCube(4, 3, { faces: 1 })), "a flat picture").toBeUndefined();
    expect(CloudMask.read(ktxCube(4, 3, { height: 2 })), "faces that are not square").toBeUndefined();
    expect(CloudMask.read(ktxCube(4, 4)), "more levels than the faces have").toBeUndefined();
    expect(CloudMask.read(file.subarray(0, file.byteLength - 1)), "the last face cut").toBeUndefined();
    expect(CloudMask.read(file.subarray(0, 64 + 4 + 10)), "the first level cut").toBeUndefined();
    const bigEndian = file.slice();
    new DataView(bigEndian.buffer).setUint32(12, 0x01020304, true);
    expect(CloudMask.read(bigEndian)).toBeUndefined();
    const wrongSize = file.slice();
    new DataView(wrongSize.buffer).setUint32(64, 20, true);
    expect(CloudMask.read(wrongSize), "a level whose size is not its rows'").toBeUndefined();
  });

  test("reads the cover the package ships: a cube of 512 with its ten levels", () => {
    // Written by `npm run core` from ImmersiveMapCore's CLOUD_MASK.
    const file = new Uint8Array(readFileSync(new URL("../../../../assets/blue_marble_clouds.ktx", import.meta.url)));
    const mask = CloudMask.read(file)!;
    expect(mask.size).toBe(512);
    expect(mask.levels.map((level) => level.byteLength)).toEqual([512, 256, 128, 64, 32, 16, 8, 4, 2, 1].map((width) => width * width * 6));
    // The whole file is read: the header, a size a level, and the padding of the two smallest levels.
    const padded = [512, 256, 128, 64, 32, 16, 8, 4, 2, 1].reduce((sum, width) => sum + 4 + Math.ceil(width / 4) * 4 * width * 6, 64);
    expect(file.byteLength).toBe(padded);
    // A cover, not a blank: clear sky and thick cloud both.
    const widest = mask.levels[0]!;
    let [least, most] = [255, 0];
    for (const texel of widest) {
      if (texel < least) least = texel;
      if (texel > most) most = texel;
    }
    expect(least).toBeLessThan(16);
    expect(most).toBeGreaterThan(200);
    // The last level is the average of the planet, a face each: neither clear nor overcast.
    for (const texel of mask.levels[9]!) expect(texel > 0 && texel < 255).toBe(true);
  });
});
