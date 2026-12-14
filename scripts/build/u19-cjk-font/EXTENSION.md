# Optional third shard (not part of the delivered two-shard kit)

Pinned source: [Noto Sans CJK SC variable TTF, Sans2.004](https://github.com/notofonts/noto-cjk/blob/523d033d6cb47f4a80c58a35753646f5c3608a78/Sans/Variable/TTF/NotoSansCJKsc-VF.ttf), TTF SHA-256 `990c807e79c25662a5a9ecf7f971baeb2bf2eab9a559e5ecf15cdfdb8561d21f`.

© 2014–2021 Adobe (http://www.adobe.com/), with Reserved Font Name “Source”, as stated in the source font’s copyright record. Original [OFL 1.1](https://github.com/notofonts/noto-cjk/blob/523d033d6cb47f4a80c58a35753646f5c3608a78/LICENSE) is copied in `gugu-hans-extended.OFL.txt`. The derivative is subsetted and renamed.

`gugu-hans-extended.font-face.css` is an additive rule, to append only when the optional shard is shipped alongside the existing pair. It includes only Han codepoints absent from both existing subsets, including U+20BB7 𠮷. The full 100–900 axis is retained. The preceding two-shard kit is unmodified. The one-glyph alternative is comparison-only; do not ship both alternatives, which would overlap.

This is coverage of the two pinned upstream fonts, not every Unicode Han character or ideographic variation sequence. No native platform has been built or rendered for this optional experiment.
