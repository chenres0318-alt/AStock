/**
 * 均线 + 网格回测引擎自检。
 *
 * 为了用短样本覆盖规则，测试里把长均线缩成 [10,20,30]、上穿均线缩成 MA3；
 * 规则本身（网格格数、加仓档位、减仓地板）与生产参数一致。
 * 价格带宽 = 40 根 100 的平台 + 从 99 线性跌到 70，确保建仓时收盘同时低于三条均线。
 */

import { DEFAULT_PARAMS, runBacktest, type BtBar, type BtParams, type BtResult } from "./gridMa.ts";

function eq(actual: unknown, expected: unknown, message: string) {
  if (actual !== expected) {
    throw new Error(`${message}：期望 ${String(expected)}，实际 ${String(actual)}`);
  }
}

function ok(cond: unknown, message: string) {
  if (!cond) throw new Error(message);
}

function tape(closes: number[]): BtBar[] {
  return closes.map((close, i) => ({ time: `D${String(i).padStart(3, "0")}`, open: close, high: close, low: close, close }));
}

/** 建仓前的公共走势：40 根 100 平台 + 30 根线性下跌到 70。 */
function base(): number[] {
  const closes: number[] = [];
  for (let i = 0; i < 40; i += 1) closes.push(100);
  for (let value = 99; value >= 70; value -= 1) closes.push(value);
  return closes;
}

function run(tail: number[], over: Partial<BtParams> = {}): BtResult {
  return runBacktest(tape([...base(), ...tail]), {
    ...DEFAULT_PARAMS,
    maPeriods: [10, 20, 30],
    entryMa: 3,
    ...over,
  });
}

/** 建仓价：默认为 72，25% 仓位。 */
const ENTRY = 72;

// 1. 三线之下首次上穿 MA5（这里是 MA3）才建仓
{
  const result = run([ENTRY, ENTRY, ENTRY]);
  eq(result.trades.length, 1, "只有一笔建仓");
  eq(result.trades[0].side, "buy", "建仓是买入");
  eq(result.trades[0].reason, "建仓", "建仓原因");
  ok(result.trades[0].shares >= 1600, `建仓股数接近 25% 仓位，实际 ${result.trades[0].shares}`);
  ok(result.trades[0].shares < 1800, `建仓股数没有超过 25%，实际 ${result.trades[0].shares}`);
  ok(result.trades[0].positionPct > 0.2 && result.trades[0].positionPct < 0.26, "建仓后仓位约 25%");
}

// 2. 平台上涨不建仓：价格一直在均线上方
{
  const flat = Array.from({ length: 60 }, () => 100);
  const result = runBacktest(tape(flat), { ...DEFAULT_PARAMS, maPeriods: [10, 20, 30], entryMa: 3 });
  eq(result.trades.length, 0, "均线上方横盘不产生交易");
}

// 3. 向下网格：-2%~-10% 五格各买一次，触及 -10% 停网格
{
  const result = run([ENTRY, 70.5, 69.1, 67.6, 66.2, 64.7, 64.7, 64.7]);
  eq(result.stats.gridBuys, 5, "下跌五格全部买入");
  eq(result.stats.gridSells, 0, "下跌段没有网格卖出");
  eq(result.stats.adds, 0, "未到 -20% 不加仓");
  const gridTrades = result.trades.filter((t) => t.reason.startsWith("网格买入"));
  ok(gridTrades.length === 5, "五笔网格买入都在明细里");
  ok(gridTrades[0].positionPct > result.trades[0].positionPct, "网格买入后仓位变高");
}

// 4. 跌破 -10% 停网格，反弹回 -8% 后重启，还能继续向上卖格子
{
  const result = run([ENTRY, 70.5, 69.1, 67.6, 66.2, 64.7, 66.3, 73.44, 73.44]);
  eq(result.stats.gridBuys, 5, "停网格前买满五格");
  ok(result.stats.gridSells >= 1, `反弹后网格重启并能卖出，实际 ${result.stats.gridSells}`);
}

// 5. -20%、-30% 各加一次，最多两次
{
  const result = run([ENTRY, 70.5, 69.1, 67.6, 66.2, 64.7, 57.5, 57.5, 50.3, 50.3, 43.1, 43.1]);
  eq(result.stats.adds, 2, "最多加仓两次");
  const addTrades = result.trades.filter((t) => t.reason.includes("加仓"));
  eq(addTrades.length, 2, "两笔加仓都在明细里");
  ok(addTrades[0].reason.includes("20%"), `第一次加仓在 -20%，实际 ${addTrades[0].reason}`);
  ok(addTrades[1].reason.includes("30%"), `第二次加仓在 -30%，实际 ${addTrades[1].reason}`);
}

// 6. 先低吸两格、再涨到 +10%：只卖已买入的格数，第 5 格并入减仓
{
  const result = run([ENTRY, 70.5, 69.1, 73.5, 74.9, 76.4, 77.9, 79.3, 79.3]);
  eq(result.stats.gridBuys, 2, "下跌先低吸两格");
  eq(result.stats.gridSells, 2, "网格卖出不超过已买入格数");
  eq(result.stats.cutsScale, 1, "+10% 触发一次减仓");
  ok(
    !result.trades.some((t) => t.reason.includes("网格卖出 +10%")),
    "第 5 格不单独卖，并入减仓 B",
  );
  const scaleTrade = result.trades.find((t) => t.reason.includes("涨 10%"));
  ok(scaleTrade != null, "减仓明细存在");
  ok(scaleTrade!.reason.includes("10%"), "减仓比例为 10%");
}

// 7. 持续上涨时仓位被逐档削薄，但始终不低于本轮建仓份额的 30% 底仓
{
  const result = run([ENTRY, 73.4, 79.2, 86.4, 93.6, 100.8, 108, 115.2, 122.4]);
  ok(result.stats.cutsScale >= 4, `连续涨 10% 连续减仓，实际 ${result.stats.cutsScale}`);
  const finalPositionPct =
    result.curve.length > 0 ? result.curve[result.curve.length - 1].positionPct : 0;
  ok(finalPositionPct > 0.02, `减仓后仍留有底仓，实际仓位 ${(finalPositionPct * 100).toFixed(1)}%`);
  const cutTrades = result.trades.filter((t) => t.reason.includes("涨 "));
  const lastCut = cutTrades[cutTrades.length - 1];
  ok(lastCut != null, "有按档位减仓的记录");
  ok(
    lastCut.shares <= cutTrades[0].shares,
    `减仓股数不会越减越多，最后 ${lastCut.shares} 股 ≤ 首次 ${cutTrades[0].shares} 股`,
  );
  const baseShares = result.trades[0].shares;
  const finalShares = Math.round(result.curve[result.curve.length - 1].positionValue / 122.4);
  ok(finalShares >= baseShares * 0.3, `底仓不低于建仓份额的 30%，实际 ${finalShares}/${baseShares}`);
}

// 8. 不再清仓：站上三线后又全部跌破，仓位仍保留，只由减仓 B 逐档削减
{
  const tail = [ENTRY];
  let price = ENTRY;
  for (let i = 0; i < 24; i += 1) {
    price += 2;
    tail.push(price);
  }
  for (let i = 0; i < 24; i += 1) {
    price -= 3;
    tail.push(price);
  }
  const result = run(tail);
  const last = result.curve[result.curve.length - 1];
  ok(last.positionValue > 0, `跌破三线后仍持有底仓，实际市值 ${last.positionValue}`);
  ok(!result.trades.some((t) => t.reason.includes("清仓")), "引擎里已经没有清仓动作");
  ok(result.stats.cutsScale >= 1, `上涨段至少减仓一次，实际 ${result.stats.cutsScale}`);
}

// 8b. 建仓时本来就在三线之下，不能立刻把仓位卖掉
{
  const result = run([ENTRY, ENTRY, ENTRY, ENTRY]);
  eq(result.stats.sells, 0, "刚建仓没有卖出");
  eq(result.stats.cutsScale, 0, "刚建仓不触发减仓");
}

// 8c. 加仓 ③ 只在持仓低于底仓时补，正常持仓不会被额外买入
{
  const result = run([ENTRY, 80, 86, 86]);
  eq(result.stats.topUps, 0, "仓位高于底仓时不补底仓");
  ok(
    !result.trades.some((t) => t.reason.includes("补足底仓")),
    "没有多余的补底仓成交",
  );
}

// 9. 费用与滑点让成交价偏离收盘价
{
  const result = run([ENTRY, ENTRY], { slippage: 0.01, buyFee: 0.001 });
  const first = result.trades[0];
  ok(first.price > ENTRY, `买入价含正滑点，实际 ${first.price}`);
  ok(first.fee > 0, "买入手续费计入");
  ok(result.stats.feeTotal > 0, "累计费用为正");
}

// 10. 默认参数下的格数与档位自洽
{
  const cells = Math.floor(DEFAULT_PARAMS.gridBand / DEFAULT_PARAMS.gridStep + 1e-9);
  eq(cells, 5, "默认 ±10% 区间、2% 间距是 5 格");
  eq(DEFAULT_PARAMS.addCount, 2, "默认最多加仓两次");
  eq(DEFAULT_PARAMS.keepFloor, 0.3, "默认保留 30% 底仓");
  eq(DEFAULT_PARAMS.scalePct, 0.1, "默认每档减 10%");
  eq(Math.round(DEFAULT_PARAMS.entryPct * 100), 25, "默认建仓 25%");
  eq(Math.round(DEFAULT_PARAMS.gridCellPct * 100), 3, "默认每格 3%");
  eq(Math.round(DEFAULT_PARAMS.gridStep * 100), 2, "默认网格步进 2%");
  eq(Math.round(DEFAULT_PARAMS.gridBand * 100), 10, "默认网格上下限 10%");
}

console.log("backtest gridMa checks passed");
