import type { BridgeCaller, SurfaceBinding } from './extension-bridge-types';

type BindingDispatchPorts = {
  thePage(caller: BridgeCaller): SurfaceBinding;
  setPanel(page: SurfaceBinding, collapsed: boolean): Promise<unknown>;
};

export function bindingDispatchHandlers({ thePage, setPanel }: BindingDispatchPorts) {
  return {
    async bindingsGet(caller: BridgeCaller, args: Record<string, unknown>) {
      const { appUnreadBinding } = await import('./app-unread-bindings');
      return await appUnreadBinding(caller.extensionId, args);
    },
    async bindingsList(caller: BridgeCaller, args: Record<string, unknown>) {
      // The person's grant (#1927): an agent working the page (app_check) is not that account, and reads nothing of it.
      if (thePage(caller).operator.kind !== 'person') throw Object.assign(new Error('A binding is the person\'s: a page an agent works reads none of it'), { code: 'denied' });
      const { appBindingList } = await import('./app-unread-bindings');
      return await appBindingList(caller.extensionId, args);
    },
    async bindingsRead(caller: BridgeCaller, args: Record<string, unknown>) {
      if (thePage(caller).operator.kind !== 'person') throw Object.assign(new Error('A binding is the person\'s: a page an agent works reads none of it'), { code: 'denied' });
      const { appBindingRead } = await import('./app-unread-bindings');
      return await appBindingRead(caller.extensionId, args);
    },
    async bindingsSurface(caller: BridgeCaller, args: Record<string, unknown>) {
      // #1925 As its files (#1927): the binding is the person's, so a page an agent works hears nothing of it.
      const page = thePage(caller);
      if (page.operator.kind !== 'person') throw Object.assign(new Error('A binding is the person\'s: a page an agent works hears none of it'), { code: 'denied' });
      const { appBindingSurface } = await import('./app-unread-bindings');
      return await appBindingSurface(caller.extensionId, page, args);
    },
    async bindingsSurfacePanel(caller: BridgeCaller, args: Record<string, unknown>) {
      const page = thePage(caller);
      if (page.operator.kind !== 'person') throw Object.assign(new Error('A binding is the person\'s: a page an agent works hears none of it'), { code: 'denied' });
      const { setBindingSurfacePanel } = await import('./app-unread-bindings');
      return await setBindingSurfacePanel(caller.extensionId, page, args, async (collapsed) => {
        await setPanel(page, collapsed);
      });
    },
  };
}
