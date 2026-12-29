import type {
  ReadTextFileRequest,
  ReadTextFileResponse,
  WriteTextFileRequest,
  WriteTextFileResponse,
} from '@agentclientprotocol/sdk';
import { readTextFile, writeTextFile, type AcpProcessHost } from '@gugu/session-core/acp/node';
import { localPath } from '@gugu/session-core/files';

type FsHost = Pick<AcpProcessHost, 'fs'>;

export class FsPort {
  constructor(private readonly host: FsHost) {}

  async readTextFile(params: ReadTextFileRequest): Promise<ReadTextFileResponse> {
    const content = await readTextFile(this.host.fs, localPath(params.path));
    return { content };
  }

  async writeTextFile(params: WriteTextFileRequest): Promise<WriteTextFileResponse> {
    await writeTextFile(this.host.fs, localPath(params.path), params.content);
    return {};
  }
}
