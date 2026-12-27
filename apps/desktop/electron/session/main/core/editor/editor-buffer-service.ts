import { and, eq } from 'drizzle-orm';
import { db } from '@main/db/client';
import { editorBuffers } from '@main/db/schema';

export class EditorBufferService {
  async saveBuffer(
    projectId: string,
    workspaceId: string,
    filePath: string,
    content: string,
    baseId: string | null,
    base: string | null
  ): Promise<void> {
    const id = `${projectId}:${workspaceId}:${filePath}`;
    await db
      .insert(editorBuffers)
      .values({ id, projectId, workspaceId, filePath, content, baseId, base, updatedAt: Date.now() })
      .onConflictDoUpdate({
        target: editorBuffers.id,
        set: { content, baseId, base, updatedAt: Date.now() },
      });
  }

  /** The text a kept buffer was typed against, for the buffer that names it `baseId`. */
  async saveBase(projectId: string, workspaceId: string, filePath: string, baseId: string, base: string): Promise<void> {
    const id = `${projectId}:${workspaceId}:${filePath}`;
    await db.update(editorBuffers).set({ base }).where(and(eq(editorBuffers.id, id), eq(editorBuffers.baseId, baseId)));
  }

  async clearBuffer(projectId: string, workspaceId: string, filePath: string): Promise<void> {
    const id = `${projectId}:${workspaceId}:${filePath}`;
    await db.delete(editorBuffers).where(eq(editorBuffers.id, id));
  }

  async clearAllForWorkspace(workspaceId: string): Promise<void> {
    await db.delete(editorBuffers).where(eq(editorBuffers.workspaceId, workspaceId));
  }

  async listBuffers(
    projectId: string,
    workspaceId: string
  ): Promise<{ filePath: string; content: string; baseId: string | null; base: string | null }[]> {
    const rows = await db
      .select({ filePath: editorBuffers.filePath, content: editorBuffers.content, baseId: editorBuffers.baseId, base: editorBuffers.base })
      .from(editorBuffers)
      .where(
        and(eq(editorBuffers.projectId, projectId), eq(editorBuffers.workspaceId, workspaceId))
      );
    return rows;
  }
}

export const editorBufferService = new EditorBufferService();
