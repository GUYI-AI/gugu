import { useSyncExternalStore, type ComponentType, type ReactNode } from "react"
import { readEffectiveHostTheme, subscribeToHostTheme } from "@renderer/lib/theme/host-theme"
import { brand, subscribeBrand, type Brand } from "./brand"

/** The brand, rendered again when light and dark change too: its marks are picked per theme while rendering (inTheme). */
export function useBrand(): Brand {
  useSyncExternalStore(subscribeToHostTheme, readEffectiveHostTheme)
  return useSyncExternalStore(subscribeBrand, brand)
}

/** What the edition layer draws in the places that take an organization picture. */
export interface BrandViews {
  /**
   * The sign-in page left side. It fills the side and places `copy` (the lines under it), or leaves it out;
   * without a picture of the organization it renders `fallback`, the app own.
   */
  LoginSide?: ComponentType<{ copy: ReactNode; fallback: ReactNode }>
  /** An empty page picture; renders `fallback` without a picture of the organization. */
  EmptyPicture?: ComponentType<{ className: string; fallback: ReactNode }>
}

let views: BrandViews = {}
/** Registered once, when the edition starts. */
export function setBrandViews(next: BrandViews): void { views = next }
export const brandViews = (): BrandViews => views
