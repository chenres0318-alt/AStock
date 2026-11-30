/**
 * 回测用长历史日 K。
 *
 * 腾讯 newfqkline 一次最多回 640 根（约 2.5 年），250 日均线预热后只剩 390 天左右，
 * 覆盖不到一个完整的牛熊。这里用 fqkline 的 start/end 分段往回翻，拼成 8 年（可调）的序列。
 * 各段都是同一天的 qfq 快照，实测同一天的收盘价在相邻两段里完全一致，所以拼接不会产生跳空。
 */

import { cached } from "../cache";
import { toTencentCode } from "../codes";
import { fetchTencentKlineRange } from "../sources/tencent";
import { mergeBars, shiftDate } from "./bars";
import type { BtBar } from "./gridMa";

/** 单次请求能拿到的最大根数 */
const CHUNK = 640;
/** 最多翻多少段，防止异常数据导致死循环 */
const MAX_CHUNKS = 12;
/** 缓存 30 分钟 */
const TTL = 30 * 60_000;

async function loadChunks(code: string, years: number): Promise<BtBar[]> {
  const today = new Date().toISOString().slice(0, 10);
  const cutoff = shiftDate(today, -Math.round(years * 365.25));
  let end = today;
  let merged: BtBar[] = [];

  for (let i = 0; i < MAX_CHUNKS; i += 1) {
    const chunk = await fetchTencentKlineRange(code, cutoff, end, CHUNK);
    if (!chunk.length) break;
    const bars: BtBar[] = chunk.map((bar) => ({
      time: bar.time,
      open: bar.open,
      high: bar.high,
      low: bar.low,
      close: bar.close,
    }));
    const earliest = bars.reduce((min, bar) => (bar.time < min ? bar.time : min), bars[0].time);
    merged = mergeBars(merged, bars);
    if (earliest <= cutoff || earliest >= end) break;
    end = shiftDate(earliest, -1);
  }

  return merged.filter((bar) => bar.time >= cutoff);
}

/** 回测用日 K，默认取 8 年前复权序列并按代码缓存。 */
export async function fetchLongDailyBars(code: string, years = 8): Promise<BtBar[]> {
  const tx = toTencentCode(code);
  const span = Math.min(20, Math.max(1, Math.round(years)));
  return cached(
    `bt:kline:${tx}:${span}`,
    TTL,
    () => loadChunks(tx, span),
    (bars) => bars.length > 0,
    Math.ceil((span * 250) / 20),
  );
}
