# ImmersiveMap Web

[![npm](https://img.shields.io/npm/v/@artembobkin/immersive-map?style=flat-square)](https://www.npmjs.com/package/@artembobkin/immersive-map) [![License](https://img.shields.io/github/license/artembobkin/ImmersiveMapWeb?style=flat-square)](LICENSE)

ImmersiveMap Web is a **WebGPU map** rendering engine for **web pages**, written in TypeScript with a Rust core compiled to WebAssembly. It is the browser version of [ImmersiveMap](https://github.com/artembobkin/ImmersiveMap), the Swift and Metal engine for Apple platforms.

**[Live demo](https://artembobkin.github.io/ImmersiveMapWeb/)** (a browser with WebGPU: Chrome, Edge, Safari 26).

<!-- The same views as the Swift engine's README, rendered by this engine in Chrome (scripts/screenshots.mjs). -->
<p align="center">
  <img src="Assets/readme-globe-europe.avif" width="100%" alt="The globe over Europe: biomes, the road network and the atmosphere">
</p>
<p align="center">
  <img src="Assets/readme-matterhorn.avif" width="49%" alt="The Matterhorn's summit on the terrain relief, with the hillshade and the mountain shadows">
  <img src="Assets/readme-zermatt-valley.avif" width="49%" alt="The valley of Zermatt from above, the relief under the land cover and the mountain air">
</p>
<p align="center">
  <img src="Assets/readme-manhattan.avif" width="49%" alt="Lower Manhattan with extruded buildings, shadows and street names">
  <img src="Assets/readme-rome.avif" width="49%" alt="The Roman Forum from a tilted camera, with the points of interest">
</p>
<p align="center">
  <img src="Assets/readme-moscow-city.avif" width="49%" alt="The towers of Moscow City over the Third Ring Road">
  <img src="Assets/readme-kremlin.avif" width="49%" alt="The Kremlin wall and the Saviour Tower from the model tiles">
</p>
<p align="center">
  <img src="Assets/readme-bolshoi.avif" width="49%" alt="The Bolshoi Theatre at street level, a 3D model standing in for the building">
  <img src="Assets/readme-paris-region.avif" width="49%" alt="Paris and its suburbs on the relief, with the route shields">
</p>
<p align="center">
  <img src="Assets/readme-san-francisco.avif" width="49%" alt="San Francisco's hills on the relief, toward the bay">
  <img src="Assets/readme-san-francisco-downtown.avif" width="49%" alt="Downtown San Francisco from above, with the points of interest">
</p>
<p align="center">
  <img src="Assets/readme-berlin-night.avif" width="49%" alt="Berlin Mitte in the dark palette">
  <img src="Assets/readme-avatars-shibuya.avif" width="49%" alt="Pins over Shibuya, making room for each other">
</p>
<p align="center">
  <img src="Assets/readme-scene-models-paris.avif" width="49%" alt="A 3D scene model by the Eiffel Tower">
  <img src="Assets/readme-avatars-globe.avif" width="49%" alt="Pins on the globe">
</p>

## Features

Built-in Protomaps vector tiles, your own tiles by address or from a PMTiles archive, offline maps from a PMTiles file your own site serves, a globe that unrolls into a flat map, terrain relief, map styling and colors, your own data as layers (GeoJSON zones, lines and points), DOM annotations, pins that make room for each other, a tile grid your users pick XYZ tiles on, 3D scene models (glTF, GLB and OBJ), 3D building models by address or from a PMTiles archive, tour and route video export, the whole look and every setting of the map in one style file.

## Documentation

The guides are on the website: **[immersivemap.dev/documentation](https://immersivemap.dev/documentation/web/getting-started/)**.

## Map Data

The map draws OpenStreetMap data. Out of the box it works online: the map loads the tiles in view from a hosted copy of the whole planet, each tile at an address of its own that Cloudflare's cache keeps. I host it as a public source for this library, so that you can see the map right away. You are free to host the tiles yourself, wherever you like: by address, or as a single [PMTiles](https://docs.protomaps.com/pmtiles/) file with no tile server, on any storage that serves HTTP range requests (R2, S3, a CDN, your own server). The 3D building models come from tiles of their own, read by address from the same host, and yours can come by address or from a PMTiles archive too, and the globe's biomes ship inside the package. To point the map at tiles you host, see [Setting up the tile source](https://immersivemap.dev/documentation/web/tile-source/).

The same map works with no outside network: serve a `.pmtiles` file from your own site and the map reads it from there (see [Offline maps](https://immersivemap.dev/documentation/web/tile-source/#offline-maps)).

## Quick Start

```ts
import { ImmersiveMap } from "@artembobkin/immersive-map";

const map = await ImmersiveMap.create({
  container: document.getElementById("map")!,
});
```

## Continuous route video

For a GPX track, pass your playback function to `exportRoute`. The app reads the track and interpolates the camera and pins. The recorder renders an MP4 offscreen, calling `sample` once per output frame even when tiles take longer to load. The example below follows a curve for 10 seconds, producing 300 frames at 30 fps.

```ts
import { ImmersiveMapCameraPosition, ImmersiveMapPin, ImmersiveMapTourVideoRecorder, PinImageFactory } from "@artembobkin/immersive-map";

const recorder = new ImmersiveMapTourVideoRecorder();
map.tourVideoRecorder = recorder;
const start = { latitude: 55.752, longitude: 37.6175 };
map.pins.add(ImmersiveMapPin.make({ id: 1, coordinate: start, image: PinImageFactory.number(1) }));

const video = await recorder.exportRoute({
  duration: 10,
  configuration: { codec: "h264", framesPerSecond: 30 },
  sample(seconds) {
    const t = seconds / 10;
    const latitude = start.latitude + 0.002 * Math.sin(Math.PI * t);
    const longitude = start.longitude + 0.01 * t;
    return {
      position: ImmersiveMapCameraPosition.make(latitude, longitude, 15, 0, Math.PI / 4),
      pins: [{ id: 1, coordinate: { latitude, longitude } }],
    };
  },
});
```

Frame `i` samples `i / framesPerSecond` seconds, starting at zero and stopping before `duration`. The last frame fills any fractional frame interval. The camera follows each supplied position under the map's usual limits. Pin moves apply immediately to copies of existing pins. Omit `pins` to keep them in place or set `configuration.includesPins` to `false` to leave them out.

Route videos include the map's resolved credits for each zoom, even if the page hides the badge. The existing `export(shots)` API keeps its tour timing and leaves attribution to the caller. Both methods require WebCodecs and support `recorder.cancel()`, `signal` and `recorder.onProgress`. Check codec availability with `ImmersiveMapTourVideoRecorder.supportedCodecs(configuration)`.

## Showing a new model of a building at once

A model tile holds the 3D models of many buildings, so a server needs some time to bake a changed one into it. A page that lets a person choose a building's model can show the choice before that: hide the old model by its id and stand the new one in its place as a scene model, then read the tiles again and take the stand-in away.

```ts
import { ImmersiveMapSceneModel } from "@artembobkin/immersive-map";

const standIn = { id: 1, source: "/models/new.glb", coordinate: { latitude: 55.752, longitude: 37.6175 } };

// Load the stand-in unseen, then show it and hide the old model in one frame.
map.sceneModels.add(ImmersiveMapSceneModel.make({ ...standIn, scale: 0 }));
await new Promise<void>((resolve) => {
  const stop = map.onFrame((frame) => {
    if (frame.pendingSceneModelMeshes > 0) return;
    stop();
    resolve();
  });
});
map.sceneModels.add(ImmersiveMapSceneModel.make(standIn));
map.setHiddenModelIDs(["way/123"]);

// The server has baked the tiles.
if ((await map.refreshModelTiles()) === "current") {
  map.setHiddenModelIDs([]);
  map.sceneModels.remove(standIn.id);
}
```

`refreshModelTiles` keeps the tiles in view on the screen until their new contents are on the GPU. Each is asked for by its ETag, so an unchanged tile is an HTTP 304 and is not loaded again. A host on another origin has to expose the header (`Access-Control-Expose-Headers: ETag`), or every tile in view is loaded whole. The new tile carries the model under the same id, so it stays hidden until the page clears the id, and nothing is drawn twice or missing. With `"incomplete"` some tile could not be read: keep the stand-in and call it again later. To drop the choice, clear the ids and remove the stand-in, with no refresh.

`refreshModelTiles({ requestHeaders })` sends other headers from then on. Changing `requestHeaders` in the settings refreshes the tiles in the same way.

`setLocalTiles` draws tiles the page has put together itself in place of the server's at the same addresses, model tiles and building tiles alike, so a page can show its own work before, or without, the server having it:

```ts
await map.setLocalTiles({
  models: [{ z: 16, x, y, bytes: modelTile }],
  buildings: [{ z: 16, x, y, bytes: buildingTile }],
});
```

Each call takes the place of the last, `setLocalTiles({})` gives every address back to the server, and what is drawn stays until the new tile is on the GPU.

## Installation

Add the package from npm:

```sh
npm install @artembobkin/immersive-map
```

## Requirements

- A browser with WebGPU: Chrome and Edge 113+, Safari 26+
- A secure context (HTTPS or `localhost`)
- A bundler such as Vite or webpack 5

## Attribution

The default map is built from open data, and three of its sources ask to be credited:

1. **OpenStreetMap**: the built-in vector tiles are OpenStreetMap data under ODbL, so "© OpenStreetMap" is required.
2. **RESOLVE Ecoregions 2017**: the biomes the engine paints under the land of the globe are under CC BY 4.0, so "Biomes © RESOLVE" is required while they are on screen.
3. **Mapterhorn**: the terrain the ground relief rises by is Mapterhorn's open elevation data, so "© Mapterhorn" is required while the relief is on screen.

The map's badge shows these credits on its own. The engine is MIT licensed, and its "Powered by ImmersiveMap" credit is not required.

## Contributing

ImmersiveMap is made and maintained by Artem Bobkin, as a single-maintainer project. Pull requests are accepted.

## License

ImmersiveMap Web is © Artem Bobkin, available under the MIT license. See [LICENSE](LICENSE).

## Support

Feel free to open an [issue](https://github.com/artembobkin/ImmersiveMapWeb/issues/new) with a question, a bug or an idea. I am happy to help.
