// Copyright (c) 2025-2026 Artem Bobkin.
// SPDX-License-Identifier: MIT

/**
 * The surfaces the models of every building tile share, a port of the Swift
 * `ModelTileSurfaces`: a library of materials no tile carries, one layer of
 * a texture array each, which a face of a model names by number (face code
 * 0x20 in model-tile.wgsl, the core's `CompactTile::SHARED_SURFACE`). A layer
 * a colour and a normal map both name is packed: the tint in its alpha and
 * the tangent-space normal in its colours.
 *
 * The library is the package's `surfaces-v1.bin`, written from the core
 * (`model_tile::SURFACES`): `IMSF`, a version byte, a count of layers, then
 * the raw DEFLATE of RGBA8 texels, one pyramid of 256 down to 1 texel a side
 * for each layer, largest first. It is read once a page and put on each
 * device that draws models. Until it is in, and when it cannot be read, the
 * models draw over one flat texel (`placeholderModelSurfaces`), so a face
 * that names a surface the texture does not have keeps its plain paint.
 */

/** The package's library. */
export const bundledModelSurfacesURL = new URL("../../../assets/surfaces-v1.bin", import.meta.url).href;

/** The texels a side of a layer's levels, largest first. */
const pyramid: readonly number[] = Object.freeze(Array.from({ length: 9 }, (_, level) => 256 >> level));
const pyramidBytes = pyramid.reduce((bytes, side) => bytes + side * side * 4, 0);

/** The library decoded: its layers' pyramids one after another. */
export interface ModelSurfacePixels {
  readonly layerCount: number;
  readonly pixels: Uint8Array<ArrayBuffer>;
}

/** The library of `file`, `undefined` for bytes that are not one this engine reads. */
export async function readModelSurfaces(file: Uint8Array<ArrayBuffer>): Promise<ModelSurfacePixels | undefined> {
  const magic = [0x49, 0x4d, 0x53, 0x46];
  if (file.byteLength <= 6 || magic.some((byte, i) => file[i] !== byte) || file[4] !== 1 || file[5] === 0) return undefined;
  const layerCount = file[5]!;
  const size = layerCount * pyramidBytes;
  let pixels: Uint8Array<ArrayBuffer>;
  try {
    const inflated = new Blob([file.subarray(6)]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
    pixels = new Uint8Array(await new Response(inflated).arrayBuffer());
  } catch {
    return undefined;
  }
  return pixels.byteLength === size ? { layerCount, pixels } : undefined;
}

/** One layer of one flat texel: no tint, and a normal that leaves the face's own. */
export function placeholderModelSurfaces(device: GPUDevice): GPUTexture {
  const texture = device.createTexture({ label: "shared model surfaces placeholder", size: [1, 1, 1], format: "rgba8unorm", usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
  device.queue.writeTexture({ texture }, Uint8Array.of(128, 128, 255, 255), { bytesPerRow: 4 }, [1, 1, 1]);
  return texture;
}

/** The decoded library of each address asked for, read once a page. */
const libraries = new Map<string, Promise<ModelSurfacePixels>>();

function library(url: string): Promise<ModelSurfacePixels> {
  let found = libraries.get(url);
  if (found === undefined) {
    found = (async () => {
      const response = await fetch(url);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const read = await readModelSurfaces(new Uint8Array(await response.arrayBuffer()));
      if (read === undefined) throw new Error("the file is not a library of surfaces this engine reads");
      return read;
    })();
    libraries.set(url, found);
    // A library that could not be loaded is asked for again by the next map.
    found.catch(() => libraries.delete(url));
  }
  return found;
}

export class ModelTileSurfaces {
  private texture: GPUTexture | undefined;
  private destroyed = false;

  /** Starts the load. `onLoaded` takes the library's texture once it is on the GPU. What cannot be loaded says why, and the models keep their plain paint. */
  constructor(
    private readonly device: GPUDevice,
    onLoaded: (texture: GPUTexture) => void,
    url: string = bundledModelSurfacesURL,
  ) {
    library(url).then(
      (surfaces) => {
        if (this.destroyed) return;
        this.texture = this.upload(surfaces);
        onLoaded(this.texture);
      },
      (error: unknown) => {
        if (!this.destroyed) console.error(`ImmersiveMap could not load the surfaces of its building models ${url}: ${String(error)}`);
      },
    );
  }

  destroy(): void {
    this.destroyed = true;
    this.texture?.destroy();
    this.texture = undefined;
  }

  private upload({ layerCount, pixels }: ModelSurfacePixels): GPUTexture {
    const { device } = this;
    const texture = device.createTexture({
      label: "shared model surfaces",
      size: [pyramid[0]!, pyramid[0]!, layerCount],
      format: "rgba8unorm",
      mipLevelCount: pyramid.length,
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
    let offset = 0;
    for (let layer = 0; layer < layerCount; layer++) {
      pyramid.forEach((side, mipLevel) => {
        device.queue.writeTexture({ texture, mipLevel, origin: [0, 0, layer] }, pixels, { offset, bytesPerRow: side * 4, rowsPerImage: side }, [side, side, 1]);
        offset += side * side * 4;
      });
    }
    return texture;
  }
}
