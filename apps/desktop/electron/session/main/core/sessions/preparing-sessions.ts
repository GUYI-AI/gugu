// Sessions whose mount is being prepared. Preparation reads the session's project first and holds it until the mount is
// registered, which can take as long as the workspace's setup scripts, so "not mounted" does not mean "not in use".
const preparing = new Map<string, number>();

export async function whilePreparing<T>(sessionId: string, work: () => Promise<T>): Promise<T> {
  preparing.set(sessionId, (preparing.get(sessionId) ?? 0) + 1);
  try {
    return await work();
  } finally {
    const left = preparing.get(sessionId)! - 1;
    if (left) preparing.set(sessionId, left);
    else preparing.delete(sessionId);
  }
}

export const isPreparing = (sessionId: string): boolean => preparing.has(sessionId);
