# Gugu Hans: all-available-Han review candidate, not released

Upstream: the Noto Sans SC variable TTF in [Google Fonts at a85815a42757630ce188fdad368c2dfc444d4773](https://github.com/google/fonts/tree/a85815a42757630ce188fdad368c2dfc444d4773/ofl/notosanssc). Original copyright and SIL OFL 1.1 are in `gugu-hans.OFL.txt`. Family, full names and PostScript ID are renamed for the derivative. All outputs keep wght 100–900. No Latin letters, emoji or other scripts; standard and fullwidth Chinese punctuation included.

- `gugu-hans.woff2`: single asset, full upstream-supported unified and compatibility ideographs plus ideographic zero and Chinese punctuation.
- `gugu-hans-common.woff2` plus `gugu-hans-rare.woff2`: disjoint equivalent repertoire; the first shard contains the official 3,500 plus product literals and punctuation, and the second only the remainder. Ship both if choosing shards. `gugu-hans.font-face.css` gives both exact ranges and relative src paths. Do not preload rare. A rare name can trigger its first lazy decode, but there are no network fetches when using assets bundled with the app.
- This is full coverage of the selected upstream Han repertoire, not a promise that every Unicode CJK extension/name is supported. Untested glyphs outside the upstream repertoire require explicit fallback; Latin and emoji remain system-rendered. Native WebViews and package size must be verified separately.

Rebuild using `build-full-han.py` with the parent directory's pinned requirements, upstream TTF, and previously verified common WOFF2. See `gugu-hans.build.json` for exact file sizes, input/output hashes and coverage.
