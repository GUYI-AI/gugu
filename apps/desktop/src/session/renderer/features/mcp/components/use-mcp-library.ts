import { useMutation } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { queryClient, refreshFailure, ofMachine, replica, useReplica } from '@/lib/replica';
import { writeOver } from '../../../../../lib/messages/replicaWrite';
import { keepLibraryHost, libraryHostOf, useLibraryHost } from '@renderer/features/library/library-host';
import { useManagementAgents } from '@renderer/lib/stores/use-agents';
import { compareAgents, isInstalledAgent } from '@renderer/features/settings/agents-page/agent-order';
import { managementAgents } from '@renderer/lib/stores/agent-replicas';
import type { GuguToolsOff } from '@shared/gugu-tool-groups';
import type { LibraryMcpCheck, LibraryMcpHarnessServer, LibraryMcpProvided, LibraryMcpServer } from '@shared/mcp-library';

/** The MCP library of a library host (@@@client-state-model). No push: `reload` reads it again. */
const mcpLibraryServers = replica({
  name: 'mcpLibraryServers',
  ...ofMachine,
  read: (_owner: string, hostKey: string): Promise<LibraryMcpServer[]> => libraryHostOf(hostKey).mcpLibrary.list(),
})

const mcpProvided = replica({
  name: 'mcpProvided',
  ...ofMachine,
  read: (_owner: string, hostKey: string): Promise<LibraryMcpProvided> => libraryHostOf(hostKey).mcpLibrary.provided(),
})

const harnessMcpServers = replica({
  name: 'harnessMcpServers',
  ...ofMachine,
  read: async (_owner: string, hostKey: string, agentId: string): Promise<LibraryMcpHarnessServer['server'][]> =>
    (await libraryHostOf(hostKey).mcpLibrary.harnessServers([agentId])).map((row) => row.server),
})

/**
 * 资源库 → MCP 的数据:这台机器(资源库选的那台)上咕咕自己管的列表,以及装了的各家自己的用户级那几台。
 * 各家的只读(由那一家自己加载);检测它们的结果只留在这一页,不记下来 —— 那不是咕咕的记录。
 */
export function useMcpLibrary() {
  const host = keepLibraryHost(useLibraryHost());
  const reachable = host.remote?.online !== false;
  const list = useReplica(mcpLibraryServers, [host.key], { read: reachable });
  // 「咕咕提供」里的内置、集成、App 三组:和开会话时读的是同一组来源(见 mcp-library/service.ts `provided`)。
  const provided = useReplica(mcpProvided, [host.key], { read: reachable });
  const agents = useManagementAgents();
  const installed = useMemo(
    () => (agents.state === 'value' ? agents.value : []).filter(isInstalledAgent).sort(compareAgents),
    [agents]
  );
  const invalidate = () => void mcpLibraryServers.refresh(host.key);
  const add = useMutation({ mutationFn: (servers: LibraryMcpServer[]) => host.mcpLibrary.add(servers), onSettled: invalidate }, queryClient);
  // The catalog row and the dialog watch this install after the card that started it has closed.
  const install = useMutation({ mutationFn: (server: LibraryMcpServer) => host.mcpLibrary.install(server), onSettled: invalidate }, queryClient);
  const update = useMutation({ mutationFn: (server: LibraryMcpServer) => host.mcpLibrary.update(server), onSettled: invalidate }, queryClient);
  const remove = useMutation({ mutationFn: (name: string) => host.mcpLibrary.remove(name), onSettled: invalidate }, queryClient);
  const signIn = useMutation({ mutationFn: (server: LibraryMcpServer) => host.mcpLibrary.signIn(server), onSettled: invalidate }, queryClient);
  const setEnabledByDefault = useMutation({
    mutationFn: ({ name, enabled }: { name: string; enabled: boolean }) => host.mcpLibrary.setEnabledByDefault(name, enabled),
    onSettled: invalidate,
  }, queryClient);

  // 工具组开关点下就画;拒了就重读宿主那一份(I4)。
  const setGuguToolsOff = useMutation({
    mutationFn: (off: GuguToolsOff) =>
      writeOver(mcpProvided, [host.key], (before) => before && { ...before, guguToolsOff: off }, () => host.mcpLibrary.setGuguToolsOff(off)),
  }, queryClient);

  // 正在检测的那几台(键 = `gugu:<名>` 或 `<家>:<名>`),以及各家那几台这一页上检测出来的结果。
  const [checking, setChecking] = useState<ReadonlySet<string>>(new Set());
  const [harnessChecks, setHarnessChecks] = useState<Readonly<Record<string, LibraryMcpCheck>>>({});
  const [providedChecks, setProvidedChecks] = useState<Readonly<Record<string, LibraryMcpCheck>>>({});
  const track = async <T,>(key: string, work: () => Promise<T>): Promise<T> => {
    setChecking((current) => new Set(current).add(key));
    try {
      return await work();
    } finally {
      setChecking((current) => {
        const next = new Set(current);
        next.delete(key);
        return next;
      });
    }
  };

  const failures = { servers: refreshFailure(list), agents: refreshFailure(agents), provided: refreshFailure(provided) };
  return {
    servers: list.state === 'value' ? list.value : null,
    /** A failed read of 咕咕's own list / the installed agents, also over what is still drawn (❌ the kept copy shown as current). */
    failures,
    provided,
    /** 装了的那几家,各一个折叠的段头;配置等展开才读。 */
    installed,
    /**
     * 「添加」时要知道名字和哪几家撞了:那时才把各家的读一遍(已经展开读过的直接用缓存)。
     * 读不了的那一家不算进来 —— 它那一组展开时自己会把读失败写出来。
     */
    harnessNames: async (): Promise<Record<string, string[]>> => {
      const names: Record<string, string[]> = {};
      const reads = await Promise.allSettled(
        installed.map(async (agent) => ({
          agent,
          servers: await harnessMcpServers.fetch(host.key, agent.id),
        }))
      );
      for (const read of reads) {
        if (read.status !== 'fulfilled') continue;
        for (const server of read.value.servers) (names[server.name] ??= []).push(read.value.agent.name);
      }
      return names;
    },
    // 各家那几组只等「装了哪几家」(段头要画出来);各家的配置等展开才读。
    isLoading: (reachable && (list.state === 'unknown' || provided.state === 'unknown')) || agents.state === 'unknown',
    error: failures.servers ?? failures.agents ?? failures.provided,
    hasData: list.state === 'value',
    listLoading: reachable && list.state === 'unknown',
    listError: failures.servers,
    reload: () => {
      void mcpLibraryServers.refresh(host.key);
      void mcpProvided.refresh(host.key);
      void harnessMcpServers.refresh(host.key);
      void managementAgents.refresh(host.remote?.deviceId ?? null);
    },
    isBusy: add.isPending || update.isPending || remove.isPending,
    add: add.mutateAsync,
    /** Download what its command needs, start it once, then list it. */
    install: install.mutateAsync,
    update: update.mutateAsync,
    remove: remove.mutateAsync,
    /** Opens the authorization page; call it only from something the person pressed. */
    signIn: signIn.mutateAsync,
    cancelSignIn: (name: string) => host.mcpLibrary.cancelSignIn(name),
    setEnabledByDefault: (name: string, enabled: boolean) => setEnabledByDefault.mutate({ name, enabled }),
    setGuguToolsOff: setGuguToolsOff.mutateAsync,
    checking,
    check: (name: string) => track(`gugu:${name}`, () => host.mcpLibrary.check(name)).finally(invalidate),
    harnessChecks,
    /** 内置、集成、App 那几台的工具列表(键见 `LibraryMcpProvidedServer.key`,内置那台是它的名字),这一页上取的,不记下来。 */
    providedChecks,
    checkProvided: (key: string) =>
      track(key, async () => {
        const result = await host.mcpLibrary.providedTools(key);
        setProvidedChecks((current) => ({ ...current, [key]: result }));
        return result;
      }),
    checkHarness: (providerId: string, name: string) =>
      track(`${providerId}:${name}`, async () => {
        const result = await host.mcpLibrary.checkHarnessServer(providerId, name);
        setHarnessChecks((current) => ({ ...current, [`${providerId}:${name}`]: result }));
        return result;
      }),
  };
}
