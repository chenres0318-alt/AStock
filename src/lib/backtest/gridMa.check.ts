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

/** 建仓价：默认为 72，30% 仓位。 */
const ENTRY = 72;

// 1. 三线之下首次上穿 MA5（这里是 MA3）才建仓，仓位为总权益的 30%
{
  const result = run([ENTRY, ENTRY, ENTRY]);
  eq(result.trades.length, 1, "只有一笔建仓");
  eq(result.trades[0].side, "buy", "建仓是买入");
  eq(result.trades[0].reason, "建仓", "建仓原因");
  ok(result.trades[0].shares >= 1900, `建仓股数接近 30% 仓位，实际 ${result.trades[0].shares}`);
  ok(result.trades[0].shares < 2150, `建仓股数没有超过 30%，实际 ${result.trades[0].shares}`);
  ok(result.trades[0].positionPct > 0.28 && result.trades[0].positionPct < 0.32, "建仓后仓位约 30%");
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

// 5. -20%、-30% 各加一次，每次买入 5% 权益市值，最多两次
{
  const result = run([ENTRY, 70.5, 69.1, 67.6, 66.2, 64.7, 57.5, 57.5, 50.3, 50.3, 43.1, 43.1]);
  eq(result.stats.adds, 2, "最多加仓两次");
  const addTrades = result.trades.filter((t) => t.reason.includes("加仓"));
  eq(addTrades.length, 2, "两笔加仓都在明细里");
  ok(addTrades[0].reason.includes("20%"), `第一次加仓在 -20%，实际 ${addTrades[0].reason}`);
  ok(addTrades[1].reason.includes("30%"), `第二次加仓在 -30%，实际 ${addTrades[1].reason}`);
  for (const trade of addTrades) {
    const point = result.curve.find((item) => item.time === trade.time);
    ok(point != null && point.equity > 0, "加仓当天有净值记录");
    if (!point) continue;
    const ratio = trade.amount / point.equity;
    ok(ratio > 0.04 && ratio < 0.06, `单次加仓约 5% 权益，实际 ${(ratio * 100).toFixed(1)}%`);
  }
}

// 6. 先低吸两格、再涨到 +10%：只卖已买入的格数，第 5 格并入减仓
{
  const result = run([ENTRY, 70.5, 69.1, 73.5, 74.9, 76.4, 77.9, 79.3, 79.3, 79.3, 79.3]);
  eq(result.stats.gridBuys, 2, "下跌先低吸两格");
  eq(result.stats.gridSells, 2, "网格卖出不超过已买入格数");
  eq(result.stats.cutsScale, 1, "+10% 触发一次减仓");
  ok(
    !result.trades.some((t) => t.reason.includes("网格卖出 +10%")),
    "第 5 格不单独卖，并入减仓 B",
  );
  const scaleTrade = result.trades.find((t) => t.reason.includes("涨 10%"));
  ok(scaleTrade != null, "减仓明细存在");
  ok(scaleTrade!.reason.includes("减仓 5%"), `单档减仓比例为 5%，实际 ${scaleTrade!.reason}`);
}

// 7. 减仓不会把持仓市值压到总权益 10% 以下
{
  const result = run([ENTRY, 79.2, 79.2, 79.2], { scalePct: 0.9 });
  eq(result.stats.cutsScale, 1, "涨 10% 触发一次减仓");
  const cut = result.trades.find((t) => t.reason.includes("减仓"));
  ok(cut != null, "减仓明细存在");
  ok(
    cut!.positionPct >= 0.1 && cut!.positionPct < 0.13,
    `减仓后停在该轮 10% 权益底仓（向上取整到整手），实际 ${(cut!.positionPct * 100).toFixed(1)}%`,
  );
  ok(cut!.shares < 2000, `没有一次卖光，实际卖出 ${cut!.shares} 股`);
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

// 8c. 站上三线时把仓位平衡到 30% 权益：高于则减、低于则补
{
  const up = [ENTRY, 70.5, 69.1, 67.6, 66.2, 64.7];
  for (let v = 67; v <= 92; v += 1) up.push(v);
  up.push(92, 92);
  const sold = run(up);
  const cut = sold.trades.find((t) => t.reason.includes("站上三线减仓平衡"));
  ok(cut != null, "仓位高于 30% 时站上三线要减仓平衡");
  ok(
    cut!.positionPct > 0.28 && cut!.positionPct < 0.32,
    `平衡后仓位回到 30%，实际 ${(cut!.positionPct * 100).toFixed(1)}%`,
  );

  const down = [ENTRY, 79.2];
  for (let v = 70; v >= 62; v -= 1) down.push(v);
  for (let v = 63; v <= 92; v += 1) down.push(v);
  down.push(92, 92);
  const bought = run(down, { scalePct: 0.9 });
  const fill = bought.trades.find((t) => t.reason.includes("站上三线补仓平衡"));
  ok(fill != null, "仓位低于 30% 时站上三线要补仓平衡");
  ok(
    fill!.positionPct > 0.28 && fill!.positionPct < 0.32,
    `补仓后仓位回到 30%，实际 ${(fill!.positionPct * 100).toFixed(1)}%`,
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
  eq(Math.round(DEFAULT_PARAMS.addPct * 100), 5, "默认每次加仓 5% 权益");
  eq(DEFAULT_PARAMS.floorPct, 0.1, "默认底仓为 10% 总权益");
  eq(DEFAULT_PARAMS.balancePct, 0.3, "默认平衡目标 30% 总权益");
  eq(DEFAULT_PARAMS.scalePct, 0.05, "默认每档减 5%");
  eq(DEFAULT_PARAMS.balanceMode, "cross", "默认平衡只在首次站上三线时做");
  eq(Math.round(DEFAULT_PARAMS.entryPct * 100), 30, "默认建仓 30% 总权益");
  eq(Math.round(DEFAULT_PARAMS.gridCellPct * 100), 2, "默认每格 2%");
  eq(Math.round(DEFAULT_PARAMS.gridStep * 100), 2, "默认网格步进 2%");
  eq(Math.round(DEFAULT_PARAMS.gridBand * 100), 10, "默认网格上下限 10%");
}

console.log("backtest gridMa checks passed");
