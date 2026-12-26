import { and, eq } from 'drizzle-orm';
import { db } from '@main/db/client';
import { editorBuffers } from '@main/db/schema';

export class EditorBufferService {
  async saveBuffer(
    projectId: string,
    workspaceId: string,
    filePath: string,
    content: string,
    base: string | null = null
  ): Promise<void> {
    const id = `${projectId}:${workspaceId}:${filePath}`;
    await db
      .insert(editorBuffers)
      .values({ id, projectId, workspaceId, filePath, content, base, updatedAt: Date.now() })
      .onConflictDoUpdate({
        target: editorBuffers.id,
        set: { content, base, updatedAt: Date.now() },
      });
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
  ): Promise<{ filePath: string; content: string; base: string | null }[]> {
    const rows = await db
      .select({ filePath: editorBuffers.filePath, content: editorBuffers.content, base: editorBuffers.base })
      .from(editorBuffers)
      .where(
        and(eq(editorBuffers.projectId, projectId), eq(editorBuffers.workspaceId, workspaceId))
      );
    return rows;
  }
}

export const editorBufferService = new EditorBufferService();
