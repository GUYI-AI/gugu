import { useSyncExternalStore, type ComponentType, type ReactNode } from "react"
import { brand, subscribeBrand, type Brand } from "./brand"

export const useBrand = (): Brand | null => useSyncExternalStore(subscribeBrand, brand)

/** What the edition layer draws in the places that take an organization picture. */
export interface BrandViews {
  /** The sign-in page left side, while brand() is set. It fills the side and places `copy` (the line under it), or leaves it out. */
  LoginSide?: ComponentType<{ copy: ReactNode }>
  /** An empty page picture; renders the fallback when the organization kept the app own. */
  EmptyPicture?: ComponentType<{ className: string; fallback: ReactNode }>
}

let views: BrandViews = {}
/** Registered once, when the edition starts. */
export function setBrandViews(next: BrandViews): void { views = next }
export const brandViews = (): BrandViews => views
