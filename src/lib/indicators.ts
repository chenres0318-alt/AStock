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
  ma4: number | null;
  ma7: number | null;
  ma20: number | null;
};

export type RibbonSignal = {
  time: string;
  side: "buy" | "sell";
  close: number;
  gain: number | null;
};

/**
 * K 线叠加 4 / 7 / 20 日收盘均线。
 * 周、月线：收盘站上 20 日且 4 日上穿 7 日才买，跌破 20 日或 4 日下穿 7 日卖。
 * 日线不在这里标买卖。
 */
export function buildMaLines(bars: KBar[]): { points: MaLinePoint[]; signals: RibbonSignal[] } {
  const closes = bars.map((bar) => bar.close);
  const points: MaLinePoint[] = bars.map((bar, i) => ({
    time: bar.time,
    ma4: maAt(closes, 4, i),
    ma7: maAt(closes, 7, i),
    ma20: maAt(closes, 20, i),
  }));
  const signals: RibbonSignal[] = [];
  let holding = false;
  for (let i = 1; i < bars.length; i += 1) {
    const cur = points[i];
    const prev = points[i - 1];
    if (cur.ma4 == null || cur.ma7 == null || cur.ma20 == null || prev.ma4 == null || prev.ma7 == null) continue;
    const crossUp = prev.ma4 <= prev.ma7 && cur.ma4 > cur.ma7;
    const crossDown = prev.ma4 >= prev.ma7 && cur.ma4 < cur.ma7;
    const buy = crossUp && closes[i] > cur.ma20;
    const sell = crossDown || closes[i] < cur.ma20;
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
