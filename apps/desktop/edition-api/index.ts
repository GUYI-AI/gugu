// What edition code may use from the product is this directory: one entry per product module, so an edition loads no
// more than it names. An edition imports nothing else from the product, so removing or renaming a name an entry
// re-exports turns the public CI red. Add an entry when an edition needs one.
export type { SharedEdition } from './contract/shared'
