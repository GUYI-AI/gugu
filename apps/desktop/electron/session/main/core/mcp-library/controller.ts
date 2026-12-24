import type { GuguToolsOff } from '@shared/gugu-tool-groups';
import { createRPCController } from '@shared/lib/ipc/rpc';
import { applyGuguToolsOff } from './gugu-tools-off';
import type { LibraryMcpCheck, LibraryMcpHarnessServer, LibraryMcpInstall, LibraryMcpInstallProgress, LibraryMcpProvided, LibraryMcpServer, LibraryMcpSignIn } from '@shared/mcp-library';
import { libraryMcpProvided, libraryMcpProvidedTools, type AppMcpProvided } from './provided';
import { mcpLibraryService } from './service';

/** 资源库 → MCP 的读写。别的机器经 `rpcOn(机器).mcpLibrary.*` 问到它自己的这一个控制器。 */
export const createMcpLibraryController = (apps: AppMcpProvided) => createRPCController({
  list: (): Promise<LibraryMcpServer[]> => mcpLibraryService.list(),
  add: (servers: LibraryMcpServer[]): Promise<void> => mcpLibraryService.add(servers),
  update: (server: LibraryMcpServer): Promise<void> => mcpLibraryService.update(server),
  remove: (name: string): Promise<void> => mcpLibraryService.remove(name),
  setEnabledByDefault: (name: string, enabledByDefault: boolean): Promise<void> =>
    mcpLibraryService.setEnabledByDefault(name, enabledByDefault),
  check: (name: string): Promise<LibraryMcpCheck> => mcpLibraryService.check(name),
  install: (server: LibraryMcpServer): Promise<LibraryMcpInstall> => mcpLibraryService.install(server),
  installProgress: async (name: string): Promise<LibraryMcpInstallProgress | null> => mcpLibraryService.installProgress(name),
  signIn: (server: LibraryMcpServer): Promise<LibraryMcpSignIn> => mcpLibraryService.signIn(server),
  cancelSignIn: async (name: string): Promise<void> => mcpLibraryService.cancelSignIn(name),
  provided: (): Promise<LibraryMcpProvided> => libraryMcpProvided(apps),
  // 存下以后当场作用到已连上的会话(tools/list_changed),新会话连上时照读存着的那份。
  setGuguToolsOff: async (off: GuguToolsOff): Promise<void> => {
    await mcpLibraryService.setGuguToolsOff(off);
    applyGuguToolsOff(off);
  },
  providedTools: (key: string): Promise<LibraryMcpCheck> => libraryMcpProvidedTools(key, apps),
  harnessServers: (providerIds: string[]): Promise<LibraryMcpHarnessServer[]> =>
    mcpLibraryService.harnessServers(providerIds),
  checkHarnessServer: (providerId: string, name: string): Promise<LibraryMcpCheck> =>
    mcpLibraryService.checkHarnessServer(providerId, name),
});
