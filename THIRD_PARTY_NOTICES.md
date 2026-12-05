# Third-Party Notices

EVtivity includes third-party software and artwork under their own licenses. Package licenses ship with each package in `node_modules`. This file lists the works whose license asks for an attribution in the product.

## Avataaars (driver avatars)

The driver avatar generator renders the Avataaars style through DiceBear (`@dicebear/core`, MIT, and `@dicebear/styles`).

Remix of „Avataaars” (https://avataaars.com/) by „Pablo Stanley”, licensed under „Free for personal and commercial use” (https://avataaars.com/).

## libcbv2g

The ISO 15118 EXI codec in `packages/v2g-exi` is built from libcbv2g (Apache-2.0). See `packages/v2g-exi/NOTICE` and `packages/v2g-exi/LICENSE-libcbv2g`.

## Inter (UI font)

The CSMS and the driver portal bundle the Inter typeface through `@fontsource/inter` and serve it from their own origin. Copyright 2016 The Inter Project Authors (https://github.com/rsms/inter), licensed under the SIL Open Font License, Version 1.1 (https://openfontlicense.org).

## Invoice PDF fonts

Invoice templates embed the static TrueType files of their font family from `packages/services/assets/fonts/<family>/`. Every family is licensed under the SIL Open Font License, Version 1.1; each folder holds its licence (`OFL.txt`), and `packages/services/assets/fonts/SOURCES.md` lists the source, version and SHA-256 of every file.

- Noto Sans and Noto Serif 2.015: Copyright 2022 The Noto Project Authors (https://github.com/notofonts/latin-greek-cyrillic).
- Inter 4.1: Copyright (c) 2016 The Inter Project Authors (https://github.com/rsms/inter).
- Roboto 3.016: Copyright 2011 The Roboto Project Authors (https://github.com/googlefonts/roboto-classic).
- Open Sans 3.003: Copyright 2020 The Open Sans Project Authors (https://github.com/googlefonts/opensans).
- IBM Plex Sans 3.006: Copyright © 2017 IBM Corp. with Reserved Font Name "Plex".
- Source Serif 4 4.005: Copyright 2014 - 2023 Adobe (http://www.adobe.com/), with Reserved Font Name 'Source'.
- Merriweather 2.200: Copyright 2016 The Merriweather Project Authors (https://github.com/EbenSorkin/Merriweather), with Reserved Font Name "Merriweather".

## pdf.js (invoice preview)

The CSMS live invoice preview draws the PDF pages with `pdfjs-dist` (Mozilla pdf.js), licensed under the Apache License, Version 2.0. Copyright Mozilla Foundation.

## pdf-lib (invoice letterhead)

The invoice letterhead is checked and laid under invoice pages with `@cantoo/pdf-lib`, a fork of pdf-lib by Andrew Dillon, licensed under the MIT License.
