# Default sticker artwork: Twemoji

**Twemoji, Copyright 2019 Twitter, Inc. and other contributors.** The eight graphics are used under [Creative Commons Attribution 4.0 International](https://creativecommons.org/licenses/by/4.0/); see the bundled [license text](./Twemoji-LICENSE-GRAPHICS.txt). The [upstream licensing statement](https://github.com/twitter/twemoji/blob/7a3dad4a4da30497093dab22eafba135f02308e1/README.md#license) distinguishes the graphics license from the MIT license for code. No Twemoji code is included.

[Telegram Desktop lists Twemoji as an optional emoji set](https://github.com/telegramdesktop/tdesktop/blob/0dd1acb97c8657891ac95eaf5ca5797c1aec4629/Telegram/SourceFiles/chat_helpers/emoji_sets_manager.cpp#L44-L47). Gugu ships a selection from this same art family, **not** an official Telegram sticker pack. [Telegram's sticker platform](https://core.telegram.org/stickers) accepts packs by different creators; a public install link does not establish a license to redistribute their images. No affiliation or endorsement is implied.

## Files and changes

Source: [twitter/twemoji v14.0.2, commit `7a3dad4a`](https://github.com/twitter/twemoji/tree/7a3dad4a4da30497093dab22eafba135f02308e1/assets/72x72). Original 72 × 72 transparent PNGs, selected for use as compact static expression stickers. Gugu adds one PNG text chunk containing credit, the source URL and the license URL, so the credit travels with downloaded/sent attachments. The pixel data and all original chunks are unchanged. The bytes are base64-encoded together in the bundled catalog; rendering and producing a file do not contact any remote host.

| Catalog ID | Upstream file | Original bytes | Shipped PNG bytes |
| --- | --- | ---: | ---: |
| on-it | [1f440.png](https://github.com/twitter/twemoji/blob/7a3dad4a4da30497093dab22eafba135f02308e1/assets/72x72/1f440.png) | 1,024 | 1,296 |
| like | [1f44d.png](https://github.com/twitter/twemoji/blob/7a3dad4a4da30497093dab22eafba135f02308e1/assets/72x72/1f44d.png) | 778 | 1,050 |
| celebrate | [1f389.png](https://github.com/twitter/twemoji/blob/7a3dad4a4da30497093dab22eafba135f02308e1/assets/72x72/1f389.png) | 1,376 | 1,648 |
| thinking | [1f914.png](https://github.com/twitter/twemoji/blob/7a3dad4a4da30497093dab22eafba135f02308e1/assets/72x72/1f914.png) | 1,028 | 1,300 |
| thanks | [1f64f.png](https://github.com/twitter/twemoji/blob/7a3dad4a4da30497093dab22eafba135f02308e1/assets/72x72/1f64f.png) | 919 | 1,191 |
| love | [2764.png](https://github.com/twitter/twemoji/blob/7a3dad4a4da30497093dab22eafba135f02308e1/assets/72x72/2764.png) | 498 | 769 |
| laugh | [1f602.png](https://github.com/twitter/twemoji/blob/7a3dad4a4da30497093dab22eafba135f02308e1/assets/72x72/1f602.png) | 1,095 | 1,367 |
| launch | [1f680.png](https://github.com/twitter/twemoji/blob/7a3dad4a4da30497093dab22eafba135f02308e1/assets/72x72/1f680.png) | 1,064 | 1,336 |
| **Total** | **8 files** | **7,782** | **9,957** |

The catalog test pins each original PNG's SHA-256. To audit an entry, decode the catalog data, remove Gugu's single `tEXt` chunk with keyword `Copyright`, and compare the remaining bytes against the linked upstream PNG. To update, review the new revision's **graphics** license before replacing the files or hashes and keep both visible and embedded credits.
