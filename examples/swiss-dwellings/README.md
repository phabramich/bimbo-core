# Swiss Dwellings · Building 18565

[Model in BIMbo format](18565.bim.json) · [Original dataset](https://doi.org/10.5281/zenodo.7788422) · [License](https://creativecommons.org/licenses/by/4.0/)

One building from site 11891, with 22 levels, 956 spaces, 116 dwellings and 1,140 openings. The model contains 6,802 entities. It is useful for testing selection, room schedules and comparisons between floors that look identical at first glance.

![Building 18565 in Studio, adapted from Swiss Dwellings by Matthias Standfest et al., CC BY 4.0](studio.jpg)

## Open offline

[Download the editable HTML file](https://github.com/phabramich/bimbo-core/releases/download/swiss-dwellings-18565/swiss-dwellings-18565.bimbo.html) and open it in a desktop browser. The file includes the model, editor and WebAssembly engine. No server or installation is required. Use **Save** before closing the tab.

## Open in Studio

After building the [CLI and viewer](../../README.md#try-it-locally), run these commands from the repository root.

```sh
db="$(mktemp -d)/swiss.db"
target/debug/bimbo --db "$db" import examples/swiss-dwellings/18565.bim.json --id sd18565
target/debug/bimbo --db "$db" serve --viewer-dir clients/viewer/dist --port 7418
```

Open [Building 18565](http://127.0.0.1:7418/?doc=sd18565). Try comparing the plans at +6.76 m and +23.50 m. The centres of openings `open:50737-281` and `open:50765-222` differ by about 21 mm in the source geometry. The data alone cannot tell us why.

## What was reconstructed

The source is a set of 2D footprints with heights in `geometries.csv`. The conversion fits wall axes to oriented rectangles, consolidates duplicate and nested boundaries and derives slab outlines from the union of space and boundary polygons. Eleven openings were adjusted by at most 7.66 mm to fit their hosts. The two openings above were left as recorded. Labels were translated into English. Entity IDs and space numbers retain source identifiers where available.

Slab thicknesses, material assemblies, colours, railing profiles and type assignments are illustrative. Stairwells and lifts are represented as spaces. The model omits flights of stairs, the roof, part of the parking deck cover, building services, reinforcement and furniture. The CLI accepts the model and reports 369 informational notices for openings near wall ends. Use it as a software test case, not as construction documentation.

## Attribution

Adapted from [Swiss Dwellings, version 3.0.0](https://doi.org/10.5281/zenodo.7788422), published by Archilyse AG on Zenodo in 2023. Authors are Matthias Standfest, Michael Franzen, Yvonne Schröder, Luis Gonzalez Medina, Yarilo Villanueva Hernandez, Jan Hendrik Buck, Yen-Ling Tan, Milena Niedzwiecka and Rachele Colmegna.

The dataset and this adapted model are distributed under [Creative Commons Attribution 4.0 International](https://creativecommons.org/licenses/by/4.0/). Keep this credit, the source and license links, and a description of changes with copies of the model. This directory contains no Archilyse software.

## Reusing the example

The [Zenodo record for v3.0.0](https://zenodo.org/records/7788422) identifies the data license as CC BY 4.0. [Sections 2–4](https://creativecommons.org/licenses/by/4.0/legalcode.en) permit redistribution and adaptation, including commercial use. This covers the dataset rights involved in sharing this converted building, rendering it in screenshots or adding a proposed design. Include the attribution above and describe your own changes. Do not imply that the authors endorse the design or restrict the rights granted by the license.

This permission concerns the dataset. It does not license the software that produced it or clear unrelated third-party rights.
