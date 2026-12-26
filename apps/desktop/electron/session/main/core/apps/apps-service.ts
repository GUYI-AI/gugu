import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { activitySignal } from '../activity/signals';
import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  declaredContexts,
  EXTENSION_API_VERSION_MIN_SUPPORTED,
  isValidExtensionId,
  parseExtensionManifest,
  safeParseExtensionManifest,
  capabilityCovered,
  grantedReach,
  withCoveredCapabilities,
  type AgentReach,
  type ExtensionCapability,
  type ExtensionManifest,
} from '@shared/extensions/manifest';
import { APP_ORIGINS, keptRevocations, type AppOrigin, type ApprovedApp } from '@shared/extensions/upgrade';
import { appIdentityOf, appKey, type AppIdentity } from '@shared/extensions/app-identity';
import { resolveAppSettings, type AppSettings } from '@shared/extensions/app-settings';
import { requireAppPlatform } from '@shared/extensions/app-platforms';

import { z } from 'zod';
import { BINDING_ACTION_CAPABILITY, readUnreadBindings, unreadBindingKey, type ConversationBindingAction, type StoredUnreadBinding } from '@shared/extensions/unread-binding';
import { BUNDLE_SKIP_NAMES, type MarketInstallRecord } from '@shared/extensions/market';
import { appVariantsSchema, type AppVariants, type AppVariant } from '@shared/extensions/variants';
import { retryWindowsFileLock } from '@gugu/core/local/state/paths';
import { removeTreeSync } from '@main/core/utils/remove-tree';
import { log } from '@main/lib/logger';

/**
 * Inventory of installed task extensions. The extensions root holds one
 * directory per extension, named by its manifest id; what is installed is read
 * from that, and which of its files run from the record beside it (@@@app-installs). Refs #2374.
 *
 * This module stays free of electron imports: the root directory is injected
 * so the whole service is unit-testable against a temp dir. The app-level
 * singleton is created where the service is first consumed (controller).
 */

export const APP_MANIFEST_FILENAME = 'manifest.json';

/**
 * @@@app-installs - Files of an App are never changed or moved once installed, so sessions, programs and pages run from them
 * as they are, and an update never waits for one of them (Windows moves no folder a program works in).
 *
 * The first install is `<id>/`, and stays: it is the one a Gugu from before this knows. Each later one is a folder of its
 * own, `.installs/<id>/<name>/`, and `.current.json` says which runs now. That says it only over the `<id>/` it was written
 * for (`over`, its manifest's digest): an older Gugu that updates the App replaces `<id>/`, and then that one runs.
 * What nothing runs from any more goes at the next start, before any session (`sweepInstalls`).
 */
const INSTALLS_DIR = '.installs';
const CURRENT_FILENAME = '.current.json';
/** `folder`: null when the App is uninstalled and its files are not gone yet. */
interface CurrentInstall { folder: string | null; over: string }
const isCurrentInstall = (value: unknown): boolean => !!value && typeof value === 'object'
  && typeof (value as CurrentInstall).over === 'string'
  && ((value as CurrentInstall).folder === null || /^[0-9a-f]+$/.test(String((value as CurrentInstall).folder)));
/** Left in the Apps folder by an install a Gugu from before this did not finish. */
const UNFINISHED = /^\.(staging|trash)-/;

/**
 * Where withdrawn permissions are recorded, as `{ [extensionId]: host[] }`.
 *
 * A file rather than something derived from the bundle, because it holds what
 * the *user* decided and the bundle holds what the *author* asked for — an
 * upgrade rewrites the second and must not quietly overwrite the first. Kept
 * beside the bundles and dot-prefixed so the inventory scan (which reads
 * directories) never sees it, and pruned on uninstall so a reinstall does not
 * inherit a decision about an extension the user removed.
 */
const REVOCATIONS_FILENAME = '.revoked-permissions.json';

/**
 * Which installed extensions the user has switched off, as `extensionId[]`.
 *
 * "Off" sits between installed and uninstalled (owner, #5265: 可用/不可用 is its
 * own rung, and the workspace panel toggles it; uninstall stays in Settings). The
 * bundle stays on disk with its data and its consent; only activation is refused
 * and its tabs stop being offered. Same file discipline as the revocations: a
 * user decision kept beside the bundles, dot-prefixed so the scan never sees it,
 * pruned on uninstall.
 */
const DISABLED_FILENAME = '.disabled-extensions.json';
const SETTINGS_FILENAME = '.app-settings.json';

/**
 * The pages the person took out of the menus: `{ [extensionId]: tabName[] }`. The App keeps working, and a file or an agent
 * can still open them; only the rail, a task's 「+」 and the command list stop offering them. Pruned on uninstall.
 */
const HIDDEN_TABS_FILENAME = '.hidden-tabs.json';

/**
 * The Apps pinned to the far-left rail (its dock), `extensionId[]` in the order they show. This machine's only: an App is
 * installed on a machine, and what is not installed here cannot open here. Same file discipline, pruned on uninstall.
 */
const DOCK_FILENAME = '.dock.json';

/**
 * The market Apps that are not updated by themselves (owner 10-19: market Apps update by themselves, as VS Code's do): the
 * person switched it off, or installed an older version than the market gives this machine — VS Code's `pinned` and its
 * per-extension 「Auto Update」 are one switch here. `extensionId[]`; same file discipline, pruned on uninstall.
 */
const AUTO_UPDATE_OFF_FILENAME = '.auto-update-off.json';

/**
 * D-30 「给哪些 agent」, this computer's half: `{ [<publisher>/<id>]: 'here:all'[] }` (host-actions
 * `HERE_ALL`), by the App's identity as the chats' rows are (`chat.app_enablements`): another publisher's App under the same
 * id does not inherit them. An App with no entry was never chosen for, and reaches every agent here (125 10-06); an entry,
 * even an empty one, is what the person chose. This machine's only, like the install; pruned on uninstall.
 */
const GIVEN_HERE_FILENAME = '.given-here.json';

/**
 * Which installed extensions list their agent tools natively in new sessions, as `extensionId[]`
 * (#6615, D-10). Every other extension is `progressive`: its tools are reached through the catalog.
 * Same file discipline as the disabled list, pruned on uninstall.
 */
const FULL_DISCLOSURE_FILENAME = '.full-disclosure-extensions.json';

export type AppDisclosure = 'full' | 'progressive';

/**
 * #6646 (E-05) Where each installed extension came from, as `{ [extensionId]: origin }`. Kept from #6646 on,
 * so one installed before has no entry. Same file discipline as the revocations, pruned on uninstall.
 */
const ORIGINS_FILENAME = '.extension-origins.json';
/**
 * 摩擦单 F66 (统筹 06:16): who published each App installed from a chat or a folder — the person behind the card's sender
 * (an agent's owner; #7290, owner 10-17), or the account installing a folder — and their name, as
 * `{ [extensionId]: { id, name } }`. Half of the App's identity (app-identity.ts), kept from the install on: never read
 * off whoever is signed in later. An update from anyone else is asked about in full. Pruned on uninstall, like the origins.
 */
const PUBLISHERS_FILENAME = '.extension-publishers.json';
/**
 * #1931 Where in the market each App installed from it had its code (`MarketCodeSource`: repository, folder, commit), as
 * `{ [extensionId]: source }` — what the index said for the version installed, kept from the install on. The installed
 * record otherwise says only `market`. Written by every market install (an upstream switch carries it in its variant),
 * dropped when the App is installed from anywhere else or uninstalled; an App installed from the market before this was
 * kept has none. A compiled release's entry also keeps its verified proof (`release`: signed manifest, signature, key), so the
 * host can check it again later (market-release.ts); entries without one read as they always did.
 */
const MARKET_SOURCES_FILENAME = '.extension-market-sources.json';
const isReleaseProof = (value: unknown) => !!value && typeof value === 'object'
  && ['keyId', 'manifest', 'signature'].every((key) => typeof (value as Record<string, unknown>)[key] === 'string');
/**
 * Who made each conversation binding (#1927), as `{ [<owner>/<publisher>/<id>]: 'person' | { host: handle | null } }`: the
 * person in the App's permissions (their chooser, a pick or a removal), or the host itself for the retired assistant's App,
 * with the handle it wrote before retirement. Pruned on uninstall or publisher change, like the bindings.
 */
const BINDING_AUTHORS_FILENAME = '.conversation-binding-authors.json';
type BindingAuthor = 'person' | { host: string | null };
/**
 * API 61 (app-credentials.ts): the saved credential the person picked for an App on a website, App id → site → password
 * vault credential id. On this device only; forgotten on uninstall and when another publisher's App takes the id.
 */
const CREDENTIAL_CHOICES_FILENAME = '.credential-choices.json';
/** API 82 The scripts the person let an App run: App id → each text's sha256. Not in its data folder, which the App writes. */
const APPROVED_SCRIPTS_FILENAME = '.approved-scripts.json';

/** Who published an App installed from a chat or a folder (`PUBLISHERS_FILENAME`). */
export interface AppPublisher {
  id: string;
  /** As the identity directory names them; none for a folder's (nothing is read to install a folder). */
  name?: string;
}
/**
 * 「始终用它」(真源 §2.4, 主人 09-29): the App the person chose for one kind of file in one
 * context, `<context>:<suffix>` → tab kind (file-openers.ts `openWithKey`).
 */
const OPEN_WITH_FILENAME = '.open-with-defaults.json';
/** `<context>:<claim>` — a suffix (`.csv`) or, since 摩擦单 F82, a file name (`todo.md`, `todo-*.md`), lowercase. */
const OPEN_WITH_KEY = /^(session|chat):(\.[a-z0-9][a-z0-9.+-]*|[a-z0-9_*+-][a-z0-9._*+ -]{0,127})$/;

/**
 * What a bundle declares, plus a fingerprint of the file that declares it.
 *
 * The user consents to a permission list read off disk, and the install then
 * reads that file again. Carrying the fingerprint back is what ties the two
 * reads together: without it, a manifest edited while the confirm dialog is up
 * installs permissions that were never shown to anyone.
 */
export interface InspectedApp {
  manifest: ExtensionManifest;
  manifestDigest: string;
}

export interface InstalledApp {
  manifest: ExtensionManifest;
  /** Absolute path of the installed bundle directory. */
  rootDir: string;
  /** Fingerprint of the installed manifest — names this exact version (same value install checks). */
  manifestDigest: string;
}

/** A directory under the extensions root that is not a valid extension. */
interface InvalidAppDir {
  dirName: string;
  reason: string;
}

/** A binding declaration as a selection depends on it: its actions in any order are the same declaration (#1927). */
/** The stamp kept for `scope`, or a new one when the scope moved or the stamp was forgotten. */
function stampOf(stamps: Map<string, { scope: string; value: string }>, appId: string, scope: string): string {
  let stamp = stamps.get(appId);
  if (stamp?.scope !== scope) { stamp = { scope, value: randomUUID() }; stamps.set(appId, stamp); }
  return stamp.value;
}

function bindingDeclaration(bindings: NonNullable<ExtensionManifest['permissions']>['bindings']): string {
  return JSON.stringify(bindings?.map((binding) => ({
    ...binding, actions: [...binding.actions].sort(),
  })) ?? null);
}

/** Whether it is gone. Windows keeps a file a program still has open. */
async function removeFiles(target: string): Promise<boolean> {
  try {
    await fs.promises.rm(target, { recursive: true, force: true });
    return true;
  } catch (error) {
    log.warn('Files of an App nothing runs from could not be removed yet', { target, error });
    return false;
  }
}

function assertConsentedInstall(manifestDigest: string, consentedDigest: string): void {
  if (manifestDigest !== consentedDigest) {
    // The folder changed between being shown and being installed. Refuse
    // rather than install what nobody saw — asking again is cheap, and the
    // second ask shows whatever it says now.
    throw new Error(
      'This folder changed after its permissions were shown. Nothing was installed — open it again to review what it asks for now.'
    );
  }
}

function mergeInstallPermissions(previous: ExtensionManifest['permissions'], manifest: ExtensionManifest) {
  return {
    capabilities: [...new Set([...(previous?.capabilities ?? []), ...(manifest.permissions?.capabilities ?? [])])],
    network: [...new Set([...(previous?.network ?? []), ...(manifest.permissions?.network ?? [])])],
  };
}

/** Of an install, beside its files: the digest of the manifest that was agreed to, where the App comes from, and whose it is. */
type InstallAs = [consentedDigest: string, origin: AppOrigin, publisher?: AppPublisher, variant?: AppVariant, marketSource?: MarketInstallRecord];

export class AppsService {
  private readonly currentFile: JsonFile<Record<string, CurrentInstall>>;
  private readonly variantsFile: JsonFile<Record<string, AppVariants>>;
  private readonly grantsFile: JsonFile<Record<string, NonNullable<ExtensionManifest['permissions']>>>;
  private readonly settingsFile: JsonFile<Record<string, AppSettings>>;
  private readonly revocationsFile: JsonFile<Record<string, string[]>>;
  private readonly disabledFile: JsonFile<string[]>;
  private readonly fullDisclosureFile: JsonFile<string[]>;
  private readonly dockFile: JsonFile<string[]>;
  private readonly hiddenTabsFile: JsonFile<Record<string, string[]>>;
  private readonly autoUpdateOffFile: JsonFile<string[]>;
  private readonly givenHereFile: JsonFile<Record<string, string[]>>;
  private readonly originsFile: JsonFile<Record<string, AppOrigin>>;
  private readonly publishersFile: JsonFile<Record<string, AppPublisher>>;
  private readonly marketSourcesFile: JsonFile<Record<string, MarketInstallRecord>>;
  private readonly openWithFile: JsonFile<Record<string, string>>;
  private readonly unreadBindingsFile: JsonFile<Record<string, import('@shared/extensions/unread-binding').StoredUnreadBinding>>;
  private readonly bindingAuthorsFile: JsonFile<Record<string, BindingAuthor>>;
  private readonly credentialChoicesFile: JsonFile<Record<string, Record<string, string>>>;
  private readonly approvedScriptsFile: JsonFile<Record<string, string[]>>;
  private readonly unreadAuthorities = new Map<string, { scope: string; value: string }>();
  /** #1927 (42): who holds a binding's authority past one call (resource subscriptions), told when it may have changed. */
  private readonly bindingAuthorityListeners = new Set<(appId: string) => void>();
  private currentRead: { id: string | undefined; current: Record<string, CurrentInstall> } | undefined;
  private readonly digests = new Map<string, { id: string; digest: string }>();
  private readonly readings = new Map<string, { stamps: { file: string; stamp: FileStamp | null }[]; installed: InstalledApp }>();

  constructor(private readonly rootDir: string) {
    this.currentFile = jsonFile(rootDir, CURRENT_FILENAME, '{}', mapOf<CurrentInstall>(CURRENT_FILENAME, 'installs', isCurrentInstall));
    this.unreadBindingsFile = jsonFile(rootDir, '.conversation-unread-bindings.json', '{}', readUnreadBindings, 0o600);
    this.bindingAuthorsFile = jsonFile(rootDir, BINDING_AUTHORS_FILENAME, '{}', mapOf<BindingAuthor>(BINDING_AUTHORS_FILENAME, 'binding authors',
      (value) => value === 'person' || (!!value && typeof value === 'object' && Object.keys(value).length === 1
        && (typeof (value as { host?: unknown }).host === 'string' || (value as { host?: unknown }).host === null))), 0o600);
    this.credentialChoicesFile = jsonFile(rootDir, CREDENTIAL_CHOICES_FILENAME, '{}', mapOf<Record<string, string>>(CREDENTIAL_CHOICES_FILENAME, 'credential choices',
      (value) => !!value && typeof value === 'object' && !Array.isArray(value) && Object.values(value).every((id: unknown) => typeof id === 'string')), 0o600);
    this.variantsFile = jsonFile(rootDir, '.variants.json', '{}', (value) => Object.assign(Object.create(null) as Record<string, AppVariants>, z.record(z.string(), appVariantsSchema).parse(value)));
    this.grantsFile = jsonFile(rootDir, '.granted-permissions.json', '{}', (value) => z.record(z.string(), z.object({ capabilities: z.array(z.string()), network: z.array(z.string()) })).parse(value) as Record<string, NonNullable<ExtensionManifest['permissions']>>);
    this.settingsFile = jsonFile(rootDir, SETTINGS_FILENAME, '{}', readAppSettings, 0o600);
    this.revocationsFile = jsonFile(rootDir, REVOCATIONS_FILENAME, '{}', readRevocationsJson);
    this.disabledFile = jsonFile(rootDir, DISABLED_FILENAME, '[]', stringList(DISABLED_FILENAME, 'extension ids'));
    this.fullDisclosureFile = jsonFile(rootDir, FULL_DISCLOSURE_FILENAME, '[]', stringList(FULL_DISCLOSURE_FILENAME, 'extension ids'));
    this.dockFile = jsonFile(rootDir, DOCK_FILENAME, '[]', stringList(DOCK_FILENAME, 'App ids'));
    this.hiddenTabsFile = jsonFile(rootDir, HIDDEN_TABS_FILENAME, '{}', mapOf<string[]>(HIDDEN_TABS_FILENAME, 'hidden tab names', (tabs) => Array.isArray(tabs) && tabs.every((tab: unknown) => typeof tab === 'string')));
    this.approvedScriptsFile = jsonFile(rootDir, APPROVED_SCRIPTS_FILENAME, '{}', mapOf<string[]>(APPROVED_SCRIPTS_FILENAME, 'script digests',
      (value) => Array.isArray(value) && value.every((digest: unknown) => typeof digest === 'string')));
    this.autoUpdateOffFile = jsonFile(rootDir, AUTO_UPDATE_OFF_FILENAME, '[]', stringList(AUTO_UPDATE_OFF_FILENAME, 'App ids'));
    this.givenHereFile = jsonFile(rootDir, GIVEN_HERE_FILENAME, '{}', mapOf<string[]>(GIVEN_HERE_FILENAME, 'places',
      (value) => Array.isArray(value) && value.every((place: unknown) => typeof place === 'string')));
    this.originsFile = jsonFile(rootDir, ORIGINS_FILENAME, '{}', mapOf<AppOrigin>(ORIGINS_FILENAME, 'extension origins',
      (origin) => (APP_ORIGINS as readonly unknown[]).includes(origin)));
    this.publishersFile = jsonFile(rootDir, PUBLISHERS_FILENAME, '{}', mapOf<AppPublisher>(PUBLISHERS_FILENAME, 'extension publishers',
      (value) => !!value && typeof value === 'object' && typeof (value as AppPublisher).id === 'string' &&
        ['string', 'undefined'].includes(typeof (value as AppPublisher).name)));
    this.openWithFile = jsonFile(rootDir, OPEN_WITH_FILENAME, '{}', mapOf<string>(OPEN_WITH_FILENAME, 'file kinds to tabs',
      (tabKind) => typeof tabKind === 'string'));
    this.marketSourcesFile = jsonFile(rootDir, MARKET_SOURCES_FILENAME, '{}', mapOf<MarketInstallRecord>(MARKET_SOURCES_FILENAME, 'market sources',
      (value) => !!value && typeof value === 'object' && ['repo', 'path', 'commit'].every((key) => typeof (value as Record<string, unknown>)[key] === 'string')
        && ((value as MarketInstallRecord).release === undefined || isReleaseProof((value as MarketInstallRecord).release))));
  }

  /** Host-only scope. A handle is a reference, never a bearer credential. */
  conversationUnreadBinding(ownerId: string, appId: string, name: string): StoredUnreadBinding | null {
    const declaration = this.get(appId).manifest.permissions?.bindings?.[0];
    if (!this.isEnabled(appId) || !this.hasCapability(appId, 'chat:unread') || declaration?.name !== name) {
      throw Object.assign(new Error('This App has no unread grant for this binding'), { code: 'denied' });
    }
    const identity = this.identityOf(appId);
    if (!identity) throw Object.assign(new Error('The installed App has no verified publisher'), { code: 'denied' });
    const key = unreadBindingKey(ownerId, appKey(identity));
    const stored = this.unreadBindingsFile.read();
    const binding = Object.hasOwn(stored, key) ? stored[key]! : null;
    return binding?.name === name ? binding : null;
  }

  /**
   * Host-only (#1927): the same binding, for one more of its actions — declared on it, and that action's own capability
   * still granted (`chat:files`, `chat:draft`) on top of everything the unread grant needs. Refused
   * otherwise, as that is.
   */
  conversationBinding(ownerId: string, appId: string, name: string, action: Exclude<ConversationBindingAction, 'unread'>): StoredUnreadBinding | null {
    if (!this.isInstalled(appId)) throw Object.assign(new Error('This App is not installed'), { code: 'denied' });
    const declaration = this.get(appId).manifest.permissions?.bindings?.[0];
    if (!declaration?.actions.includes(action) || !this.hasCapability(appId, BINDING_ACTION_CAPABILITY[action])) {
      throw Object.assign(new Error(`This App has no "${action}" grant for this binding`), { code: 'denied' });
    }
    return this.conversationUnreadBinding(ownerId, appId, name);
  }

  /**
   * #1927 (42): hear that an App's binding authority may have changed — a grant, its enablement, an install or uninstall,
   * or the chosen conversation — after the change is written. The listener checks again what it holds; it is told, never
   * trusted with what changed.
   */
  onBindingAuthorityChanged(listener: (appId: string) => void): () => void {
    this.bindingAuthorityListeners.add(listener);
    return () => { this.bindingAuthorityListeners.delete(listener); };
  }

  private bindingAuthorityChanged(appId: string): void {
    queueMicrotask(() => { for (const listener of this.bindingAuthorityListeners) listener(appId); });
  }

  /** What the App's binding may do now: its declared actions whose capability is still granted. */
  conversationBindingActions(appId: string): ConversationBindingAction[] {
    const declared = this.get(appId).manifest.permissions?.bindings?.[0]?.actions ?? [];
    return declared.filter((action) => this.hasCapability(appId, BINDING_ACTION_CAPABILITY[action]));
  }

  /** Host-only stamp: a pending selection must not cross an installation or grant change. */
  conversationUnreadAuthority(ownerId: string, appId: string, name: string): string {
    const binding = this.conversationUnreadBinding(ownerId, appId, name);
    const scope = JSON.stringify([ownerId, appKey(this.identityOf(appId)!), this.get(appId).manifestDigest, name, binding?.handle ?? null]);
    return stampOf(this.unreadAuthorities, appId, scope);
  }

  private forgetAuthorities(appId: string): void {
    this.unreadAuthorities.delete(appId);
  }

  /** The person's pick or removal in App permissions, after validating membership. */
  setConversationUnreadBinding(ownerId: string, appId: string, name: string, chatId: string | null): void {
    this.conversationUnreadBinding(ownerId, appId, name);
    const key = unreadBindingKey(ownerId, appKey(this.identityOf(appId)!));
    const stored = this.unreadBindingsFile.read();
    if (chatId === null) delete stored[key];
    else stored[key] = { ownerId, name, chatId: z.string().uuid().parse(chatId), handle: randomUUID() };
    this.unreadBindingsFile.write(readUnreadBindings(stored));
    const authors = this.bindingAuthorsFile.read();
    authors[key] = 'person';
    this.bindingAuthorsFile.write(authors);
    this.forgetAuthorities(appId);
    this.bindingAuthorityChanged(appId);
  }

  private forgetConversationUnreadBindings(appId: string): void {
    const identity = this.identityOf(appId);
    if (!identity) return;
    const suffix = `/${appId}`;
    const stored = this.unreadBindingsFile.read();
    for (const key of Object.keys(stored)) if (key.endsWith(suffix)) delete stored[key];
    this.unreadBindingsFile.write(stored);
  }

  /** Who chose this App's bindings: forgotten with the App itself, or when another publisher's App takes its id. */
  private forgetBindingAuthors(appId: string): void {
    const suffix = `/${appId}`;
    const authors = this.bindingAuthorsFile.read();
    const kept = Object.keys(authors).filter((key) => !key.endsWith(suffix));
    if (kept.length === Object.keys(authors).length) return;
    this.bindingAuthorsFile.write(Object.fromEntries(kept.map((key) => [key, authors[key]!])));
  }

  /** The vault credential the person picked for this App on `site` (API 61), or null when they picked none. */
  credentialChoice(appId: string, site: string): string | null {
    const choices = this.credentialChoicesFile.read()[appId];
    return choices && Object.hasOwn(choices, site) ? choices[site]! : null;
  }

  setCredentialChoice(appId: string, site: string, credentialId: string | null): void {
    const stored = this.credentialChoicesFile.read();
    const choices = { ...stored[appId] };
    if (credentialId === null) delete choices[site];
    else choices[site] = credentialId;
    if (Object.keys(choices).length) stored[appId] = choices;
    else delete stored[appId];
    this.credentialChoicesFile.write(stored);
  }

  private forgetCredentialChoices(appId: string): void {
    for (const file of [this.credentialChoicesFile, this.approvedScriptsFile]) {
      const stored: Record<string, unknown> = file.read();
      if (!Object.hasOwn(stored, appId)) continue;
      delete stored[appId];
      file.write(stored as never);
    }
  }

  /** The digests of the scripts the person let this App run (API 82); a yes adds to them. */
  approvedScripts(appId: string): string[] {
    return this.approvedScriptsFile.read()[appId] ?? [];
  }

  approveScripts(appId: string, digests: readonly string[]): void {
    this.approvedScriptsFile.write({ ...this.approvedScriptsFile.read(), [appId]: [...new Set([...this.approvedScripts(appId), ...digests])] });
  }

  settings(appId: string): AppSettings {
    const stored = this.settingsFile.read();
    return resolveAppSettings(this.get(appId).manifest, Object.hasOwn(stored, appId) ? stored[appId] : {}, true);
  }

  setSettings(appId: string, input: unknown): AppSettings {
    const settings = resolveAppSettings(this.get(appId).manifest, input);
    this.settingsFile.write({ ...this.settingsFile.read(), [appId]: settings });
    return settings;
  }

  /**
   * Scans the extensions root. Invalid directories are reported, not silently
   * skipped — a corrupt bundle must be visible without bricking the rest.
   */
  list(): { extensions: InstalledApp[]; invalid: InvalidAppDir[] } {
    if (!fs.existsSync(this.rootDir)) return { extensions: [], invalid: [] };
    const apps: InstalledApp[] = [];
    const invalid: InvalidAppDir[] = [];
    for (const entry of fs.readdirSync(this.rootDir, { withFileTypes: true })) {
      // Dot-directories hold later installs, never inventory of their own.
      if (!entry.isDirectory() || entry.name.startsWith('.') || !this.installDir(entry.name)) continue;
      try {
        apps.push(this.readAppDir(entry.name));
      } catch (error) {
        invalid.push({
          dirName: entry.name,
          reason: error instanceof Error ? error.message : String(error),
        });
      }
    }
    apps.sort((a, b) => a.manifest.id.localeCompare(b.manifest.id));
    return { extensions: apps, invalid };
  }

  get(appId: string): InstalledApp {
    if (!isValidExtensionId(appId)) {
      throw new Error(`Invalid App id: ${appId}`);
    }
    if (!this.isInstalled(appId)) {
      throw new Error(`App not installed: ${appId}`);
    }
    return this.readAppDir(appId);
  }

  /** Whether a bundle is in place under this id (readable or not). */
  isInstalled(appId: string): boolean {
    return isValidExtensionId(appId) && this.installDir(appId) !== null;
  }

  /** The folder the App runs from now; null when it is not installed. */
  private installDir(appId: string): string | null {
    const first = path.join(this.rootDir, appId);
    if (!fs.existsSync(first)) return null;
    const current = this.current()[appId];
    if (!current || current.over !== this.digestOf(first)) return first;
    if (current.folder === null) return null;
    const dir = path.join(this.rootDir, INSTALLS_DIR, appId, current.folder);
    if (fs.existsSync(dir)) return dir;
    log.error('An App runs as first installed: its current files are gone', { extensionId: appId, dir });
    return first;
  }

  /** Read at every call of a page's bridge, so once per file: whatever writes it puts a new file there. */
  private current(): Record<string, CurrentInstall> {
    const id = fileStamp(path.join(this.rootDir, CURRENT_FILENAME))?.id;
    if (this.currentRead?.id === id && this.currentRead) return this.currentRead.current;
    try {
      this.currentRead = { id, current: this.readCurrent() };
      return this.currentRead.current;
    } catch (error) {
      log.error('Which files of each App are current cannot be read now; every App runs as first installed', { error });
      return {};
    }
  }

  /** Throws when it cannot be read: then nothing may be written over it, or removed by it. One that is no record starts over. */
  private readCurrent(): Record<string, CurrentInstall> {
    try { return this.currentFile.read(); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code) throw error;
      log.error('The record of which files of each App are current is damaged; every App runs as first installed', { error });
      return {};
    }
  }

  private writeCurrent(current: Record<string, CurrentInstall>): void {
    this.currentFile.write(current);
    this.currentRead = undefined;
  }

  /** Of the manifest in a folder; empty when it has none. Its files never change, only another folder can take its place. */
  private digestOf(dir: string): string {
    const file = path.join(dir, APP_MANIFEST_FILENAME), id = fileStamp(file)?.id;
    if (!id) return '';
    const known = this.digests.get(dir);
    if (known?.id === id) return known.digest;
    const digest = createHash('sha256').update(fs.readFileSync(file)).digest('hex');
    this.digests.set(dir, { id, digest });
    return digest;
  }

  /**
   * Reads and validates a bundle without installing it, so the install flow can
   * show what the extension is and which permissions it declares *before* the
   * user consents. Throws exactly what installFromDirectory would throw.
   */
  inspectDirectory(sourceDir: string): InspectedApp {
    const { manifest, manifestDigest } = this.validateSource(sourceDir);
    return { manifest, manifestDigest };
  }

  /**
   * Installs the extension whose bundle lives at sourceDir, over the one here if there is one. Nothing runs from the new
   * files until they are whole and `land` says so: an install that fails or dies before that leaves the App as it was,
   * and what it had put here goes at the next start (`sweepInstalls`).
   *
   * `consentedDigest` is the fingerprint `inspectDirectory` handed back with the
   * permission list the user agreed to. It is required rather than optional: the
   * check is only worth anything if no caller can install without it.
   */
  installFromDirectory(sourceDir: string, ...as: InstallAs): InstalledApp {
    const { source, landing } = this.beginInstall(sourceDir, as);
    // Symlinks are copied as links, never followed: dereferencing would pull
    // whatever a bundle points at — a key, someone's documents — into the
    // extension's own origin, where it is then served to the extension.
    fs.cpSync(source, landing, { recursive: true, dereference: false, verbatimSymlinks: true, ...(as[1] === 'fork' ? { filter: (file: string) => !BUNDLE_SKIP_NAMES.has(path.basename(file)) } : {}) });
    return this.land(landing, as);
  }

  /** The same for a package gugu unpacked itself, in its own data: the folder is moved in instead of copied, and is gone from where it was. */
  async installUnpacked(sourceDir: string, ...as: InstallAs): Promise<InstalledApp> {
    const { source, landing } = this.beginInstall(sourceDir, as);
    await retryWindowsFileLock(() => fs.promises.rename(source, landing));
    return this.land(landing, as);
  }

  /** Whether these files may be installed at all, before any is put anywhere. */
  private beginInstall(sourceDir: string, [consentedDigest, origin, , variant]: InstallAs): { source: string; landing: string } {
    const { source, manifest, manifestDigest } = this.validateSource(sourceDir);
    requireAppPlatform(manifest, 'desktop');
    this.requireInstallVariant(manifest.id, origin, this.origins(), this.variantsFile.read()[manifest.id], variant);
    assertConsentedInstall(manifestDigest, consentedDigest);
    const installs = path.join(this.rootDir, INSTALLS_DIR, manifest.id);
    fs.mkdirSync(installs, { recursive: true });
    return { source, landing: path.join(installs, randomHex()) };
  }

  /** From here on this folder is the App. */
  private land(landing: string, [consentedDigest, origin, publisher, variant, marketSource]: InstallAs): InstalledApp {
    // Read what is there now, not where it came from: anything that rewrote the source since its digest was taken would
    // otherwise land unseen. The containment check inside also catches a manifest symlinked out of the bundle.
    //
    // ⚠️ Scope: this covers `manifest.json` and nothing else. It ties the
    // install to *the permissions the user agreed to*, which is what the
    // consent was about — it is not a signature over the code. Two folders
    // with identical manifests and different code are interchangeable here,
    // by design: nobody was shown the code either way.
    const text = readManifestText(landing);
    assertConsentedInstall(createHash('sha256').update(text).digest('hex'), consentedDigest);
    const manifest = parseExtensionManifest(parseManifestJson(text, landing));
    // Read the withdrawal record up front. It is written after the bundle lands,
    // and reading it can throw — doing that afterwards would report a failed
    // install for one that already happened: the new bundle on disk, the caller
    // told it failed, the session never reconfigured, the screen never refreshed.
    const revocations = this.revocationsFile.read();
    const origins = this.origins();
    const publishers = this.publishers();
    const marketSources = this.marketSourcesFile.read();
    const approval = this.installApproval(manifest, origin, publisher);
    const variants = this.variantsFile.read();
    const variantState = variants[manifest.id];
    const current = this.readCurrent();
    const before = this.installDir(manifest.id);
    // The first install (none of this id here) is where an App's own choices count; read up front, like the withdrawals.
    const firstInstall = before ? null : { full: this.fullDisclosureFile.read(), dock: this.dock() };
    if (before && variantState) this.cacheVariant(manifest.id, variantState.active, before);
    const first = path.join(this.rootDir, manifest.id);
    if (fs.existsSync(first)) {
      current[manifest.id] = { folder: path.basename(landing), over: this.digestOf(first) };
      this.writeCurrent(current);
    } else {
      if (Object.hasOwn(current, manifest.id)) {
        delete current[manifest.id];
        this.writeCurrent(current);
      }
      fs.renameSync(landing, first);
    }
    this.retainInstallRevocations(manifest, approval.approved, revocations);
    origins[manifest.id] = origin;
    this.originsFile.write(origins);
    this.recordInstallMarketSource(manifest.id, marketSources, origin, variant, marketSource);
    // A package from a chat or a folder has a publisher; one installed without (preinstalled, market: gugu's) has none.
    if (publisher) publishers[manifest.id] = { ...publisher };
    else delete publishers[manifest.id];
    this.publishersFile.write(publishers);
    this.recordInstallGrants(manifest.id, approval);
    if (variant) {
      variants[manifest.id] = { active: variant.name, variants: [...(variantState?.variants ?? []).filter((entry) => entry.name !== variant.name), variant] };
      this.variantsFile.write(variants);
    }
    this.applyFirstInstallDefaults(manifest, firstInstall);
    const installed = this.get(manifest.id);
    this.forgetAuthorities(manifest.id);
    if (approval.resetUnreadBinding) this.forgetConversationUnreadBindings(manifest.id);
    this.bindingAuthorityChanged(manifest.id);
    if (origin !== 'preinstalled') activitySignal({ event_id: randomUUID(), kind: firstInstall ? 'app.installed' : 'app.replaced',
      object_id: manifest.id, app_version: manifest.version, occurred_at: Date.now() });
    return installed;
  }

  private installApproval(manifest: ExtensionManifest, origin: AppOrigin, publisher?: AppPublisher) {
    const identity = appIdentityOf({ manifest, origin, publisher });
    const grants = this.grantsFile.read();
    const previousIdentity = this.identityOf(manifest.id);
    const previousBinding = this.list().extensions.find((entry) => entry.manifest.id === manifest.id)?.manifest.permissions?.bindings;
    const resetUnreadBinding = !identity || !previousIdentity || appKey(identity) !== appKey(previousIdentity)
      || bindingDeclaration(previousBinding) !== bindingDeclaration(manifest.permissions?.bindings);
    const previous = previousIdentity && identity && appKey(previousIdentity) === appKey(identity)
      ? grants[appKey(identity)] ?? this.list().extensions.find((entry) => entry.manifest.id === manifest.id)?.manifest.permissions
      : undefined;
    const approved = mergeInstallPermissions(previous, manifest);
    return { identity, previousIdentity, grants, approved, resetUnreadBinding };
  }

  private requireInstallVariant(id: string, origin: AppOrigin, origins: Record<string, AppOrigin>,
    variantState: AppVariants | undefined, variant: AppVariant | undefined): void {
    if (variantState && !variant) throw new Error(`App ${id} has variants; install its upstream version or switch a named variant.`);
    if (variant && variant.name !== 'upstream' && !variantState) throw new Error(`App ${id} has no upstream variant; fork it with app_create first.`);
    // A preinstalled App's id is gugu's: a folder, market or chat package claiming it would replace
    // part of gugu (and be put back at the next start anyway).
    if (origins[id] === 'preinstalled' && origin !== 'preinstalled') {
      throw new Error(`"${id}" is a preinstalled App; another package cannot replace it.`);
    }
  }

  private retainInstallRevocations(manifest: ExtensionManifest, approved: NonNullable<ExtensionManifest['permissions']>,
    revocations: Record<string, string[]>): void {
    // No install restores a withdrawal; only the person does, in settings (`keptRevocations`).
    const kept = keptRevocations(revocations[manifest.id] ?? [], { ...manifest, permissions: approved });
    if ((revocations[manifest.id] ?? []).length !== kept.length) {
      if (kept.length > 0) revocations[manifest.id] = kept;
      else delete revocations[manifest.id];
      this.revocationsFile.write(revocations);
    }
  }

  private recordInstallMarketSource(id: string, marketSources: Record<string, MarketInstallRecord>, origin: AppOrigin,
    variant: AppVariant | undefined, marketSource: MarketInstallRecord | undefined): void {
    // The upstream of an App with forks carries where its code is in its variant record.
    const fromMarket: MarketInstallRecord | undefined = origin === 'market' ? marketSource ?? (variant?.name === 'upstream' && variant.repo ? { repo: variant.repo, path: variant.path, commit: variant.commit } : undefined) : undefined;
    if (fromMarket || Object.hasOwn(marketSources, id)) {
      if (fromMarket) {
        const { keyId, manifest: signedManifest, signature } = fromMarket.release ?? {};
        marketSources[id] = { repo: fromMarket.repo, path: fromMarket.path, commit: fromMarket.commit,
          ...(keyId && signedManifest && signature ? { release: { keyId, manifest: signedManifest, signature } } : {}) };
      }
      else delete marketSources[id];
      this.marketSourcesFile.write(marketSources);
    }
  }

  private recordInstallGrants(id: string, { identity, previousIdentity, grants, approved }: ReturnType<AppsService['installApproval']>): void {
    // Another publisher's App under this id replaces it (I2): what the one replaced was given here and agreed to goes with it,
    // never left keyed by an identity nothing is installed under (a later install of that one would bring it back unasked).
    if (previousIdentity && identity && appKey(previousIdentity) !== appKey(identity)) {
      delete grants[appKey(previousIdentity)];
      this.setGivenHere(previousIdentity, null);
      this.forgetBindingAuthors(id);
      this.forgetCredentialChoices(id);
    }
    if (identity) grants[appKey(identity)] = approved;
    if (identity || previousIdentity) this.grantsFile.write(grants);
  }

  private applyFirstInstallDefaults(manifest: ExtensionManifest, firstInstall: { full: string[]; dock: string[] } | null): void {
    // From then on both are the person's: an upgrade over it changes neither, and uninstalling forgets both.
    if (firstInstall) {
      if (manifest.contributes.toolsListed && !firstInstall.full.includes(manifest.id)) {
        this.fullDisclosureFile.write([...firstInstall.full, manifest.id]);
      }
      // Owner 10-06「装之后应该自动 pin 吧」: an App with a page of its own goes on the rail (`setDock`'s rule), whoever
      // installed it — a preinstalled one too. The workspace only opens files, so the same rule leaves it off.
      const ownPage = manifest.contributes.tabs.some((tab) => declaredContexts(tab).length === 0);
      if (ownPage && !firstInstall.dock.includes(manifest.id)) {
        this.dockFile.write([...firstInstall.dock, manifest.id]);
      }
    }
  }

  /** The union of declarations the person has approved for this identity, used by the existing consent difference. */
  approvedManifest(id: string): ExtensionManifest {
    const manifest = this.get(id).manifest;
    const identity = this.identityOf(id);
    const permissions = identity ? this.grantsFile.read()[appKey(identity)] : undefined;
    // The installed version's binding was approved when it landed, so what is new is measured against it.
    const bindings = manifest.permissions?.bindings;
    return permissions ? { ...manifest, permissions: { ...permissions, ...(bindings ? { bindings } : {}) } } : manifest;
  }

  variants(id: string): AppVariants {
    this.get(id);
    return this.variantsFile.read()[id] ?? { active: 'upstream', variants: [] };
  }

  /** Only an inactive fork's registration/cache. Source, data, grants and the original stay. */
  removeVariant(id: string, name: string): { removed: true; warning?: string } {
    const variants = this.variantsFile.read();
    const state = this.variants(id);
    if (name === 'upstream' || !state.variants.some((variant) => variant.name === name)) throw new Error('Choose an installed fork; the original cannot be removed.');
    if (state.active === name) throw new Error('Switch to the original before removing this fork.');
    const dir = this.variantDirectory(id, name);
    variants[id] = { ...state, variants: state.variants.filter((variant) => variant.name !== name) };
    this.variantsFile.write(variants);
    try { removeTreeSync(dir); }
    catch (error) { return { removed: true, warning: `The fork registration was removed, but its cache could not be cleared: ${String(error)}` }; }
    return { removed: true };
  }

  variantDirectory(id: string, name: string): string {
    if (!isValidExtensionId(id)) throw new Error(`Invalid App id: ${id}`);
    appVariantsSchema.shape.active.parse(name);
    return path.join(path.dirname(this.rootDir), 'extension-variants', id, name);
  }

  /** Keep the installed upstream before creating the first fork. Never reads a new market version instead. */
  retainUpstream(id: string, variant: AppVariant): void {
    const variants = this.variantsFile.read();
    if (variants[id]) return;
    if (variant.name !== 'upstream') throw new Error('Expected the upstream variant');
    const installed = this.get(id);
    this.cacheVariant(id, variant.name, installed.rootDir);
    variants[id] = { active: 'upstream', variants: [variant] };
    this.variantsFile.write(variants);
  }

  cacheVariant(id: string, name: string, sourceDir: string): string {
    const target = this.variantDirectory(id, name);
    if (path.resolve(sourceDir) === target) return target;
    const staging = `${target}-${randomHex()}`;
    fs.mkdirSync(path.dirname(target), { recursive: true });
    try {
      fs.cpSync(sourceDir, staging, { recursive: true, dereference: false, verbatimSymlinks: true, filter: (source) => !BUNDLE_SKIP_NAMES.has(path.basename(source)) });
      removeTreeSync(target);
      fs.renameSync(staging, target);
    } finally {
      removeTreeSync(staging);
    }
    return target;
  }

  /** Who published each App installed from a chat (摩擦单 F66); throws on a file it cannot read, like the origins. */
  publishers(): Record<string, AppPublisher> {
    return this.publishersFile.read();
  }

  /** Who published an App installed here, and its id (app-identity.ts): what a chat's row names it by; null without one. */
  /**
   * Whether installing `id` as `identity` is a first install here (architecture §4.1, I2): not installed, or installed as
   * another publisher's App under the same id — that is another App, so it is asked about and gives what a first install
   * gives, never inherits what the one it replaces was given. The one reading of 「first install」.
   */
  isFirstInstallOf(id: string, identity: AppIdentity | null): boolean {
    if (!this.isInstalled(id)) return true;
    const previous = this.identityOf(id);
    return identity !== null && (previous === null || appKey(previous) !== appKey(identity));
  }

  /**
   * An installed App this build does not run because its manifest is for an older interface (App 模型 v2, owner 10-31: one
   * switch, nothing older runs): what that manifest says of it — its version, for the market to move it to one this build
   * runs, and the permissions and programs the person approved, so the move asks only for what is new (installPlan).
   * Null for anything else, a readable App included.
   */
  olderInterface(id: string): (ApprovedApp & { id: string; version: string }) | null {
    if (!this.isInstalled(id) || this.list().extensions.some((entry) => entry.manifest.id === id)) return null;
    const raw = readManifestJson(this.installDir(id)!) as { id?: unknown; version?: unknown; apiVersion?: unknown } & Pick<ApprovedApp, 'permissions' | 'contributes'>;
    if (raw.id !== id || typeof raw.version !== 'string' || typeof raw.apiVersion !== 'number' || raw.apiVersion >= EXTENSION_API_VERSION_MIN_SUPPORTED) return null;
    const identity = this.identityOf(id);
    return { id, version: raw.version, apiVersion: raw.apiVersion, contributes: raw.contributes, permissions: (identity ? this.grantsFile.read()[appKey(identity)] : undefined) ?? raw.permissions ?? {} };
  }

  identityOf(id: string): AppIdentity | null {
    return appIdentityOf({ manifest: { id }, origin: this.origins()[id], publisher: this.publishers()[id] });
  }

  /** D-30: this computer's places the App of this identity is given at, or null when the person never chose (every agent). */
  givenHere(app: AppIdentity): string[] | null {
    return this.givenHereFile.read()[appKey(app)] ?? null;
  }

  /** The person's choice of this computer's places for an App (the whole set; null forgets it, as an uninstall does). */
  setGivenHere(app: AppIdentity, places: readonly string[] | null): void {
    const given = this.givenHereFile.read();
    if (places === null) {
      if (!(appKey(app) in given)) return;
      delete given[appKey(app)];
    } else {
      given[appKey(app)] = [...new Set(places)];
    }
    this.givenHereFile.write(given);
  }

  /** #6646 Where each installed extension came from; throws on a file it cannot read, like the revocations. */
  origins(): Record<string, AppOrigin> {
    return this.originsFile.read();
  }

  /** #1931 Where in the market an App installed from it had its code, and its verified release (`MARKET_SOURCES_FILENAME`); null when none was kept. */
  marketSource(appId: string): MarketInstallRecord | null {
    return this.marketSourcesFile.read()[appId] ?? null;
  }

  /**
   * An App gugu installed itself (`preinstalled`) that this build no longer ships: from now on it is the person's, an
   * ordinary market App — they can switch it off, uninstall it, update it from the market (gugu's Apps live there).
   * Only where it came from changes: its bytes, its data, the agents it is given to and what was withdrawn stay as they
   * are. Refuses for an App not recorded as preinstalled.
   */
  releasePreinstalled(appId: string): void {
    const origins = this.origins();
    if (origins[appId] !== 'preinstalled') throw new Error(`"${appId}" is not a preinstalled App`);
    origins[appId] = 'market';
    this.originsFile.write(origins);
  }

  /**
   * At gugu's start, before any session: files no App runs from now — replaced, uninstalled, never finished — were the
   * last run's sessions' and go. Which ones is settled here; the rest is not waited for.
   */
  async sweepInstalls(): Promise<void> {
    if (!fs.existsSync(this.rootDir)) return;
    const current = this.readCurrent();
    const installs = path.join(this.rootDir, INSTALLS_DIR);
    const old = fs.readdirSync(this.rootDir).filter((name) => UNFINISHED.test(name)).map((name) => path.join(this.rootDir, name));
    for (const appId of fs.existsSync(installs) ? fs.readdirSync(installs) : []) old.push(...this.installsBut(appId, this.installDir(appId)));
    await Promise.all([
      ...old.map((dir) => removeFiles(dir)),
      ...Object.keys(current).filter((appId) => !this.isInstalled(appId)).map((appId) => this.removeUninstalled(appId)),
    ]);
  }

  /** An uninstalled App's files, once its programs have exited. What cannot go yet goes at the next start. */
  async removeUninstalled(appId: string): Promise<void> {
    if (this.isInstalled(appId)) return;
    const first = path.join(this.rootDir, appId);
    const files = fs.existsSync(first) ? fs.readdirSync(first).filter((name) => name !== APP_MANIFEST_FILENAME) : [];
    const gone = await Promise.all([...this.installsBut(appId, null), ...files.map((name) => path.join(first, name))].map((file) => removeFiles(file)));
    // The mark goes by the manifest: that goes last, and with the mark. Installed again meanwhile, the App has both.
    if (!gone.every(Boolean) || this.isInstalled(appId)) return;
    removeTreeSync(first);
    const current = this.readCurrent();
    delete current[appId];
    this.writeCurrent(current);
  }

  private installsBut(appId: string, used: string | null): string[] {
    const dir = path.join(this.rootDir, INSTALLS_DIR, appId);
    return fs.existsSync(dir) ? fs.readdirSync(dir).map((name) => path.join(dir, name)).filter((install) => install !== used) : [];
  }

  /**
   * Hosts this extension may actually reach: what it declared, minus what the
   * user took back. This is the list the session enforces and the CSP mirrors —
   * the manifest alone is a request, not a grant.
   */
  grantedHosts(appId: string): string[] {
    const declared = this.get(appId).manifest.permissions?.network ?? [];
    const revoked = new Set(this.revocationsFile.read()[appId] ?? []);
    return declared.filter((host) => !revoked.has(host));
  }

  /**
   * Capabilities this extension may actually use: declared minus withdrawn, with the narrower words those cover.
   *
   * The bridge asks this on every call rather than caching it at activation —
   * a capability the user takes back has to stop working on the next call, not
   * on the next restart, which is the same contract the network list already has.
   */
  grantedCapabilities(appId: string): ExtensionCapability[] {
    // An App no longer installed may do nothing — and asking must say so, not throw: what it left running asks (a
    // program's file frame, a watched workspace file changing after an uninstall, 10-06), and a throw in main is
    // gugu's own exit. hasCapability and every other caller go through here.
    if (!this.isInstalled(appId)) return [];
    const declared = this.get(appId).manifest.permissions?.capabilities ?? [];
    const revoked = new Set(this.revocationsFile.read()[appId] ?? []);
    return withCoveredCapabilities(declared.filter((capability) => !revoked.has(capability)));
  }

  /**
   * Whether the extension may do this, counting a wider grant as covering a
   * narrower one.
   *
   * `agents:read:all-machines` ⊇ `agents:read:all` ⊇ `agents:read`: the same verb at
   * different reach, and the bridge asks for the narrow word because that is
   * the minimum the call needs. Without this, an extension that declared only
   * the wide word — the honest thing to do, since declaring two is refused by
   * the schema — would be turned away at the door.
   *
   * ❌ 别反过来:窄的永远不满足宽的。
   */
  hasCapability(appId: string, capability: ExtensionCapability): boolean {
    return capabilityCovered(this.grantedCapabilities(appId), capability);
  }

  /**
   * How far an App's `agents:*` tier reaches: the agents it started, this machine's, or all machines'. The one place
   * that reads it — the listing, the change events and every verb ask here, so a new tier cannot be missed by one of them.
   */
  agentReach(appId: string, family: 'agents:read' | 'agents:history' | 'agents:control'): AgentReach {
    return grantedReach(this.grantedCapabilities(appId), family);
  }

  /** Ids the user has switched off. Order is the order they were switched off in. */
  disabledIds(): string[] {
    return this.disabledFile.read();
  }

  isEnabled(appId: string): boolean {
    return !this.disabledFile.read().includes(appId);
  }

  /**
   * Switches an installed extension off or back on. Off means: activation is
   * refused and the renderer stops offering its tabs; nothing on disk changes.
   * Refuses for an extension that is not installed — a record about nothing
   * would sit in the file forever, and a later install of that id would arrive
   * silently switched off.
   */
  setEnabled(appId: string, enabled: boolean): void {
    this.forgetAuthorities(appId);
    this.bindingAuthorityChanged(appId);
    this.get(appId);
    if (!enabled && this.origins()[appId] === 'preinstalled') {
      throw new Error(`"${appId}" is a preinstalled App and cannot be switched off.`);
    }
    const disabled = new Set(this.disabledFile.read());
    if (enabled) disabled.delete(appId);
    else disabled.add(appId);
    this.disabledFile.write([...disabled]);
  }

  /** The installed Apps that are not updated by themselves. Unreadable throws, like the lists above. */
  autoUpdateOffIds(): string[] {
    return this.autoUpdateOffFile.read();
  }

  /** An installed App's 「自动更新」 switch. Refuses for one not installed, as `setEnabled` does. */
  setAutoUpdate(appId: string, on: boolean): void {
    this.get(appId);
    const off = new Set(this.autoUpdateOffFile.read());
    if (on) off.delete(appId);
    else off.add(appId);
    this.autoUpdateOffFile.write([...off]);
  }

  hiddenTabs(): Record<string, string[]> {
    return this.hiddenTabsFile.read();
  }

  setTabHidden(appId: string, tab: string, hidden: boolean): Record<string, string[]> {
    if (this.origins()[appId] === 'preinstalled') throw new Error(`"${appId}" comes with gugu; its pages stay where gugu puts them`);
    if (!this.get(appId).manifest.contributes.tabs.some((candidate) => candidate.name === tab)) throw new Error(`"${appId}" has no tab named ${tab}`);
    const { [appId]: current = [], ...others } = this.hiddenTabsFile.read();
    const tabs = hidden ? [...new Set([...current, tab])] : current.filter((name) => name !== tab);
    const next = tabs.length > 0 ? { ...others, [appId]: tabs } : others;
    this.hiddenTabsFile.write(next);
    return next;
  }

  /** The Apps on the far-left rail, in order (its dock). Unreadable throws, like the lists above. */
  dock(): string[] {
    return this.dockFile.read();
  }

  /**
   * The whole dock at once: pinning, taking off and reordering are one write of the list. Only installed Apps with a
   * page of their own — a tab that opens no file; an App that only opens files has nothing to show from the rail.
   */
  setDock(ids: readonly string[]): string[] {
    const dock = [...new Set(ids)];
    for (const id of dock) {
      if (!this.get(id).manifest.contributes.tabs.some((tab) => declaredContexts(tab).length === 0)) {
        throw new Error(`"${id}" only opens files; it has no page of its own to pin`);
      }
    }
    this.dockFile.write(dock);
    return dock;
  }

  /**
   * The remembered 「始终用它」 choices; throws on a file it cannot read, like the origins. A key this build does not
   * read — `group:<claim>`, which builds before #6913 wrote for a chat's files — is left out as it is read: that one
   * choice is made again (owner 10-05: accepted, no migration), and every other choice still holds.
   */
  openWithDefaults(): Record<string, string> {
    const kept = Object.entries(this.openWithFile.read()).filter(([key]) => OPEN_WITH_KEY.test(key));
    return Object.assign(Object.create(null) as Record<string, string>, Object.fromEntries(kept));
  }

  /** Remember (or, with `null`, forget) the App for `key` (`<context>:<suffix>`). */
  setOpenWithDefault(key: string, tabKind: string | null): void {
    if (!OPEN_WITH_KEY.test(key)) throw new Error(`Not a file kind: ${key}`);
    const defaults = this.openWithDefaults();
    if (tabKind === null) delete defaults[key];
    else defaults[key] = tabKind;
    this.openWithFile.write(defaults);
  }

  /** How the extension's agent tools reach a session that starts now. */
  disclosure(appId: string): AppDisclosure {
    return this.fullDisclosureFile.read().includes(appId) ? 'full' : 'progressive';
  }

  setDisclosure(appId: string, level: AppDisclosure): void {
    this.get(appId);
    const full = new Set(this.fullDisclosureFile.read());
    if (level === 'full') full.add(appId);
    else full.delete(appId);
    this.fullDisclosureFile.write([...full]);
  }

  /** Everything the user has taken back — declared hosts and capabilities alike. */
  revokedPermissions(appId: string): string[] {
    return this.revocationsFile.read()[appId] ?? [];
  }

  /**
   * Takes a single declared permission away, or gives it back — a network host
   * or a capability, the same record either way. The extension keeps working;
   * it just cannot do that one thing any more, which is the difference between
   * managing an extension and having to uninstall it to say no.
   */
  setPermissionGranted(appId: string, permission: string, granted: boolean): void {
    const permissions = this.get(appId).manifest.permissions;
    const declared = [...(permissions?.network ?? []), ...(permissions?.capabilities ?? [])];
    if (!declared.includes(permission)) {
      // Nothing else in the system would notice a revocation for something this
      // extension never asked for; it would just sit in the file forever.
      throw new Error(`App "${appId}" does not declare permission: ${permission}`);
    }
    const revocations = this.revocationsFile.read();
    const current = new Set(revocations[appId] ?? []);
    if (granted) current.delete(permission);
    else current.add(permission);
    if (current.size === 0) delete revocations[appId];
    else revocations[appId] = [...current];
    this.forgetPermissionAuthorities(appId, permission, granted);
    this.revocationsFile.write(revocations);
    this.bindingAuthorityChanged(appId);
  }

  private forgetPermissionAuthorities(appId: string, permission: string, granted: boolean): void {
    if (permission === 'chat:unread') {
      this.forgetAuthorities(appId);
      if (!granted) this.forgetConversationUnreadBindings(appId);
    }
    // A binding's other grants (#1927) change what a pending selection authorizes: a chooser drawn before must ask again.
    // The selection itself stays: it is `chat:unread`'s, and each of these is checked again on every call.
    if (permission === 'chat:files' || permission === 'chat:draft') this.unreadAuthorities.delete(appId);
    if (permission === 'chat:schedules' || permission === 'chat:schedules:control') this.unreadAuthorities.delete(appId);
  }

  uninstall(appId: string): void {
    if (!isValidExtensionId(appId)) {
      throw new Error(`Invalid App id: ${appId}`);
    }
    if (!this.isInstalled(appId)) {
      throw new Error(`App not installed: ${appId}`);
    }
    if (this.origins()[appId] === 'preinstalled') {
      throw new Error(`"${appId}" is a preinstalled App and cannot be uninstalled.`);
    }
    // Before the bundle is touched, not after: reading this can throw, and a
    // throw after the delete would leave the extension gone from disk while the
    // caller sees a failure and skips the rest of its teardown — its cookies and
    // localStorage would outlive it. Nothing is destroyed until every step that
    // can fail has succeeded.
    this.forgetAuthorities(appId);
    this.forgetConversationUnreadBindings(appId);
    this.forgetBindingAuthors(appId);
    this.forgetCredentialChoices(appId);
    this.bindingAuthorityChanged(appId);
    this.forgetRevocations(appId);
    const settings = this.settingsFile.read();
    if (Object.hasOwn(settings, appId)) {
      delete settings[appId];
      this.settingsFile.write(settings);
    }
    // Before its origin and publisher go: they are what names it (`identityOf`).
    const identity = this.identityOf(appId);
    if (identity) {
      this.setGivenHere(identity, null);
      const grants = this.grantsFile.read();
      delete grants[appKey(identity)];
      this.grantsFile.write(grants);
    }
    const variants = this.variantsFile.read();
    delete variants[appId];
    this.variantsFile.write(variants);
    removeTreeSync(path.dirname(this.variantDirectory(appId, 'upstream')));
    const { [appId]: origin, ...origins } = this.origins();
    if (origin) this.originsFile.write(origins);
    const { [appId]: publisher, ...publishers } = this.publishers();
    if (publisher) this.publishersFile.write(publishers);
    const { [appId]: marketSource, ...marketSources } = this.marketSourcesFile.read();
    if (marketSource) this.marketSourcesFile.write(marketSources);
    // Same reason: "off" was a decision about something that no longer exists,
    // and a reinstall must not arrive switched off.
    // #6984 Pruned here, not through setEnabled / setDisclosure: those read the manifest first, and an App
    // whose manifest no longer reads (an older apiVersion) is exactly the one the person is trying to remove.
    const disabled = this.disabledFile.read();
    if (disabled.includes(appId)) this.disabledFile.write(disabled.filter((id) => id !== appId));
    const full = this.fullDisclosureFile.read();
    if (full.includes(appId)) this.fullDisclosureFile.write(full.filter((id) => id !== appId));
    const dock = this.dock();
    if (dock.includes(appId)) this.dockFile.write(dock.filter((id) => id !== appId));
    const { [appId]: hiddenTabs, ...otherHiddenTabs } = this.hiddenTabsFile.read();
    if (hiddenTabs) this.hiddenTabsFile.write(otherHiddenTabs);
    const autoUpdateOff = this.autoUpdateOffFile.read();
    if (autoUpdateOff.includes(appId)) this.autoUpdateOffFile.write(autoUpdateOff.filter((id) => id !== appId));

    // Its programs may still run from its files: from here it is not installed, and `removeUninstalled` takes them.
    this.writeCurrent({ ...this.readCurrent(), [appId]: { folder: null, over: this.digestOf(path.join(this.rootDir, appId)) } });
  }

  /**
   * Drops every withdrawal recorded for one extension.
   *
   * Called on uninstall (the decision was about something that no longer
   * exists) and on install (an install always follows a consent that enumerated
   * everything not already granted — so anything still switched off afterwards
   * would be a decision the user was never shown, and a host the new version
   * stopped declaring could never be switched back on again).
   */
  private forgetRevocations(appId: string): void {
    const revocations = this.revocationsFile.read();
    if (!revocations[appId]) return;
    delete revocations[appId];
    this.revocationsFile.write(revocations);
  }

  /** Shared gate for inspect and install: the bundle must parse and be self-contained. */
  private validateSource(sourceDir: string): {
    source: string;
    manifest: ExtensionManifest;
    manifestDigest: string;
  } {
    const source = path.resolve(sourceDir);
    if (!fs.existsSync(source) || !fs.statSync(source).isDirectory()) {
      throw new Error(`App source is not a directory: ${source}`);
    }
    if (isInside(source, this.rootDir)) {
      throw new Error(`App source must live outside the folder Apps are installed in: ${source}`);
    }
    const text = readManifestText(source);
    const manifest = parseExtensionManifest(parseManifestJson(text, source));
    if (manifest.entry) resolveExistingBundleFile(source, manifest.entry, 'entry');
    for (const tab of manifest.contributes.tabs) if (tab.entry) resolveExistingBundleFile(source, tab.entry, `tab ${tab.name}`);
    // Over the raw bytes, not the parsed object: what the user agreed to is the
    // file as it stood, and a re-parse would forgive whatever the schema ignores.
    return { source, manifest, manifestDigest: createHash('sha256').update(text).digest('hex') };
  }

  private readAppDir(dirName: string): InstalledApp {
    // @@@bundle-reading - Every bridge call asks through here (grantedCapabilities), so a parse per call is main-thread
    // work per call. A reading holds while the files it read are the same files: an install is another folder and an edit
    // moves mtime or size, so nothing has to remember to invalidate it, and a bundle gone bad is still reported at once.
    // Only while the files have settled: see SETTLED_MS.
    const bundleDir = this.installDir(dirName)!;
    const known = this.readings.get(dirName);
    if (known?.installed.rootDir === bundleDir && known.stamps.every(({ file, stamp }) => fileStamp(file)?.id === stamp?.id)) return known.installed;
    this.readings.delete(dirName);
    const readAt = Date.now();
    const manifestFile = path.join(bundleDir, APP_MANIFEST_FILENAME);
    const manifestStamp = fileStamp(manifestFile);
    const text = readManifestText(bundleDir);
    const parsed = safeParseExtensionManifest(parseManifestJson(text, bundleDir));
    if (!parsed.ok) {
      throw new Error(`Invalid manifest: ${parsed.issues.join('; ')}`);
    }
    if (parsed.manifest.id !== dirName) {
      throw new Error(
        `Directory name "${dirName}" does not match manifest id "${parsed.manifest.id}"`
      );
    }
    const stamps = [{ file: manifestFile, stamp: manifestStamp }];
    const entries = [
      ...(parsed.manifest.entry ? [{ entry: parsed.manifest.entry, label: 'entry' }] : []),
      ...parsed.manifest.contributes.tabs.flatMap((tab) => (tab.entry ? [{ entry: tab.entry, label: `tab ${tab.name}` }] : [])),
    ];
    for (const { entry, label } of entries) {
      const file = path.resolve(bundleDir, entry);
      stamps.push({ file, stamp: fileStamp(file) });
      resolveExistingBundleFile(bundleDir, entry, label);
    }
    const manifestDigest = createHash('sha256').update(text).digest('hex');
    const installed = { manifest: parsed.manifest, rootDir: bundleDir, manifestDigest };
    // A link is read anew every time: what it points at can change without the link changing.
    if (stamps.every(({ stamp }) => stamp !== null && readAt - stamp.mtimeMs > SETTLED_MS)) this.readings.set(dirName, { stamps, installed });
    return installed;
  }
}

/**
 * A stamp only identifies contents once the file has settled. File timestamps are coarse — a kernel tick on Linux
 * (measured: 1978 of 2000 back-to-back same-size rewrites on tmpfs kept the same `mtimeMs`), whole seconds on HFS+ and
 * ext3, two on FAT — so a file changed within that window of a reading can change again without its stamp moving.
 * Such a reading is not kept (git's "racily clean" rule); the next call reads again.
 */
const SETTLED_MS = 2_000;

/** Identifies one regular file's contents as a reading saw them (`id`), with the mtime it was taken at; null for anything else. */
type FileStamp = { id: string; mtimeMs: number };
function fileStamp(file: string): FileStamp | null {
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  return stat?.isFile() ? { id: `${stat.ino}:${stat.size}:${stat.mtimeMs}`, mtimeMs: stat.mtimeMs } : null;
}

/**
 * Reads a bundle's manifest, requiring the file to really live inside it.
 *
 * ⚠️ The containment check is the point, not a formality. Bundles are copied
 * with symlinks preserved, so a `manifest.json` that is a link to somewhere else
 * on disk keeps pointing there after install — and every later read (`list`,
 * `get`, and through it the enforced host list) follows it. The permissions the
 * user consented to would then be editable from outside the bundle, with no
 * prompt and nothing for the consent digest to bind: the digest would be over
 * bytes the installed extension does not own.
 */
function readManifestText(bundleDir: string): string {
  const manifestPath = path.join(bundleDir, APP_MANIFEST_FILENAME);
  if (!fs.existsSync(manifestPath)) {
    throw new Error(`Missing ${APP_MANIFEST_FILENAME} in ${bundleDir}`);
  }
  requireContainedInBundle(bundleDir, manifestPath, APP_MANIFEST_FILENAME);
  return fs.readFileSync(manifestPath, 'utf8');
}

function parseManifestJson(text: string, bundleDir: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch (error) {
    throw new Error(
      `${APP_MANIFEST_FILENAME} in ${bundleDir} is not valid JSON: ${error instanceof Error ? error.message : String(error)}`
    );
  }
}

function readManifestJson(bundleDir: string): unknown {
  return parseManifestJson(readManifestText(bundleDir), bundleDir);
}

/**
 * Resolves a manifest-declared bundle-relative path and requires the file to
 * exist inside the bundle.
 *
 * Containment is judged on the real path, not the written one: the schema
 * rejects '..' segments, but a symlink named `entry.html` pointing anywhere on
 * disk is a perfectly ordinary path that a lexical check would accept.
 */
function resolveExistingBundleFile(bundleDir: string, relative: string, label: string): string {
  const resolved = path.resolve(bundleDir, relative);
  if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) {
    throw new Error(`${label} file not found in bundle: ${relative}`);
  }
  requireContainedInBundle(bundleDir, resolved, label);
  return resolved;
}

function requireContainedInBundle(bundleDir: string, target: string, label: string): void {
  if (!isInside(fs.realpathSync(target), fs.realpathSync(bundleDir))) {
    throw new Error(`${label} path escapes the bundle: ${label}`);
  }
}

function isInside(child: string, parent: string): boolean {
  const resolvedParent = path.resolve(parent);
  return child === resolvedParent || child.startsWith(resolvedParent + path.sep);
}

/**
 * One side file beside the bundles (the revocations, the dock, the origins …): dot-prefixed so the inventory scan never
 * sees it. Read through `validate`, which throws on anything it cannot read rather than falling back to empty — an empty
 * record means "nothing revoked / nothing off", which would quietly undo what the person decided. A missing file reads
 * as `empty`. Written whole through a staging file and a rename, the same landing pattern as an install: a crash partway
 * must not leave a half-written file that every later read throws on.
 */
interface JsonFile<T> {
  read(): T;
  write(value: T): void;
}

function jsonFile<T>(rootDir: string, name: string, empty: '{}' | '[]', validate: (parsed: unknown) => T, mode?: number): JsonFile<T> {
  const file = path.join(rootDir, name);
  return {
    read: () => validate(JSON.parse(fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : empty)),
    write: (value) => {
      fs.mkdirSync(rootDir, { recursive: true });
      const staging = `${file}.${randomHex()}`;
      fs.writeFileSync(staging, `${JSON.stringify(value, null, 2)}\n`, mode === undefined ? 'utf8' : { encoding: 'utf8', mode });
      fs.renameSync(staging, file);
    },
  };
}

function stringList(name: string, what: string): (parsed: unknown) => string[] {
  return (parsed) => {
    if (!Array.isArray(parsed) || parsed.some((entry: unknown) => typeof entry !== 'string')) throw new Error(`${name} is not a list of ${what}`);
    return parsed as string[];
  };
}

function readAppSettings(value: unknown): Record<string, AppSettings> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid App settings file');
  return value as Record<string, AppSettings>;
}

/** Null-prototype: an App id may be `constructor` or `toString`, which on a plain object resolve through Object.prototype. */
function mapOf<V>(name: string, what: string, valid: (value: unknown) => boolean): (parsed: unknown) => Record<string, V> {
  return (parsed) => {
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || !Object.values(parsed).every(valid)) {
      throw new Error(`${name} is not a map of ${what}`);
    }
    return Object.assign(Object.create(null) as Record<string, V>, parsed);
  };
}

/**
 * The withdrawn-permission record, `{ [extensionId]: host[] }`. Null-prototype for the same reason as `mapOf`: on a plain
 * object `revokedPermissions('constructor')` would hand back a *function*, `new Set(fn)` would throw on activate, and the
 * whole revocation map would fail to cross IPC for every other extension too.
 */
function readRevocationsJson(parsed: unknown): Record<string, string[]> {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`${REVOCATIONS_FILENAME} is not an object`);
  }
  const result: Record<string, string[]> = Object.create(null) as Record<string, string[]>;
  for (const [appId, hosts] of Object.entries(parsed as Record<string, unknown>)) {
    if (!Array.isArray(hosts) || hosts.some((host: unknown) => typeof host !== 'string')) {
      throw new Error(`${REVOCATIONS_FILENAME}: "${appId}" is not a list of hosts`);
    }
    result[appId] = hosts as string[];
  }
  return result;
}

function randomHex(): string {
  return randomBytes(4).toString('hex');
}
