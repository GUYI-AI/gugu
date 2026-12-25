import { importItemMetadata } from './metadata';
import { anySignal } from '@gugu/core/shared/anySignal';
import { appShutdownSignal } from '@main/app/app-shutdown';
import { assertImportOffered } from '@main/core/import-offered';
import {
  isOutsideImportCategory, isEnvironmentImportSource,
  type OutsideImportCategory, type EnvironmentImportItem, type EnvironmentImportRequest,
  type EnvironmentImportScan, type EnvironmentImportSource,
} from '@shared/core/session-import/environment-import';
import { importOutside, scanOutsideImport } from './outside-import';

let active: { id: string; controller: AbortController } | undefined;

/**
 * Outside apps only (Grok Bot, WorkBuddy): skills and connectors. A CLI's own configuration, ChatGPT (Codex) included,
 * comes in through its terminal configuration import, and its sessions through the session import.
 */
function check(from: unknown, value: unknown): asserts value is OutsideImportCategory {
  if (!isEnvironmentImportSource(from)) throw new Error('请选择导入来源');
  if (!isOutsideImportCategory(value)) throw new Error('请选择导入类别');
}

export async function scanEnvironmentImport(value: OutsideImportCategory, from: EnvironmentImportSource): Promise<EnvironmentImportScan> {
  check(from, value);
  const scan = await scanOutsideImport(from, value);
  return { count: scan.count, items: scan.items.map(item => importItemMetadata(item)), ...(scan.absent ? { absent: true as const } : {}) };
}

export function cancelEnvironmentImport(id: string): void {
  if (active?.id === id) active.controller.abort();
}

export async function importEnvironmentCategory(request: EnvironmentImportRequest): Promise<{ items: EnvironmentImportItem[] }> {
  assertImportOffered();
  check(request?.source, request?.category);
  if (typeof request.requestId !== 'string' || !request.requestId || request.requestId.length > 128
    || !Array.isArray(request.selection) || request.selection.length > 10_000
    || request.selection.some(item => !item || typeof item.localSourceId !== 'string'
      || item.localSourceId.length > 512 || typeof item.fingerprint !== 'string' || item.fingerprint.length > 512)) {
    throw new Error('请选择要导入的内容');
  }
  if (active) throw new Error('正在导入，请稍候');
  const controller = new AbortController();
  active = { id: request.requestId, controller };
  try {
    const result = await importOutside(request.source, request.category, request.selection, anySignal([controller.signal, appShutdownSignal]));
    return { items: result.items.map(item => importItemMetadata(item)) };
  } finally { active = undefined; }
}
