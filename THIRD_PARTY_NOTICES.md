# Third-party notices

SPOOLROOM keeps a local catalog of filament brands, lines and colors so that scanning a box or
picking from a list can fill in the details. The catalog is a cache: the server downloads the
sources below at runtime (Settings > Catalogs > Update now, and an automatic check about once a
week) and stores facts from them in its own SQLite database. None of the source files are
committed to this repository or shipped in the app image. Catalog rows are tagged with the source
they came from, and Settings > Catalogs shows each source, its license and its credit line.

The owner's own products, barcodes and edits always win over catalog data.

---

## Open Filament Database

- Data: https://api.openfilamentdatabase.org/json/all.json.gz (brands, materials, filament lines,
  color variants, sizes, GTINs, maker article numbers, weights, temperatures)
- Project: https://openfilamentdatabase.org (source: https://github.com/SimplyPrint/open-filament-database)
- License: MIT
- Credit (requested by the project): "Filament data from the Open Filament Database"
  (https://openfilamentdatabase.org). Missing or wrong filament? Add it at
  https://openfilamentdatabase.org

Brand logos from the Open Filament Database are not imported.

```
MIT License

Copyright © 2025 SimplyPrint ApS and the Open Filament Database contributors

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and
associated documentation files (the “Software”), to deal in the Software without restriction,
including without limitation the rights to use, copy, modify, merge, publish, distribute,
sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or
substantial portions of the Software.

THE SOFTWARE IS PROVIDED “AS IS”, WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT
NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND
NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES
OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN
CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
```

---

## SpoolmanDB

- Data: https://donkie.github.io/SpoolmanDB/filaments.json (manufacturers, materials, color names
  and hexes, net and empty spool weights, density, diameter, temperatures)
- Project: https://github.com/Donkie/SpoolmanDB
- License: MIT
- Note: community data. Hexes may be sampled from product photos and spool weights are community
  measurements. SPOOLROOM uses SpoolmanDB only for colors the other sources lack and to fill a
  missing density or empty spool weight; it never overrides a name or a hex from another source.

```
MIT License

Copyright (c) 2024 Donkie

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

---

## BambuStudio filament color table (provenance note)

- Data: https://raw.githubusercontent.com/bambulab/BambuStudio/master/resources/profiles/BBL/filament/filaments_color_codes.json
- Project: https://github.com/bambulab/BambuStudio (Bambu Lab)
- License of the repository: GNU Affero General Public License v3.0 (AGPL-3.0)

SPOOLROOM does not include, modify or redistribute this file or any other BambuStudio code. The
server fetches the file at runtime and keeps only individual facts about Bambu Lab's own products:
the product line (`fila_type`), the filament id (`fila_id`), the 5-digit color code
(`fila_color_code`), the English color name and the color hex. Translations and the undocumented
`color_code` field are not used. The hex in this table is Bambu Lab's store/marketing color; it is
never used as the AMS-reported color.

Bambu Lab, Bambu Studio and AMS are trademarks of their owners. SPOOLROOM is not affiliated with
Bambu Lab, SimplyPrint, the Open Filament Database or SpoolmanDB.

---

## ha-bambulab (test payloads)

- Project: https://github.com/greghesp/ha-bambulab
- License: MIT
- Used for: tests only. The printer report fixtures in `src/lib/printer-sync/__fixtures__/*.json`
  are adapted from ha-bambulab's mock payloads (`custom_components/bambu_lab/pybambu/mock_data/`
  and `tests/pybambu/`): serial numbers were replaced with fictional ones and network details
  removed. Each fixture names its source file in a `_source` field. No ha-bambulab code is copied;
  SPOOLROOM's report parser (`src/lib/printer-sync/`) is its own TypeScript.

```
MIT License

Copyright (c) 2023 ha-bambulab contributors

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and
associated documentation files (the "Software"), to deal in the Software without restriction,
including without limitation the rights to use, copy, modify, merge, publish, distribute,
sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or
substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT
NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND
NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES
OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN
CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
```

Bambu Lab, Bambu Studio and AMS are trademarks of their owners. SPOOLROOM is not affiliated with
the ha-bambulab project.

---

## Noto Sans CJK (Roku channel font)

- What: `roku/src/fonts/SpoolroomCJK-Regular.otf`, a subset of Noto Sans CJK SC Regular
  (release Sans2.004, https://github.com/notofonts/noto-cjk), made by
  `roku/scripts/subset-font.mjs` (12,617 characters; see `roku/README.md`, "Fonts"). Shipped
  inside the Roku channel zip only, never in the web app or its image.
- Copyright: © 2014-2021 Adobe (http://www.adobe.com/) (the font's own copyright notice, kept in
  the subset's name table).
- License: SIL Open Font License 1.1. The full license text is in `roku/src/fonts/OFL.txt`
  (copied from the release's LICENSE file), which the zip carries next to the font. The subset
  is a Modified Version under the OFL and is distributed under the same license, never sold by
  itself. The Noto CJK license declares no Reserved Font Name.

---

## Mona Sans (the web app's font)

- What: Mona Sans (https://github.com/github/mona-sans), the variable font from Google Fonts. `next/font`
  downloads it when the app is built, so it is part of the built app and of the prebuilt image, not
  of this repository.
- Copyright: © 2022 The Mona Sans Project Authors, with Reserved Font Name "Mona".
- License: SIL Open Font License 1.1, in full:

```text
Copyright 2022 The Mona Sans Project Authors (https://github.com/github/mona-sans), with Reserved Font Name "Mona"

This Font Software is licensed under the SIL Open Font License, Version 1.1.
This license is copied below, and is also available with a FAQ at:
https://openfontlicense.org


-----------------------------------------------------------
SIL OPEN FONT LICENSE Version 1.1 - 26 February 2007
-----------------------------------------------------------

PREAMBLE
The goals of the Open Font License (OFL) are to stimulate worldwide
development of collaborative font projects, to support the font creation
efforts of academic and linguistic communities, and to provide a free and
open framework in which fonts may be shared and improved in partnership
with others.

The OFL allows the licensed fonts to be used, studied, modified and
redistributed freely as long as they are not sold by themselves. The
fonts, including any derivative works, can be bundled, embedded, 
redistributed and/or sold with any software provided that any reserved
names are not used by derivative works. The fonts and derivatives,
however, cannot be released under any other type of license. The
requirement for fonts to remain under this license does not apply
to any document created using the fonts or their derivatives.

DEFINITIONS
"Font Software" refers to the set of files released by the Copyright
Holder(s) under this license and clearly marked as such. This may
include source files, build scripts and documentation.

"Reserved Font Name" refers to any names specified as such after the
copyright statement(s).

"Original Version" refers to the collection of Font Software components as
distributed by the Copyright Holder(s).

"Modified Version" refers to any derivative made by adding to, deleting,
or substituting -- in part or in whole -- any of the components of the
Original Version, by changing formats or by porting the Font Software to a
new environment.

"Author" refers to any designer, engineer, programmer, technical
writer or other person who contributed to the Font Software.

PERMISSION & CONDITIONS
Permission is hereby granted, free of charge, to any person obtaining
a copy of the Font Software, to use, study, copy, merge, embed, modify,
redistribute, and sell modified and unmodified copies of the Font
Software, subject to the following conditions:

1) Neither the Font Software nor any of its individual components,
in Original or Modified Versions, may be sold by itself.

2) Original or Modified Versions of the Font Software may be bundled,
redistributed and/or sold with any software, provided that each copy
contains the above copyright notice and this license. These can be
included either as stand-alone text files, human-readable headers or
in the appropriate machine-readable metadata fields within text or
binary files as long as those fields can be easily viewed by the user.

3) No Modified Version of the Font Software may use the Reserved Font
Name(s) unless explicit written permission is granted by the corresponding
Copyright Holder. This restriction only applies to the primary font name as
presented to the users.

4) The name(s) of the Copyright Holder(s) or the Author(s) of the Font
Software shall not be used to promote, endorse or advertise any
Modified Version, except to acknowledge the contribution(s) of the
Copyright Holder(s) and the Author(s) or with their explicit written
permission.

5) The Font Software, modified or unmodified, in part or in whole,
must be distributed entirely under this license, and must not be
distributed under any other license. The requirement for fonts to
remain under this license does not apply to any document created
using the Font Software.

TERMINATION
This license becomes null and void if any of the above conditions are
not met.

DISCLAIMER
THE FONT SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND,
EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO ANY WARRANTIES OF
MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT
OF COPYRIGHT, PATENT, TRADEMARK, OR OTHER RIGHT. IN NO EVENT SHALL THE
COPYRIGHT HOLDER BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY,
INCLUDING ANY GENERAL, SPECIAL, INDIRECT, INCIDENTAL, OR CONSEQUENTIAL
DAMAGES, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING
FROM, OUT OF THE USE OR INABILITY TO USE THE FONT SOFTWARE OR FROM
OTHER DEALINGS IN THE FONT SOFTWARE.
```

---

## Not used

- The community-maintained Google Sheet of Bambu GTINs has no license, so SPOOLROOM neither copies
  nor redistributes it.
- GS1 lookup services and commercial UPC databases are not queried.
