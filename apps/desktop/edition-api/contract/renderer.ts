import type { ComponentType, ReactNode } from 'react'
import type { OwnServer } from '@gugu/core/cloud/ownServer'
import type { ContactUser } from '@gugu/core/shared/types/contacts'
import type { PageSpace } from '../../shared/account-process-mode'
import type { StoredLook } from '../../shared/brand-storage'
import type { AuthUser } from '@/store/auth'

/** What my menu shows for a managed account, above its own rows. */
export interface ManagedMenu {
  /** The usage row's credits: whose they are, the balance (undefined while reading, null when unreadable) and a note. */
  label: string
  balance: string | null | undefined
  note: string | null
  openUsage: () => void
  /** The organization's own entry: an icon at the foot of the sidebar, open or collapsed to the rail. */
  entry: { label: string; icon?: ReactNode; open: () => void }
}

/** The organization as a tab of its own on the phone, between 伙伴 and 我的. */
export interface PhoneTeamTab {
  /**
   * null only for an account without an organization: while the organization is still loading, return the entry — null
   * takes the tab away and sends a shown page of it back to 消息. `pending` is how many things wait for me there.
   * `shown`: the phone's shell is the one drawn. Elsewhere nothing shows the count, so it need not be fetched.
   */
  useEntry: (shown: boolean) => { label: string; pending: number } | null
  /**
   * The tab's page, kept mounted beside the other tabs. `active`: this tab is the one in view; a page left goes back to
   * its first page. `onPushedChange`: another of its pages covers the first one, and the shell puts the tab bar away.
   * The status bar's strip above the page takes `--phone-team-bg`, if the edition sets it on the phone shell.
   */
  Page: ComponentType<{
    active: boolean; onPushedChange: (pushed: boolean) => void
    /** Called as a page a link opened is closed: the person goes back to where they followed it. Does nothing otherwise. */
    leaveLink: () => void
  }>
}

/** What 「my menu」 can open besides signing an account in again. */
/** `enter`: sign in to one that already has me. */
export type JoinKind = 'enter' | 'create' | 'join'
export interface JoinOptions {
  label: string
  rows: readonly { kind: JoinKind; title: string; subtitle: string }[]
}
/** `address`: the one the person knows that account by (PageSpace.address), to fill its sign-in in with. */
export type SpaceDialogRequest = { kind: JoinKind } | { kind: 'sign-in'; space: { kind: PageSpace['kind']; address?: string } }

/** Extra text for an identity, placed by the shell. Only the card can contain controls. */
export interface IdentityDetailProps {
  id: string
  placement: 'heading' | 'sender' | 'list' | 'tree' | 'card'
  name?: string
  /** The name in the directory may differ from the local label. */
  directoryName?: string
  agent?: boolean
  phone?: boolean
}

/** The host supplies the real account actions and each surface's existing rows. */
export interface SpaceGroupProps {
  phone: boolean
  trigger: (open: boolean, toggle: () => void) => ReactNode
  add?: ReactNode
  rows: { id: string; title: string; row: (select: () => void) => ReactNode; select: (reviewed?: number | null) => void }[]
  busyCount: () => Promise<number | null>
}

/** A page above the workspace can move into its own desktop window and back. */
export interface WorkspacePanelProps {
  title: string
  onClose: () => void
  onEscape: () => boolean
  children: (controls: { detached: boolean; toggle: () => void; icon: ReactNode }) => ReactNode
}

export interface DirectoryMembers {
  /** People the account can reach through its organization, without being in its address book. */
  people: readonly ContactUser[]
  /** Their section on contact pages; null when there is none. `count` is undefined until read. */
  section: { title: string; count: number | undefined } | null
  /** Drawn where the members are listed: a failed read and its retry. */
  notice: ReactNode
}

/**
 * What an organization adds to one group: its own Agents, among the members and on offer, and what has to be settled
 * before people from outside come in.
 */
export interface OrganizationRoom {
  /** What its Agents are called: their section in the member list. */
  label: string
  /** Those in the group. `line` is their second line, in the list and on their card; `removable` whether this person may take them out. */
  agents: ReadonlyMap<string, { line: string | null; removable: boolean }>
  /** Those that could join. One with `denied` is listed with the reason and cannot be picked. */
  offers: readonly { contact: ContactUser; line: string | null; denied: string | null }[]
  /** Said of a person in the picker instead of their number. */
  personLine: (id: string) => string | undefined
  add: (id: string) => Promise<'joined' | 'pending_approval'>
  remove: (id: string) => Promise<void>
  /**
   * Asked once for everybody picked, before the first is added. Null: the person said no. Otherwise `go` are the ones to
   * add now, and `added` is called once they all were.
   */
  prepare: (ids: readonly string[]) => Promise<{ go: readonly string[]; added?: () => void } | null>
  /** The question `prepare` asks. */
  overlay: ReactNode
}

/** A choice on a group's management page, drawn as its other choices are. */
export type RoomChoice = ComponentType<{ title: string; description: string; value: string
  options: readonly (readonly [value: string, label: string])[]; onChange: (next: string) => void }>

/** One line of a profile: the profile passes its own way of drawing it. */
export type ProfileLine = ComponentType<{ label: string; value: ReactNode }>

/** A request the edition has waiting for this account: a line of 「新的请求」 and of the bell, with one button. */
export interface EditionRequest {
  /** Stable while the request waits. */
  id: string
  createdAt: string
  /** Who or what asks. `id` seeds the face. */
  from: { id: string; name: string }
  /** The one sentence that says what is asked. */
  line: string
  /** The button: its word, and the flow it opens. */
  action: { label: string; run: () => void }
}

export interface EditionRequests {
  /** Waiting ones only; an answered or withdrawn one is gone. Same array until it changes. */
  rows: readonly EditionRequest[]
  /** `loading` until first read, `error` while the last read failed: the bell keeps its read marks over both. */
  status: 'loading' | 'ready' | 'error'
  error: Error | null
  refresh: () => Promise<void>
}

/**
 * What the product shell asks of an edition in the renderer, grouped by surface. The shell asks by capability and never
 * which edition it is. The `use…` members are hooks: the shell calls them unconditionally.
 */
export interface RendererEdition {
  /** Which edition this is, for diagnostics only. ❌ Do not branch on it. */
  readonly id: string
  shell: {
    connectShelf?: (host:{
      choices: () => Promise<{app:string;name:string;version:string;installed:boolean;kind:string;needs:string[]}[]>
      capture: (source:{app:string;version:string;installed:boolean})=>Promise<string>
      versions: (app:string)=>Promise<string[]>
    }) => () => void
    connectDirectory?: (host: {
      devices: () => {id:string; name:string; online:boolean}[]
      subscribe: (listener:()=>void) => () => void
      pick: (id:string) => Promise<File[] | null>
      open?: (id:string) => Promise<{ files: File[]; read: () => Promise<File[]> } | null>
    }) => () => void
    /** An optional additional shelf, using the same installation and consent path as the main market. */
    useMarketShelf?: () => {
      label: string
      preinstall: string[]
      onResult: (id: string, result: string) => void
      read: (id: string) => Promise<{ team: string; name: string; app: string; version: string; archive: string; digest: string; preinstall: boolean }>
      Page: ComponentType<{
        query: string
        installed?: { id: string; version: string }[]
        choices?: { app: string; name: string; version: string; installed: boolean; kind?: string; needs?:string[] }[]
        capture: (source: { app: string; version: string; installed: boolean }) => Promise<string>
        install: (listing: string) => Promise<string>
      }>
    } | null
    /** Whether the signed-in account's organization lets this phone's location be read. Throws when that cannot be told. */
    locationAllowed?: () => Promise<boolean>
    /** Starts what the edition listens to for as long as the window lives; returns the stop. */
    start: () => () => void
    /** Drawn over every signed-in page. */
    Overlays: ComponentType
    /** Desktop pages drawn over the main layout. */
    LayoutPages: ComponentType<{ Panel?: ComponentType<WorkspacePanelProps> }>
    /** Optional chrome for a managed account. */
    chrome?: { notification?: 'filters'; compactHeading?: boolean; senderProfile?: boolean }
    /**
     * The frame around the signed-in product for an account the edition serves itself (`aside` is drawn beside the
     * product, outside whatever the frame holds back); null: the shell's own frame, with first run.
     */
    accountFrame: (user: AuthUser) => ComponentType<{ user: AuthUser; aside: ReactNode; children: ReactNode }> | null
    useNavigation: (input: { mobile: boolean; openPhoneTab: (linked?: boolean) => void }) => void
    phoneTab?: PhoneTeamTab
  }
  login: {
    /**
     * The sign-in page's other way in: `pane` replaces the personal card while chosen; `footer` goes under the card.
     * `overlay` is drawn over the page whatever it shows, but not where the page itself is over a signed-in window,
     * which has `shell.Overlays`. `busy`: a personal sign-in is under way. `brand`: the phone page's own brand mark.
     * `personal`: opened to sign in a personal account, so the personal card is shown first.
     * `ownServer`: on a server the person typed, which one it is and the way back to the built-in one; a pane shows both.
     */
    useSignIn: (input: { busy: boolean; googleAvailable: boolean; personal?: boolean; brand?: ReactNode; ownServer?: { address: ReactNode; leave: ReactNode } }) => { pane: ReactNode; footer: ReactNode; overlay?: ReactNode }
    /**
     * What a typed server wears before sign-in, read from it without an account; null for the app's own look. Asked
     * once the person has chosen to connect to it. A refusal or a failure never holds the switch.
     */
    serverLook?: (server: OwnServer) => Promise<StoredLook | null>
    /**
     * A link pasted into the server address box that says which server it is for (an invitation): that server, and the
     * app's own form of the link, which goes along with the connect. null: the text is an address.
     */
    serverLink?: (text: string) => { server: string; link?: string } | null
  }
  account: {
    /** Whether an organization manages this account (sign-in, billing, peers), as the account itself says. */
    isManaged: (user: { accountKind?: string } | null | undefined) => boolean
    /** The same for the account shown, on an installation that serves managed accounts. */
    useManaged: () => boolean
    /** Top of the account page. */
    Membership: ComponentType
    /** How the shown account signs in, on the account page. `children` are the personal methods; an account that signs
     * in another way gets its own in their place. */
    SignInSection: ComponentType<{ children: ReactNode }>
  }
  settings: {
    /** Translation key of what an organization is called, on its row in the account switcher. */
    organizationLabelKey: string
    /**
     * Draws the settings row choosing the model that says what an Agent is busy with, for an account whose Agents say it.
     * Absent: no Agent does.
     */
    StatusLineSetting?: ComponentType<{ children: ReactNode }>
  }
  me: {
    SpaceGroup?: ComponentType<SpaceGroupProps>
    /** Null for an account that is not managed. */
    useMenu: (open: boolean) => ManagedMenu | null
    /** What the shown account is, for its row in the account switcher; null until known. */
    useShownSpace: () => PageSpace | null
    /**
     * A new sign-in for a space the shown account said it can reach (`PageSpace.reach`), made with that account's own
     * access token. Absent where no space is reached that way.
     */
    enterSpace?: (key: string, accessToken: string) => Promise<{ access_token: string; refresh_token: string }>
    /** Null when there is nothing to create or join. */
    useJoinOptions: () => JoinOptions | null
    /** The dialog for a create, join or organization sign-in request; null: the shell signs a personal account in. */
    SpaceDialog: ComponentType<{
      request: SpaceDialogRequest; onPersonal: () => void; onClose: () => void
      /** The server answered a sign-in at `address` that the account is disabled: its row says so from now on. */
      onDisabled: (address: string) => void
    }> | null
  }
  directory: {
    IdentityDetail?: ComponentType<IdentityDetailProps>
    useMembers: () => DirectoryMembers
    /**
     * What an organization says of a person or an Agent, on its profile card and contact page: lines drawn with `Line`,
     * none when there is nothing to say. Absent: no profile has any.
     */
    ProfileLines?: ComponentType<{ id: string; Line: ProfileLine }>
    /**
     * What an organization says of a person beside their name, on a group's member list and on the profile card opened
     * there; an Agent (`agentId`) asks about its owner. Draws nothing when there is nothing to say. Absent: no name has any.
     */
    MemberMark?: ComponentType<{ personId: string; agentId?: string }>
    /**
     * A hook. `agents`: the Agents seated now; `people`: those the picker offers who are not in the group, when one is
     * open. Null while there is no group, or its organization has nothing to say of it. Absent: no group has any.
     */
    useRoom?: (chatId: string | null, agents: readonly string[], people?: readonly string[]) => OrganizationRoom | null
    /** Under a group's invitation link while it is on: whom it lets in. */
    RoomLink?: ComponentType<{ chatId: string; Choice: RoomChoice }>
  }
  requests: {
    /** The same object until something in it changes. */
    useRequests: () => EditionRequests
  }
  usage: {
    /** The credits block of the usage page for a managed account. */
    Credits: ComponentType
  }
  links: {
    /** Takes a link `edition.isAccountLink` answered yes to. */
    open: (link: string) => void
  }
}
