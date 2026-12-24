// @@@region — which market this build is for. vite bakes it in from GUGU_REGION as `__GUGU_REGION__`: `cn` is the
// mainland China edition, unset is the one everyone else gets. Build time only, so whoever runs the app cannot switch
// it. Read it from here; ❌ `process.env.GUGU_REGION` or the constant itself.
declare const __GUGU_REGION__: string | undefined

export const CN_BUILD: boolean = typeof __GUGU_REGION__ === 'string' && __GUGU_REGION__ === 'cn'
