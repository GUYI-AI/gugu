import { createContext, Suspense, useCallback, useContext, useRef, useState, type ComponentType, type ReactNode } from 'react';
import type { ModalId } from './modal-provider';

/*
 * The surface every overlay primitive provides (@@@modal-surface, explained in modal-surface.tsx). Kept apart from
 * modal-surface.tsx so lib/ui/dialog.tsx can provide one without importing the renderer that draws the modal, which
 * itself draws with dialog.tsx: the renderer comes with each request (useSurfaceModal passes it).
 */
type SurfaceModalRendererComponent = ComponentType<{ id: ModalId; args: Record<string, any>; onClosed: () => void }>;
type SurfaceRequest = { id: ModalId; args: Record<string, any>; key: number; Renderer: SurfaceModalRendererComponent };
type Show = (id: ModalId, args: Record<string, any>, Renderer: SurfaceModalRendererComponent) => void;

const ModalSurfaceContext = createContext<Show | null>(null);

export function ModalSurfaceProvider({ children }: { children: ReactNode }) {
  const [request, setRequest] = useState<SurfaceRequest | null>(null);
  const counter = useRef(0);
  const show = useCallback<Show>((id, args, Renderer) => {
    counter.current += 1;
    setRequest({ id, args, key: counter.current, Renderer });
  }, []);
  const closed = useCallback((key: number) => setRequest((current) => (current?.key === key ? null : current)), []);
  return (
    <ModalSurfaceContext.Provider value={show}>
      {children}
      {request ? (
        <Suspense fallback={null}>
          <request.Renderer key={request.key} id={request.id} args={request.args} onClosed={() => closed(request.key)} />
        </Suspense>
      ) : null}
    </ModalSurfaceContext.Provider>
  );
}

/** The surface the caller is rendered in; null outside any overlay. */
export function useModalSurface() {
  return useContext(ModalSurfaceContext);
}
