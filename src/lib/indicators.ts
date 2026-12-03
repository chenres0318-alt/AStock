import { emaSeries, maAt } from "./ma";
import type { KBar } from "./types";

export type MacdPoint = {
  dif: number;
  dea: number;
  hist: number;
};

export function macdSeries(closes: number[]): Array<MacdPoint | null> {
  const ema12 = emaSeries(closes, 12);
  const ema26 = emaSeries(closes, 26);
  const difVals: number[] = [];
  const map: number[] = [];
  for (let i = 0; i < closes.length; i += 1) {
    if (ema12[i] == null || ema26[i] == null) continue;
    difVals.push(ema12[i]! - ema26[i]!);
    map.push(i);
  }
  const deaVals = emaSeries(difVals, 9);
  const out: Array<MacdPoint | null> = Array(closes.length).fill(null);
  for (let j = 0; j < difVals.length; j += 1) {
    if (deaVals[j] == null) continue;
    const dif = difVals[j];
    const dea = deaVals[j]!;
    out[map[j]] = { dif, dea, hist: 2 * (dif - dea) };
  }
  return out;
}

export type MaLinePoint = {
  time: string;
  ma5: number | null;
  ma10: number | null;
  ma60: number | null;
};

export type RibbonSignal = {
  time: string;
  side: "buy" | "sell";
  close: number;
  gain: number | null;
};

/**
 * K 线叠加 5 / 10 / 60 日收盘均线，和看图的三条线是同一套。
 * 周、月线：收盘站上 60 日且 5 日上穿 10 日才买，跌破 60 日或 5 日下穿 10 日卖。
 * 日线不在这里标买卖。
 */
export function buildMaLines(bars: KBar[]): { points: MaLinePoint[]; signals: RibbonSignal[] } {
  const closes = bars.map((bar) => bar.close);
  const points: MaLinePoint[] = bars.map((bar, i) => ({
    time: bar.time,
    ma5: maAt(closes, 5, i),
    ma10: maAt(closes, 10, i),
    ma60: maAt(closes, 60, i),
  }));
  const signals: RibbonSignal[] = [];
  let holding = false;
  for (let i = 1; i < bars.length; i += 1) {
    const cur = points[i];
    const prev = points[i - 1];
    if (cur.ma5 == null || cur.ma10 == null || cur.ma60 == null || prev.ma5 == null || prev.ma10 == null) continue;
    const crossUp = prev.ma5 <= prev.ma10 && cur.ma5 > cur.ma10;
    const crossDown = prev.ma5 >= prev.ma10 && cur.ma5 < cur.ma10;
    const buy = crossUp && closes[i] > cur.ma60;
    const sell = crossDown || closes[i] < cur.ma60;
    if (holding && sell) {
      signals.push({ time: bars[i].time, side: "sell", close: closes[i], gain: null });
      holding = false;
    } else if (!holding && buy) {
      signals.push({ time: bars[i].time, side: "buy", close: closes[i], gain: null });
      holding = true;
    }
  }
  return { points, signals };
}

/** 区间涨跌：起点收盘到终点收盘。from / to 顺序不限。 */
export function klineRangeChange(bars: KBar[], from: string, to: string) {
  const start = from <= to ? from : to;
  const end = from <= to ? to : from;
  const slice = bars.filter((bar) => bar.time >= start && bar.time <= end);
  if (slice.length === 0 || !(slice[0].close > 0)) return null;
  const first = slice[0];
  const last = slice[slice.length - 1];
  return {
    from: first.time,
    to: last.time,
    start: first.close,
    end: last.close,
    change: last.close - first.close,
    pct: last.close / first.close - 1,
    count: slice.length,
  };
}
