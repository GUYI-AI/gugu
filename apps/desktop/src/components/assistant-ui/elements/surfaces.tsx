"use client";

export const paper = "bg-background border border-border/60 dark:bg-popover";

export const field = "bg-foreground/[0.04] dark:bg-foreground/[0.06]";

/**
 * design.md 的唯一 accent:streaming / running / connected / currently selected。
 * @@@live-accent (Refs #6105) —— 原来写死 `text-blue-500 dark:text-blue-400`,且全仓 0 消费点。
 * 现在消费 tokens.css 的 `--live`(亮 blue-500 / 暗 blue-400 同一档),并真正接到运行态上。
 */
// @@@live-accent (Refs #6104) — tokens.css 的 @theme 现在登记了 --color-live ⇒ `text-live`
// 是真 utility,不必再写任意值。会话页那半边(session/renderer/lib/ui/assistant-ui/surfaces.tsx)
// 一直就是这么写的,两半边从此同一个拼写。
export const live = "text-live";

export const mono = "font-mono text-[length:var(--font-caption)] tracking-tight";
