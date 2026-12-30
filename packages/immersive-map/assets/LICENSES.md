# Third-party asset licenses

## The overview of the globe (overview.pmtiles)

`overview.pmtiles` is not kept here: `npm run core` writes it from ImmersiveMapCore (`crates/map-assets/overview`), whose README says how it is baked and records its digest. It holds the biomes of RESOLVE Ecoregions 2017 ([CC BY 4.0](https://creativecommons.org/licenses/by/4.0/); the map shows `Biomes © RESOLVE, CC BY 4.0` up to `OverviewSettings.creditMaximumZoom`) and the Natural Earth lakes and roads (public domain).

## The label text atlases (atlas.webp, atlas_thin.webp)

The text atlases and their metrics (`atlas.json`, `atlas_thin.json`) are not kept here: `npm run core` writes them from ImmersiveMapCore (`crates/map-assets/labels`), whose README names the fonts and the tools they are baked with and records their digests. They are rendered from Noto Sans, under the [SIL Open Font License 1.1](https://openfontlicense.org), Copyright 2022 The Noto Project Authors. An atlas rendered from the fonts is not itself a font, but the licence travels with it as a courtesy.

## The models' shared surfaces (surfaces-v1.bin)

`surfaces-v1.bin` is not kept here: `npm run core` writes it from ImmersiveMapCore (`crates/model-tile`), the materials the models of every building tile share.

## The clouds of the globe (blue_marble_clouds.ktx)

`blue_marble_clouds.ktx` is not kept here: `npm run core` writes it from ImmersiveMapCore (`crates/map-assets/clouds`), whose README says how it is made and records its digest. It is made of the [Blue Marble cloud composite](https://science.nasa.gov/earth/earth-observatory/the-blue-marble-true-color-global-imagery-at-1km-resolution/) by Reto Stöckli, NASA Goddard Space Flight Center, which is in the public domain. The map animates the archived picture. It is not the weather of today.

## POI sprites (poi_sprites.webp)

`poi_sprites.webp` and its layout `poi_sprites.json` are not kept here either: `npm run core` writes them from ImmersiveMapCore (`crates/map-assets/labels`), where they are rasterized from the [Maki](https://github.com/mapbox/maki) icon set (`bake/bake_poi_sprites.mjs`). Maki is by Mapbox and is released under [CC0 1.0 Universal](https://creativecommons.org/publicdomain/zero/1.0/). The release used is v8.0.1 (commit `9fa4d9df8ba25ce84190ecfb237a14d807e7dfbc`).

The Swift engine draws these sprites from SF Symbols, which browsers do not have. Each sprite uses the closest Maki icon instead. `poi_sprites.json` records the layout and the icon per cell.

| Cell | Sprite | Swift SF Symbol | Maki icon |
| ---: | --- | --- | --- |
| 0 | Restaurant | fork.knife | restaurant |
| 1 | Cafe | cup.and.saucer.fill | cafe |
| 2 | Bar | wineglass.fill | bar |
| 3 | Park | tree.fill | park |
| 4 | Museum | building.columns.fill | museum |
| 5 | Hospital | cross.case.fill | hospital |
| 6 | School | graduationcap.fill | college |
| 7 | Airport | airplane | airport |
| 8 | Stadium | sportscourt.fill | stadium |
| 9 | Hotel | bed.double.fill | lodging |
| 10 | Shopping | bag.fill | shop |
| 11 | GasStation | fuelpump.fill | fuel |
| 12 | Pharmacy | pills.fill | pharmacy |
| 13 | Viewpoint | binoculars.fill | viewpoint |
| 14 | Train | tram.fill | rail-light |
| 15 | Transit | bus.fill | bus |
| 16 | Parking | parkingsign | parking |
| 17 | Bank | banknote.fill | bank |
| 18 | Theatre | theatermasks.fill | theatre |
| 19 | Toilets | toilet.fill | toilet |
| 20 | Civic | building.2.fill | town-hall |
| 21 | Worship | hands.and.sparkles.fill | place-of-worship |
| 22 | Marker | none | none (the cell stays empty) |
