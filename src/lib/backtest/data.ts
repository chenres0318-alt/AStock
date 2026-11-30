/**
 * 回测用长历史日 K。
 *
 * 主源走东财 push2his：一次请求就能拿到全部历史（510300 从 2012 年起 3500+ 根，前复权），
 * 21 只 ETF 扫描只要 21 次请求，不会触发限流。
 *
 * 备源是腾讯 fqkline 分段拼接：newfqkline 一次只给 640 根（约 2.5 年），
 * 250 日均线预热后几乎不剩可交易区间，所以用 start/end 往回翻。实测相邻两段同一天
 * 收盘价完全一致，拼接不会跳空；但该接口在短时间高频请求后会返回 501，只作兜底。
 */

import { cached } from "../cache";
import { toEastMoneySecId, toTencentCode } from "../codes";
import { fetchEastMoneyKline } from "../sources/eastmoney";
import { fetchTencentKline, fetchTencentKlineRange } from "../sources/tencent";
import { mergeBars, shiftDate } from "./bars";
import type { BtBar } from "./gridMa";

/** 数据来源：东财全量 / 腾讯分段 / 腾讯最近 640 根（降级） */
export type LongBarSource = "eastmoney" | "tencent-range" | "tencent-recent";

export type LongBars = {
  bars: BtBar[];
  source: LongBarSource;
};

/** 单次请求能拿到的最大根数（腾讯） */
const CHUNK = 640;
/** 最多翻多少段，防止异常数据导致死循环 */
const MAX_CHUNKS = 12;
/** 缓存 30 分钟 */
const TTL = 30 * 60_000;

type RawBar = { time: string; open: number; high: number; low: number; close: number };

function toBtBars(bars: RawBar[]): BtBar[] {
  return bars.map((bar) => ({
    time: bar.time,
    open: bar.open,
    high: bar.high,
    low: bar.low,
    close: bar.close,
  }));
}

function cutoffOf(years: number): string {
  const today = new Date().toISOString().slice(0, 10);
  return shiftDate(today, -Math.round(years * 365.25));
}

async function loadFromEastMoney(code: string, years: number): Promise<BtBar[]> {
  const cutoff = cutoffOf(years);
  const bars = await fetchEastMoneyKline(toEastMoneySecId(code), Math.ceil(years * 250) + 40);
  return toBtBars(bars).filter((bar) => bar.time >= cutoff);
}

async function loadFromTencent(code: string, years: number): Promise<BtBar[]> {
  const cutoff = cutoffOf(years);
  const tx = toTencentCode(code);
  let end = new Date().toISOString().slice(0, 10);
  let merged: BtBar[] = [];

  for (let i = 0; i < MAX_CHUNKS; i += 1) {
    const chunk = await fetchTencentKlineRange(tx, cutoff, end, CHUNK);
    if (!chunk.length) break;
    const bars = toBtBars(chunk);
    const earliest = bars.reduce((min, bar) => (bar.time < min ? bar.time : min), bars[0].time);
    merged = mergeBars(merged, bars);
    if (earliest <= cutoff || earliest >= end) break;
    end = shiftDate(earliest, -1);
  }

  return merged.filter((bar) => bar.time >= cutoff);
}

/** 回测用日 K，默认取 8 年前复权序列并按代码缓存。
 *  东财拿不到就走腾讯分段，再不行退到腾讯最近 640 根，并把降级情况告诉调用方。 */
export async function fetchLongDailyBars(code: string, years = 8): Promise<LongBars> {
  const tx = toTencentCode(code);
  const span = Math.min(20, Math.max(1, Math.round(years)));
  return cached(
    `bt:kline:${tx}:${span}`,
    TTL,
    async (): Promise<LongBars> => {
      try {
        const bars = await loadFromEastMoney(tx, span);
        if (bars.length > 300) return { bars, source: "eastmoney" };
      } catch {
        // 东财不可用时退回腾讯
      }
      try {
        const bars = await loadFromTencent(tx, span);
        if (bars.length > 300) return { bars, source: "tencent-range" };
      } catch {
        // 腾讯分段也被限流，退到最近 640 根
      }
      const recent = await fetchTencentKline(tx, "day", 640);
      return { bars: toBtBars(recent), source: "tencent-recent" };
    },
    (result) => result.bars.length > 0,
    Math.ceil((span * 250) / 20),
  );
}
