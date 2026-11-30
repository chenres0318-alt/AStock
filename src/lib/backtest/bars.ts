/** 回测用的纯工具：日期位移与 K 线合并。不依赖网络，便于自检。 */

import type { BtBar } from "./gridMa";

export function shiftDate(date: string, days: number): string {
  const ts = Date.parse(`${date}T00:00:00Z`);
  if (!Number.isFinite(ts)) return date;
  return new Date(ts + days * 86_400_000).toISOString().slice(0, 10);
}

/** 按时间升序合并，重复日期只保留后者（后抓到的段更新时间更近）。 */
export function mergeBars(base: BtBar[], extra: BtBar[]): BtBar[] {
  const map = new Map<string, BtBar>();
  for (const bar of base) map.set(bar.time, bar);
  for (const bar of extra) map.set(bar.time, bar);
  return Array.from(map.values()).sort((a, b) => (a.time < b.time ? -1 : a.time > b.time ? 1 : 0));
}
