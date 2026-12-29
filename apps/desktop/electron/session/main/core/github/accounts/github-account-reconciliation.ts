import { githubErrorDetail as errorMessage } from '../github-error-detail';
import type { GitHubAccount } from './github-accounts';

type CliAccountImporter = {
  importAccounts(): Promise<GitHubAccount[]>;
};

type WarningLogger = {
  warn(message: string, context: Record<string, unknown>): void;
};

type GitHubAccountReconciliationResult = {
  importedCliAccountIds: string[];
};

export class GitHubAccountReconciliationService {
  constructor(
    private readonly deps: {
      cliImporter: CliAccountImporter;
      logger: WarningLogger;
    }
  ) {}

  private inFlight: Promise<GitHubAccountReconciliationResult> | null = null;

  // @@@3130 惰性入口:第一个问「这台机器有哪些 GitHub 账号」的读取先跑一次(账号列表、连没连上、取 token),整个进程只跑一次。
  //
  // ❌ 别挪回开机:它要起一个 gh、问一次 GitHub,没人用到时不该做。登记只记身份,token 仍只在 gh 手里,
  // 不经 safeStorage(不会为它弹 macOS 钥匙串)。
  //
  // 失败不缓存:reconcile() 自己 try/catch 不会 reject,但万一将来变了,这里清掉 inFlight
  // 让下次调用重试,而不是把一个 rejected promise 永久钉在这。
  reconcileOnce(): Promise<GitHubAccountReconciliationResult> {
    this.inFlight ??= this.reconcile().catch((error: unknown) => {
      this.inFlight = null;
      throw error;
    });
    return this.inFlight;
  }

  async reconcile(): Promise<GitHubAccountReconciliationResult> {
    const cliAccounts = await this.importCliAccounts();

    return {
      importedCliAccountIds: [...new Set(cliAccounts.map((account) => account.id))],
    };
  }

  private async importCliAccounts(): Promise<GitHubAccount[]> {
    try {
      return await this.deps.cliImporter.importAccounts();
    } catch (error) {
      this.deps.logger.warn('Failed to import GitHub CLI accounts', {
        error: errorMessage(error),
      });
      return [];
    }
  }
}
