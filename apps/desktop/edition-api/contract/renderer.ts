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

/** The kinds of thing a market has, one per tab. */
export type ShelfKind = 'agent' | 'app' | 'connector' | 'skill' | 'expert'

export interface ShelfChoice {
  kind: ShelfKind
  /** Which one it is, the same in every version of it. */
  app: string
  name: string
  version: string
  /** Of this account or computer, not the market's. */
  installed: boolean
  needs: string[]
  summary?: string
  icon?: string | null
  /** A skill of this computer's library: its folder. */
  skill?: string
}

/** A shelf beside the market's own on every tab of the market. */
export interface MarketShelf {
  label: string
  /**
   * New things come from this shelf only: `label` stands where the market's install buttons were. `allows`: the market
   * page itself is how this one is installed (an agent on the shelf), so it keeps its button.
   */
  only: { label: string; allows: (kind: ShelfKind, id: string) => boolean } | null
  /** Installed without being clicked, one after another. `asked`: the person asked for it and was let have it. */
  preinstall: { id: string; kind: ShelfKind; asked: boolean }[]
  onResult: (id: string, result: string) => void
  read: (id: string) => Promise<{ team: string; name: string; app: string; version: string; archive: string; digest: string; preinstall: boolean }>
  installExpert: (id: string) => Promise<string>
  /** Whether something installed came from this shelf (`publisher`: an App's; `id`: an App's, or an expert's market id). `fixed`: it cannot be removed. */
  mark: (item: { kind: 'app' | 'expert'; id: string; publisher?: string }) => { label: string; fixed: boolean } | null
  Page: ComponentType<{
    tab: ShelfKind
    query: string
    phone?: boolean
    /** The Apps on this device. */
    installed?: { id: string; version: string }[]
    /** `device`: one of `computers`, or this device. */
    install: (listing: string, device?: string) => Promise<string>
    /** The phone's: the computers a skill, a connector or a desktop App can go to. */
    computers?: { id: string; label: string; online: boolean }[]
    /** An agent's own page, which installs it. */
    openAgent?: (id: string) => void
    /** Starts a new agent with this expert (its market id); absent where none can be started. */
    useExpert?: (marketId: string, prompt?: string) => void
  }>
}

/** One thing the person did, as `shell.noteUse` is told it. */
export type ShellUse = { kind: 'read' } | { kind: 'app'; id: string; name: string }

/**
 * What the product shell asks of an edition in the renderer, grouped by surface. The shell asks by capability and never
 * which edition it is. The `use…` members are hooks: the shell calls them unconditionally.
 */
export interface RendererEdition {
  /** Which edition this is, for diagnostics only. ❌ Do not branch on it. */
  readonly id: string
  shell: {
    connectShelf?: (host: {
      /** What can be put on the extra shelf from here: the market's, and what this account and computer have of their own. */
      choices: () => Promise<ShelfChoice[]>
      /** The content of one, base64: an App's package, or an expert's JSON as an account installs it. Null: none is kept (an agent). */
      capture: (source: ShelfChoice) => Promise<string | null>
      /** An App's versions in the market, and what each says it changes. */
      versions: (app: string) => Promise<{ version: string; notes: string | null }[]>
    }) => () => void
    connectDirectory?: (host: {
      devices: () => {id:string; name:string; online:boolean}[]
      subscribe: (listener:()=>void) => () => void
      pick: (id:string) => Promise<File[] | null>
      open?: (id:string) => Promise<{ files: File[]; read: () => Promise<File[]> } | null>
    }) => () => void
    /**
     * Around the session page, which is its own React root: what `accountFrame` provides does not reach it. Gives that
     * tree what the edition's hooks read, with none of the frame's effects; renders its children for every account.
     */
    PageScope?: ComponentType<{ children: ReactNode }>
    /** An optional additional shelf, using the same installation and consent path as the main market. */
    useMarketShelf?: () => MarketShelf | null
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
    /**
     * The person used something: messages came into view, or they opened an App. For an edition that reports such use
     * to the organization; nothing of what was read or done is passed. Said as often as it happens. Absent: not kept.
     */
    noteUse?: (use: ShellUse) => void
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
     * there; an Agent asks about its owner. Draws nothing when there is nothing to say. Absent: no name has any.
     */
    MemberMark?: ComponentType<{ personId: string }>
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
