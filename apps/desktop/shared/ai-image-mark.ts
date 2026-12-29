// @@@ai-image-mark - the words a generated picture carries in its lower right corner where the installation declares
// `ai_content_label` (《人工智能生成合成内容标识办法》 art. 4). The window's canvas draws it (src/lib/files/imagePreview.ts);
// a server with no window draws it with sharp (electron/sessionpage/ai-image-label.ts).

/** "AI生成" in Noto Sans CJK SC (SIL OFL 1.1) as outlines, so no computer needs a font: 2856 x 927 units. */
export const AI_WORDS = 'M0 840H93L164 616H432L502 840H600L351 107H248ZM187 543 223 430C249 347 273 268 296 182H300C324 267 347 347 374 430L409 543ZM705 840H797V107H705ZM1136 16C1098 159 1033 298 951 387C970 397 1003 419 1018 432C1056 387 1091 330 1123 267H1360V488H1062V560H1360V815H952V888H1846V815H1438V560H1762V488H1438V267H1798V194H1438V0H1360V194H1156C1178 143 1197 88 1212 33ZM2441 1C2441 58 2443 115 2446 170H2025V451C2025 581 2016 754 1933 877C1951 886 1983 912 1996 927C2088 795 2103 593 2103 452V445H2286C2282 617 2277 681 2264 696C2256 705 2247 707 2232 707C2215 707 2172 707 2126 702C2138 721 2146 751 2147 772C2196 775 2242 775 2268 773C2295 770 2312 763 2328 744C2349 717 2354 632 2359 407C2359 397 2360 375 2360 375H2103V243H2451C2463 405 2487 553 2525 668C2459 744 2382 806 2293 853C2309 868 2336 899 2348 915C2425 869 2494 814 2555 748C2601 851 2661 913 2738 913C2815 913 2843 863 2856 692C2836 685 2808 668 2791 651C2785 784 2773 836 2744 836C2693 836 2648 779 2611 681C2685 585 2744 471 2787 340L2712 321C2680 422 2637 513 2583 593C2557 496 2538 377 2527 243H2848V170H2523C2520 115 2519 59 2519 1ZM2568 50C2632 83 2709 134 2747 170L2794 118C2755 84 2676 35 2613 4Z'
const WORDS_WIDTH = 2856
const WORDS_HEIGHT = 927
/** The lowest of the four characters (the Latin capitals): the height the standard's 5% is held against. */
const CHARACTER_HEIGHT = 733
/** GB 45438-2025 5.2: the words are no lower than 5% of the picture's shortest side. */
const SHARE_OF_SHORT_SIDE = 0.05
/** Around the words inside the dark plate, and between the plate and the picture's corner, in the words' units. */
const PADDING = 250, GAP = 300, RADIUS = 200

/** Colours of the picture's own pixels, not of the app: the same in any theme. */
export const AI_PLATE_FILL = '#000', AI_PLATE_OPACITY = 0.45, AI_WORDS_FILL = '#fff'

/** Where the plate and the words go on a picture of this size, in its pixels; `scale` turns the outlines' units into them. */
export function aiImageMark(width: number, height: number) {
  const scale = Math.ceil(Math.min(width, height) * SHARE_OF_SHORT_SIDE) / CHARACTER_HEIGHT
  const plateWidth = (WORDS_WIDTH + PADDING * 2) * scale, plateHeight = (WORDS_HEIGHT + PADDING * 2) * scale
  const x = width - plateWidth - GAP * scale, y = height - plateHeight - GAP * scale
  return {
    scale,
    plate: { x, y, width: plateWidth, height: plateHeight, radius: RADIUS * scale },
    words: { x: x + PADDING * scale, y: y + PADDING * scale },
  }
}
