import type { LibraryFile } from './resourceFiles';
import { nextPart, type AnalysisSettings } from './resourceInsights';
import type { VideoUsage } from './videoUsage';

export const insightVersion = 2;
export type ResourceAccess = { scope: 'all' | 'manual' | 'blocked' } | { scope: 'chat' | 'character'; id: string };
export type ResourceEdits = {
  title?: string; description?: string; tags?: string[]; note?: string; favorite?: boolean;
  locked?: boolean; access?: ResourceAccess; editedAt: number;
};
export type AnalysisStamp = {
  version: number; model: string; time: number; fields: string[];
};
export type ResourceTask = {
  priority?: 'now' | 'chat' | 'backfill'; hold?: 'paused' | 'cancelled';
  retryAt?: number; attempts?: number; problem?: string; refresh?: boolean;
};
export function allowedFor(file: Pick<LibraryFile,'source' | 'chatId' | 'edits'>, chat?: string, character?: string) {
  const access = file.edits?.access;
  if (!access) return file.source === 'upload' && !file.chatId || !!chat && file.chatId === chat;
  if (access.scope === 'chat') return !!chat && chat === access.id;
  if (access.scope === 'character') return !!character && character === access.id;
  return access.scope === 'all';
}

export function displaySummary(file: Pick<LibraryFile,'semanticSummary' | 'edits'>) {
  return [file.edits?.tags?.join('、'), file.edits?.description || file.semanticSummary].filter(Boolean).join('\n').slice(0, 3000);
}

export function taskRank(file: LibraryFile) {
  if (file.task?.priority === 'now') return 0;
  if (file.task?.priority === 'chat') return 1;
  if (file.task?.priority === 'backfill') return 4;
  return file.semanticSummary ? 3 : 2;
}

export function taskState(file: LibraryFile, settings: AnalysisSettings) {
  if (file.edits?.access?.scope === 'blocked') return;
  if (file.remoteOnly && !file.task && !file.deepAnalysis) return;
  if (file.task?.hold) return file.task.hold;
  if (!file.semanticSummary || file.task?.refresh) return file.analysis;
  if (file.documentIndex && nextPart(file.documentIndex, settings)) return file.deepAnalysis ?? 'queued';
}

type Connection = EventTarget & { type?: string };
type Battery = EventTarget & { charging: boolean; level: number };
const foreground = new Set<object>();
export function foregroundWork() {
  const token = {};
  foreground.add(token);
  return () => { foreground.delete(token); };
}
let battery: Battery | undefined;
export function monitorPower(wake: () => void) {
  const device = navigator as Navigator & { connection?: Connection; getBattery?: () => Promise<Battery> };
  let active = true;
  device.connection?.addEventListener('change', wake);
  void device.getBattery?.().then(value => {
    if (!active) return;
    battery = value;
    value.addEventListener('chargingchange', wake);
    value.addEventListener('levelchange', wake);
    wake();
  }).catch(() => console.warn('无法获取设备电量'));
  return () => {
    active = false;
    device.connection?.removeEventListener('change', wake);
    battery?.removeEventListener('chargingchange', wake);
    battery?.removeEventListener('levelchange', wake);
  };
}
export function deferReason(settings: AnalysisSettings) {
  const connection = (navigator as Navigator & { connection?: Connection }).connection;
  if (settings.wifi && connection?.type !== 'wifi') return connection?.type ? '等待 Wi-Fi' : '无法确认 Wi-Fi，请调整分析设置';
  if (settings.power && battery && !battery.charging && battery.level <= .2) return '电量不足，等待充电';
  if (foreground.size) return '等待前台任务结束';
  return '';
}

type Ledger = { day: string; reserved: number; total: number; charges: Record<string,number> };
const ledgerKey = (owner: string) => 'resource-analysis-usage:' + owner;
export function todayUsage(owner: string): Ledger {
  const day = new Date().toDateString();
  const stored = localStorage.getItem(ledgerKey(owner));
  const data = stored && JSON.parse(stored);
  return data?.day === day ? data : { day, reserved: 0, total: 0, charges: {} };
}
// Reserve before dispatch. A crash or missing usage receipt must not free already spent quota.
export function reserveOutput(owner: string, limit: number, tokens: number) {
  const usage = todayUsage(owner);
  if (limit && usage.reserved + tokens > limit) return;
  usage.reserved += tokens;
  localStorage.setItem(ledgerKey(owner), JSON.stringify(usage));
  return (receipt?: VideoUsage) => {
    if (!receipt) return;
    const latest = todayUsage(owner);
    if (latest.day !== usage.day) return;
    if (receipt.output != null) latest.reserved += receipt.output - tokens;
    latest.total += receipt.total ?? (receipt.input ?? 0) + (receipt.output ?? 0);
    if (receipt.unit && receipt.chargedAmount != null) latest.charges[receipt.unit] = (latest.charges[receipt.unit] ?? 0) + receipt.chargedAmount;
    localStorage.setItem(ledgerKey(owner), JSON.stringify(latest));
  };
}
