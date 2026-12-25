import type { DirectoryMembers, RendererEdition } from '@gugu/edition-api/contract/renderer'

const nothing = () => null
const noMembers: DirectoryMembers = { people: [], section: null, notice: null }
const ownSpace = { kind: 'personal', name: null } as const

/** The personal edition: every account is its own, so each surface adds nothing. */
export const edition: RendererEdition = {
  id: 'personal',
  apps: { refusals: () => ({ all: null, apps: {} }), subscribe: () => () => {}, refresh: async () => {} },
  shell: {
    start: () => () => {},
    Overlays: nothing,
    LayoutPages: nothing,
    accountFrame: nothing,
    useNavigation: () => {},
  },
  login: { useSignIn: () => ({ pane: null, footer: null }) },
  account: {
    isManaged: () => false,
    useManaged: () => false,
    Membership: nothing,
    SignInMethods: nothing,
    Migration: nothing,
  },
  settings: { organizationLabelKey: '', OrganizationPage: nothing, useOrganizationName: () => undefined },
  me: {
    useMenu: nothing,
    useShownSpace: () => ownSpace,
    useJoinOptions: nothing,
    SpaceDialog: null,
  },
  directory: { useMembers: () => noMembers },
  usage: { Credits: nothing },
  links: { open: () => {} },
}
