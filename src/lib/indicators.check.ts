/**
 * 均线原语 + 日线 MACD / 均线叠加 / 区间涨跌的自检。
 * 只覆盖生产代码在用的函数（ma.ts、indicators.ts），已下线的旧选股规则不再保留。
 */
import { maAt, emaSeries, priceOnMa, closeOnMa, aboveMa, belowMa, maRising } from "./ma.ts";
import { buildMaLines, klineRangeChange, macdSeries } from "./indicators.ts";
import type { KBar } from "./types.ts";

function assert(cond: unknown, message: string) {
  if (!cond) throw new Error(message);
}

function eq(actual: unknown, expected: unknown, message: string) {
  assert(actual === expected, `${message}: expected ${expected}, got ${actual}`);
}

function almost(a: number | null, b: number, eps = 1e-9) {
  assert(a != null && Math.abs(a - b) < eps, `expected ${b}, got ${a}`);
}

function barsFromCloses(closes: number[]): KBar[] {
  return closes.map((close, i) => {
    const prev = i === 0 ? close : closes[i - 1];
    const open = Number((prev * 0.4 + close * 0.6).toFixed(4));
    return {
      time: new Date(Date.UTC(2024, 0, 2 + i)).toISOString().slice(0, 10),
      open,
      high: Number((Math.max(open, close) * 1.01).toFixed(4)),
      low: Number((Math.min(open, close) * 0.99).toFixed(4)),
      close,
      volume: 1000 + (i % 5) * 30,
    };
  });
}

function rising(days: number, start = 10, step = 0.2): number[] {
  return Array.from({ length: days }, (_, i) => Number((start + i * step).toFixed(4)));
}

function falling(days: number, start = 20, step = 0.15): number[] {
  return Array.from({ length: days }, (_, i) => Number((start - i * step).toFixed(4)));
}

// maAt：窗口边界
eq(maAt([1, 2, 3, 4], 2, 1), 1.5, "maAt 两根均值");
eq(maAt([1, 2, 3, 4], 4, 3), 2.5, "maAt 四根均值");
eq(maAt([1, 2, 3, 4], 2, 0), null, "maAt 不足窗口返回 null");
eq(maAt([1, 2, 3, 4], 2, 4), null, "maAt 越界返回 null");

// emaSeries：常数序列收敛到自身，不足窗口全 null
const flat = Array.from({ length: 12 }, () => 10);
const flatEma = emaSeries(flat, 3);
eq(flatEma[1], null, "ema 预热期 null");
almost(flatEma[2], 10);
almost(flatEma[11], 10);
eq(emaSeries([1, 2], 5)[0], null, "ema 序列短于周期");

// priceOnMa：四舍五入到分，避免浮点假跌破
assert(priceOnMa(22.549999999, 22.55), "分位相等应算站上");
assert(!priceOnMa(22.54, 22.55), "低一分钱不算站上");
assert(!priceOnMa(10, null), "没有均线不算站上");
assert(!priceOnMa(Number.NaN, 10), "NaN 不算站上");

// closeOnMa：不做四舍五入，相等算站上
assert(closeOnMa([10, 10, 10, 10, 10], 4, 4), "收盘等于均线算站上");
assert(!closeOnMa([10, 10, 10, 10, 9.99], 4, 4), "收盘低于均线不算站上");
assert(!closeOnMa([10, 10, 10], 4, 2), "均线未成型时不算站上");

// aboveMa / belowMa：严格大于、严格小于
assert(!aboveMa([10, 10, 10, 10, 10], 4, 4), "相等不算严格站上");
assert(aboveMa([10, 10, 10, 10, 10.01], 4, 4), "高一分钱算严格站上");
assert(!belowMa([10, 10, 10, 10, 10], 4, 4), "相等不算跌破");
assert(belowMa([10, 10, 10, 10, 9.99], 4, 4), "低一分钱算跌破");

// maRising：拐头向上
assert(maRising(rising(10), 5, 9), "上涨序列 MA5 应向上");
assert(!maRising(falling(10), 5, 9), "下跌序列 MA5 不应向上");
assert(!maRising([1, 2, 3, 4], 4, 2), "均线未成型不算向上");

// macdSeries：常数序列 DIF/DEA/柱都归零；40 根才够 EMA26 与 DEA9 都成型
const macdFlat = macdSeries(Array.from({ length: 40 }, () => 10));
assert(macdFlat[24] == null, "不足 26 根时 MACD 为 null");
assert(macdFlat[39] != null, "40 根后 MACD 应成型");
almost(macdFlat[39]?.dif ?? null, 0);
almost(macdFlat[39]?.hist ?? null, 0);
const macdUp = macdSeries(rising(60));
assert(macdUp[59] != null, "MACD 后段应有值");
assert((macdUp[59]?.dif ?? 0) > 0, "持续上涨 DIF 应为正");

// buildMaLines：点数与 K 线一致，均线预热期为 null，买卖交替
// 先横盘、再回踩、再拉起：MA5 上穿 MA10 且收盘在 MA60 上方，才会记买入
const upCloses = [
  ...Array.from({ length: 70 }, () => 20),
  ...falling(6, 19.75, 0.25),
  ...rising(12, 18.75, 0.5),
  ...falling(10, 24.75, 0.6),
];
const upBars = barsFromCloses(upCloses);
const ribbon = buildMaLines(upBars);
eq(ribbon.points.length, upBars.length, "均线点数应与 K 线一致");
eq(ribbon.points[3].ma5, null, "第 4 根还没有 MA5");
assert(ribbon.points[4].ma5 != null, "第 5 根开始有 MA5");
eq(ribbon.points[8].ma10, null, "第 9 根还没有 MA10");
assert(ribbon.points[9].ma10 != null, "第 10 根开始有 MA10");
eq(ribbon.points[58].ma60, null, "第 59 根还没有 MA60");
assert(ribbon.points[59].ma60 != null, "第 60 根开始有 MA60");
assert(ribbon.signals.length > 0, "回踩后拉起应出现买入信号");
assert(ribbon.signals[0].side === "buy", "第一个信号应是买入");
assert(ribbon.signals.some((s) => s.side === "sell"), "涨完回落应出现卖出信号");
for (let i = 1; i < ribbon.signals.length; i += 1) {
  assert(ribbon.signals[i].side !== ribbon.signals[i - 1].side, "买卖信号应交替");
}
const downRibbon = buildMaLines(
  barsFromCloses([...Array.from({ length: 70 }, () => 20), ...falling(30, 19.5, 0.3)]),
);
assert(!downRibbon.signals.some((s) => s.side === "buy"), "单边下跌不应有买入信号");
eq(downRibbon.signals.length, 0, "空仓时的跌破不单独记信号");

// klineRangeChange：区间与顺序无关
const rangeBars = barsFromCloses([10, 11, 12, 13, 14]);
const range = klineRangeChange(rangeBars, rangeBars[1].time, rangeBars[3].time);
assert(range != null, "区间应能算出");
eq(range?.count, 3, "区间应含 3 根");
eq(range?.start, 11, "区间起点收盘");
eq(range?.end, 13, "区间终点收盘");
const reversed = klineRangeChange(rangeBars, rangeBars[3].time, rangeBars[1].time);
eq(reversed?.count, 3, "起止颠倒结果应一致");
eq(klineRangeChange(rangeBars, "2030-01-01", "2030-01-05"), null, "空区间返回 null");

console.log("indicators.check ok", {
  points: ribbon.points.length,
  signals: ribbon.signals.length,
  range: range?.pct.toFixed(4),
});
