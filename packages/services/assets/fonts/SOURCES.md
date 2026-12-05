# Invoice fonts

Static TrueType files of the invoice template fonts (`invoice-fonts.ts`). Every family is licensed under the SIL Open Font License, Version 1.1 (`<family>/OFL.txt`, checked against the licence text before adding). Each file comes unchanged from the official source below. The production bundles embed them (`scripts/build.mjs`).

## Noto Sans

- Version: 2.015
- Source: https://github.com/notofonts/latin-greek-cyrillic/releases/download/NotoSans-v2.015/NotoSans-v2.015.zip
- Files: `NotoSans/unhinted/ttf/` and `OFL.txt` of the release zip (Regular and Bold added earlier from the same release)

| File                      | SHA-256                                                            |
| ------------------------- | ------------------------------------------------------------------ |
| `NotoSans-Bold.ttf`       | `87cb2d84472a7d66da659ee47b6cdb9552326e8c128245231f191b6ac72529d9` |
| `NotoSans-BoldItalic.ttf` | `3d367743f371f28671d2764e911a53d7c20ec9b6aa8791d059e7090389fc52a5` |
| `NotoSans-Italic.ttf`     | `678288f868807d4d64a6f3b51466871d117d915780381ce9d0ed4b3bcbd06d37` |
| `NotoSans-Regular.ttf`    | `f3961a9cde016d41a4879aecda1474d3a36d6bf54fa0e4643de029cc2248b0e8` |
| `OFL.txt`                 | `cee9892f9f0cc8fe882c9e9537ee6a89621d86ee7ceaf70b02e2b2b1c25c061a` |

## Inter

- Version: 4.1 (font version 4.001)
- Source: https://github.com/rsms/inter/releases/download/v4.1/Inter-4.1.zip
- Files: `extras/ttf/` of the release zip; `OFL.txt` is its `LICENSE.txt`

| File                   | SHA-256                                                            |
| ---------------------- | ------------------------------------------------------------------ |
| `Inter-Bold.ttf`       | `288316099b1e0a47a4716d159098005eef7c0066921f34e3200393dbdb01947f` |
| `Inter-BoldItalic.ttf` | `948405a16cdc62701da5f4005ed068ca5f4d27061d98f7974ccfc37831d9581d` |
| `Inter-Italic.ttf`     | `bbc051dd204b5019a1aa0bc0ae2aa8a05ab13e7a3f979fa357631dc7feb6833a` |
| `Inter-Regular.ttf`    | `40d692fce188e4471e2b3cba937be967878f631ad3ebbbdcd587687c7ebe0c82` |
| `OFL.txt`              | `262481e844521b326f5ecd053e59b98c8b2da78c8ee1bdbb6e8174305e54935a` |

## Roboto

- Version: 3.016
- Source: https://github.com/googlefonts/roboto-3-classic/releases/download/v3.016/Roboto_v3.016.zip
- Files: `hinted/static/` of the release zip; `OFL.txt` from https://github.com/googlefonts/roboto-3-classic/blob/v3.016/OFL.txt (the zip carries no licence file)

| File                    | SHA-256                                                            |
| ----------------------- | ------------------------------------------------------------------ |
| `OFL.txt`               | `061402327a96aadb0bfb694a960ed289ecd38d383e396243831ab81feb109c41` |
| `Roboto-Bold.ttf`       | `44f13e570a8b3fc42240abfcb3d72fe298f3dd6a25db0c78d0c2495dbd0e9121` |
| `Roboto-BoldItalic.ttf` | `64576192b69a55031a916cbf8b30b74d38093a1a1bcf6e38760b6b8c2126889b` |
| `Roboto-Italic.ttf`     | `65e58214106ef45173620f4488006d80de2d666c773c4734148e1d41942cc72b` |
| `Roboto-Regular.ttf`    | `9f300202f482ad59f8b13bc3131a295744d14fd530fa3765a0a11ec87264d203` |

## Open Sans

- Version: 3.003
- Source: https://github.com/googlefonts/opensans/tree/6cbc400d4855abee59d85c4ed871d510399bce7b
- Files: `fonts/ttf/` and `OFL.txt` at commit 6cbc400d4855abee59d85c4ed871d510399bce7b (the repository has no releases)

| File                      | SHA-256                                                            |
| ------------------------- | ------------------------------------------------------------------ |
| `OFL.txt`                 | `01cd5ffb3a528c219a86e49a814c6c53bd8a69b9a3c305dd237074ba1c811af7` |
| `OpenSans-Bold.ttf`       | `27da758f4dcac9a65abe914c13b463b42982b9909bc65713424099f4810bd1e6` |
| `OpenSans-BoldItalic.ttf` | `d672a770037104b6af45e1336b3d3c1729c8aea940f81e010f5a8a7319c29a21` |
| `OpenSans-Italic.ttf`     | `93bc1bb6abf4e6b7c75d7131714061d5b57cc478abcabe4cb3519bb38fb917aa` |
| `OpenSans-Regular.ttf`    | `c53aceea2dcf5b4098099c0c4d0a061d17e178a049317b42a422b1a9f7f8eb59` |

## IBM Plex Sans

- Version: @ibm/plex-sans 1.3.6 (font version 3.006)
- Source: https://github.com/IBM/plex/releases/download/%40ibm%2Fplex-sans%401.3.6/ibm-plex-sans.zip
- Files: `ibm-plex-sans/fonts/complete/ttf/` of the release zip; `OFL.txt` is its `LICENSE.txt`

| File                         | SHA-256                                                            |
| ---------------------------- | ------------------------------------------------------------------ |
| `IBMPlexSans-Bold.ttf`       | `22f59d358e8b9b9fb38ac6ee26a7ea7263ffa1c89a9056c101acff5add91f5d6` |
| `IBMPlexSans-BoldItalic.ttf` | `701f8c2227fac11c2b010196b205307c30d7bd582b91a806461e7e963656cbe0` |
| `IBMPlexSans-Italic.ttf`     | `fbcfd6c96fb6188d3d65498e6f8e9719c2a3c0c2932e09255b01bd6d7c78ca12` |
| `IBMPlexSans-Regular.ttf`    | `b47ebd72b5ce53b60f909033ff84d6fc12358cc147e2981f8c321ad3f36246b6` |
| `OFL.txt`                    | `7e6b2818edbd8f6a01ae80641cc8f16a51080d08fb4e532be3a0b6f74adb07da` |

## Noto Serif

- Version: 2.015
- Source: https://github.com/notofonts/latin-greek-cyrillic/releases/download/NotoSerif-v2.015/NotoSerif-v2.015.zip
- Files: `NotoSerif/unhinted/ttf/` and `OFL.txt` of the release zip

| File                       | SHA-256                                                            |
| -------------------------- | ------------------------------------------------------------------ |
| `NotoSerif-Bold.ttf`       | `24ad531e6b05ddad8c3d89572d2c93eb86a6b74e652ce7ee3c3e171de68e84c3` |
| `NotoSerif-BoldItalic.ttf` | `1bc4f86502eaa368718f6192bee022ea9a703d5af1c18b7d291212657b63074a` |
| `NotoSerif-Italic.ttf`     | `c4b3c971741ecdb40f5a443bce754e8fe91efe761b6ea10c92be7c3597cdadc4` |
| `NotoSerif-Regular.ttf`    | `a15cfbbc1539d707115111d672d590a3d70d4f74b4c0a315956da20ae19a14e1` |
| `OFL.txt`                  | `cee9892f9f0cc8fe882c9e9537ee6a89621d86ee7ceaf70b02e2b2b1c25c061a` |

## Source Serif 4

- Version: 4.005
- Source: https://github.com/adobe-fonts/source-serif/releases/download/4.005R/source-serif-4.005_Desktop.zip
- Files: `source-serif-4.005_Desktop/TTF/`, `SourceSerif4-It.ttf` and `SourceSerif4-BoldIt.ttf` renamed to `-Italic` and `-BoldItalic`; `OFL.txt` is its `LICENSE.md`

| File                          | SHA-256                                                            |
| ----------------------------- | ------------------------------------------------------------------ |
| `OFL.txt`                     | `75784a295293a8992f5a8d99210566e0064a012e6dab6731305e3787f15896c7` |
| `SourceSerif4-Bold.ttf`       | `7cf4f4e1ad74f45058d5bc61716b82560442fbdcd9d3654d2dea96bf6c683d86` |
| `SourceSerif4-BoldItalic.ttf` | `7b215b37f8873f5579f3f8d2ded3ca7c588e2f435cd996605ebfc5befe2cd5eb` |
| `SourceSerif4-Italic.ttf`     | `9d2950a8f1da66e21502c35d646a1d2148e79f9ea43fd2158cf02f5232e7f430` |
| `SourceSerif4-Regular.ttf`    | `e5a4ee6a3d87bb9024796be390c6771e2a0eb1883dae25effaf57ca01668e24b` |

## Merriweather

- Version: 2.200
- Source: https://github.com/SorkinType/Merriweather/tree/4481226b336843648b5b2ee64f75737f262ded15
- Files: `fonts/ttf/` and `OFL.txt` at commit 4481226b336843648b5b2ee64f75737f262ded15 (the repository has no releases)

| File                          | SHA-256                                                            |
| ----------------------------- | ------------------------------------------------------------------ |
| `Merriweather-Bold.ttf`       | `a2fa4f57946c62036f79d9e8b4b642515001d65af1e6a98afc0b94bf669e3f11` |
| `Merriweather-BoldItalic.ttf` | `f9bf9c32fc1297711b7d309cee9c9ba10ebb00148f4ceda21760f4b1b7e3e8ef` |
| `Merriweather-Italic.ttf`     | `1f73096441117e56bd867a437188e98bcf8ae7dcc7f676980da2ed2b6b51554d` |
| `Merriweather-Regular.ttf`    | `10ec10d1f7a9b5f0eb1a964e06348ce20587d478c661ea36728cce7b57f3de1c` |
| `OFL.txt`                     | `a7ba785ad99b6eae0444ab89910e512d4af9865937fddbcb5c72c4f59f55d6ad` |
