/**
 * fonts.ts — re-exports FontConfig and VariantMetrics
 * for backward compatibility.
 *
 * The canonical definitions now live in core/config.ts (alongside ChatConfig
 * and buildChatTheme) to avoid circular imports. Import from @core/config
 * directly when adding new code; these re-exports preserve existing importers.
 */

export type { FontConfig, VariantMetrics } from '@session-chat/core/config';
