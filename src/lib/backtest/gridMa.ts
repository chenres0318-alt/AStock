/**
 * 均线 + 网格回测引擎。
 *
 * 规则来自 2026-11-30 对话逐条确认的版本，纯函数、不碰网络，便于单测与参数扫描：
 *
 * 1. 建仓：空仓（或仓位不足）时，收盘同时低于 MA60/MA120/MA250，且**首次**上穿 MA5，
 *    把持仓市值补到总权益的 30%（不足则补、多则不管）。
 * 2. 网格：以建仓日收盘价为基准价，±10% 区间、2% 一格（上下各 5 格），每格 2% 总权益。
 *    向下逐格买入，向上逐格卖出，每格只成交一次。
 * 3. 停网格：跌破 -10% 停（之后反弹回 -8% 自动重启，已成交格不重复买）；
 *    涨到 +10% 停；或收盘同时站上三条均线停。
 * 4. 加仓：自基准价跌 20%、30% 各加一次，每次买 5% 总权益的市值，最多两次。
 * 5. 平衡：收盘同时站上三条均线时，把持仓市值对齐到总权益的 30%——
 *    低于则补、高于则减。balanceMode 决定触发口径：
 *    "cross"（默认）只在"首次站上"那一天做一次；"state" 每天检查。
 *    做成每日状态会把减仓 B 卖出的份额次日又买回来，白白付两次费用，故默认用 cross。
 * 6. 减仓 B：自基准价每涨 10% 卖出当前持仓市值的 5%，卖完持仓市值不低于总权益的 10%。
 *    涨到 +10% 那一档与网格第 5 格合并，只减仓不单卖格子。
 * 7. 不设清仓：任何情况下都留有 10% 权益的底仓，本策略永续持有。
 *
 * 成交假设：信号在收盘产生，次日开盘价成交，含双边滑点与费用；A 股一手 100 股。
 */

import { maAt } from "../ma";

export type BtBar = {
  time: string;
  open: number;
  high: number;
  low: number;
  close: number;
};

export type BtParams = {
  /** 初始资金，元 */
  initialCapital: number;
  /** 建仓上穿用的短均线，默认 5 */
  entryMa: number;
  /** 三条长均线，默认 60/120/250 */
  maPeriods: [number, number, number];
  /** 本轮目标仓位（持仓市值 / 总权益） */
  entryPct: number;
  /** 网格间距 */
  gridStep: number;
  /** 网格上下限 */
  gridBand: number;
  /** 每格投入（占总权益） */
  gridCellPct: number;
  /** 每次加仓的额外跌幅 */
  addDrop: number;
  /** 每次加仓买入的市值占总权益比例 */
  addPct: number;
  /** 最多加仓次数 */
  addCount: number;
  /** 减仓 B 的涨幅档位 */
  scaleStep: number;
  /** 减仓 B 每次卖掉当前持仓市值的比例 */
  scalePct: number;
  /** 减仓 B 之后持仓市值至少保留的总权益比例 */
  floorPct: number;
  /** 站上三线时的平衡目标（持仓市值 / 总权益） */
  balancePct: number;
  /** 平衡的触发口径：cross 只在首次站上那天做一次，state 每天检查 */
  balanceMode: "cross" | "state";
  /** 买入费用率（佣金+过户费） */
  buyFee: number;
  /** 卖出费用率（佣金+印花税+过户费） */
  sellFee: number;
  /** 单边滑点 */
  slippage: number;
};

export const DEFAULT_PARAMS: BtParams = {
  initialCapital: 500_000,
  entryMa: 5,
  maPeriods: [60, 120, 250],
  entryPct: 0.3,
  gridStep: 0.02,
  gridBand: 0.1,
  gridCellPct: 0.02,
  addDrop: 0.1,
  addPct: 0.05,
  addCount: 2,
  scaleStep: 0.1,
  scalePct: 0.05,
  floorPct: 0.1,
  balancePct: 0.3,
  balanceMode: "cross",
  buyFee: 0.00026,
  sellFee: 0.00076,
  slippage: 0.0005,
};

export type BtTrade = {
  time: string;
  side: "buy" | "sell";
  reason: string;
  price: number;
  shares: number;
  amount: number;
  fee: number;
  /** 成交后持仓市值占总权益的比例 */
  positionPct: number;
  /** 卖出时的已实现盈亏（买入为 null） */
  pnl: number | null;
};

export type BtPoint = {
  time: string;
  equity: number;
  cash: number;
  positionValue: number;
  positionPct: number;
  drawdown: number;
};

export type BtStats = {
  bars: number;
  days: number;
  totalReturn: number;
  /** 同期买入持有的收益，作为策略的对照基准 */
  buyHoldReturn: number;
  annualReturn: number;
  maxDrawdown: number;
  finalEquity: number;
  trades: number;
  buys: number;
  sells: number;
  gridBuys: number;
  gridSells: number;
  adds: number;
  /** 站上三线时平衡仓位（补或减）的次数 */
  rebalances: number;
  cutsScale: number;
  winRate: number;
  avgPositionPct: number;
  maxPositionPct: number;
  feeTotal: number;
};

export type BtResult = {
  params: BtParams;
  stats: BtStats;
  trades: BtTrade[];
  curve: BtPoint[];
  bars: BtBar[];
  warnings: string[];
};

const LOT = 100;

type Action = { side: "buy" | "sell"; reason: string; shares: number };

function lot(shares: number): number {
  return Math.floor(shares / LOT) * LOT;
}

function lotUp(shares: number): number {
  return Math.ceil(shares / LOT) * LOT;
}

/** 每日均线值打包，避免重复扫描数组。 */
function maAtSafe(values: number[], period: number, index: number): number | null {
  const value = maAt(values, period, index);
  return value != null && value > 0 ? value : null;
}

export function runBacktest(bars: BtBar[], params: BtParams = DEFAULT_PARAMS): BtResult {
  const p = params;
  const closes = bars.map((bar) => bar.close);
  const warnings: string[] = [];
  const warmup = Math.max(p.entryMa, ...p.maPeriods) + 1;
  if (bars.length <= warmup + 5) {
    warnings.push(`K 线只有 ${bars.length} 根，均线预热需要 ${warmup} 根，可交易区间过短`);
  }

  const cells = Math.max(1, Math.floor(p.gridBand / p.gridStep + 1e-9));

  let cash = p.initialCapital;
  let shares = 0;
  let cost = 0;
  let feeTotal = 0;

  let entryPrice = 0;
  let roundActive = false;
  let gridActive = false;
  let dipHalted = false;
  const bought = new Set<number>();
  const sold = new Set<number>();
  let addsDone = 0;
  /** 上一根收盘是否同时站上三线，用于"首次站上"的平衡判定 */
  let wasAbove = false;
  let scaleLevel = 0;
  let smallCell = false;
  let smallEntry = false;

  let pending: Action[] = [];
  const trades: BtTrade[] = [];
  const curve: BtPoint[] = [];

  let peak = p.initialCapital;
  let maxDrawdown = 0;
  let posSum = 0;
  let posDays = 0;
  let maxPos = 0;
  let gridBuys = 0;
  let gridSells = 0;
  let adds = 0;
  let rebalances = 0;
  let cutsScale = 0;
  let winCount = 0;
  let closeCount = 0;

  const push = (
    time: string,
    side: "buy" | "sell",
    reason: string,
    price: number,
    sharesTraded: number,
    amount: number,
    fee: number,
    pnl: number | null,
  ) => {
    const equity = cash + shares * price;
    trades.push({
      time,
      side,
      reason,
      price,
      shares: sharesTraded,
      amount,
      fee,
      positionPct: equity > 0 ? (shares * price) / equity : 0,
      pnl,
    });
  };

  const resetRound = (price: number) => {
    entryPrice = price;
    roundActive = true;
    gridActive = true;
    dipHalted = false;
    bought.clear();
    sold.clear();
    addsDone = 0;
    scaleLevel = 0;
  };

  for (let i = 0; i < bars.length; i += 1) {
    const bar = bars[i];

    // 1) 执行上一根收盘产生的委托：次日开盘价 ± 滑点
    if (pending.length) {
      for (const action of pending) {
        if (action.shares < LOT) continue;
        if (action.side === "buy") {
          const price = bar.open * (1 + p.slippage);
          const amount = price * action.shares;
          const fee = amount * p.buyFee;
          if (amount + fee > cash) {
            const affordable = lot(cash / (price * (1 + p.buyFee)));
            if (affordable < LOT) continue;
            const amount2 = price * affordable;
            const fee2 = amount2 * p.buyFee;
            cash -= amount2 + fee2;
            feeTotal += fee2;
            cost += amount2 + fee2;
            shares += affordable;
            push(bar.time, "buy", action.reason, price, affordable, amount2, fee2, null);
          } else {
            cash -= amount + fee;
            feeTotal += fee;
            cost += amount + fee;
            shares += action.shares;
            push(bar.time, "buy", action.reason, price, action.shares, amount, fee, null);
          }
        } else {
          const sellable = Math.min(action.shares, shares);
          if (sellable < LOT) continue;
          const price = bar.open * (1 - p.slippage);
          const amount = price * sellable;
          const fee = amount * p.sellFee;
          const avg = shares > 0 ? cost / shares : 0;
          const pnl = amount - fee - avg * sellable;
          cash += amount - fee;
          feeTotal += fee;
          cost -= avg * sellable;
          shares -= sellable;
          if (shares <= 0) cost = 0;
          closeCount += 1;
          if (pnl > 0) winCount += 1;
          push(bar.time, "sell", action.reason, price, sellable, amount, fee, pnl);
        }
      }
      pending = [];
    }

    // 2) 收盘评估
    if (i >= warmup) {
      const close = bar.close;
      const maEntry = maAtSafe(closes, p.entryMa, i);
      const maEntryPrev = maAtSafe(closes, p.entryMa, i - 1);
      const closePrev = closes[i - 1];
      const mas = p.maPeriods.map((period) => maAtSafe(closes, period, i));
      const allBelow = mas.every((ma) => ma != null && close < ma);
      const allAbove = mas.every((ma) => ma != null && close > ma);
      const crossUp =
        maEntry != null && maEntryPrev != null && closePrev <= maEntryPrev && close > maEntry;

      let acted = false;

      // 2.1 建仓 / 补足仓位
      if (allBelow && crossUp) {
        const equity = cash + shares * close;
        const target = lot((equity * p.entryPct) / close);
        const gap = target - shares;
        if (target < LOT && shares === 0) smallEntry = true;
        if (gap >= LOT) {
          const isNewRound = !roundActive || shares <= 0;
          pending.push({ side: "buy", reason: isNewRound ? "建仓" : "补足建仓", shares: gap });
          resetRound(close);
          acted = true;
        }
      }

      if (roundActive && !acted && shares > 0) {
        const equity2 = cash + shares * close;

        // 2.2 平衡：站上三线时把持仓市值对齐到总权益的目标比例
        const balanceAllowed = p.balanceMode === "state" || !wasAbove;
        if (allAbove && balanceAllowed) {
          const targetShares = lot((equity2 * p.balancePct) / close);
          const gap = targetShares - shares;
          if (Math.abs(gap) >= LOT) {
            pending.push({
              side: gap > 0 ? "buy" : "sell",
              reason: gap > 0 ? "站上三线补仓平衡" : "站上三线减仓平衡",
              shares: Math.abs(gap),
            });
            rebalances += 1;
            acted = true;
          }
        }

        // 2.3 减仓 B：每涨一个档位卖出当前持仓市值的 5%，市值不低于权益的 10%
        const scaleTargetLevel = p.scaleStep * (scaleLevel + 1);
        if (!acted && entryPrice > 0 && close / entryPrice - 1 >= scaleTargetLevel) {
          scaleLevel += 1;
          const keepByFloor = lotUp((equity2 * p.floorPct) / close);
          // 5% 折算成股数常不足一手，按整手向下取整会变成 0；这里至少减一手，否则档位被白白消耗
          const cutTarget = Math.max(LOT, lot(shares * p.scalePct));
          const target = Math.max(keepByFloor, shares - cutTarget);
          const sellShares = lot(shares - target);
          if (sellShares >= LOT) {
            pending.push({
              side: "sell",
              reason: `涨 ${Math.round(scaleTargetLevel * 100)}% 减仓 ${Math.round(p.scalePct * 100)}%`,
              shares: sellShares,
            });
            cutsScale += 1;
          }
          if (scaleLevel === 1) gridActive = false;
          acted = true;
        }

        // 2.4 加仓：跌 20%、30% 各买一次 5% 权益的市值，最多两次
        if (!acted && addsDone < p.addCount) {
          const dropLevel = p.gridBand + p.addDrop * (addsDone + 1);
          if (entryPrice > 0 && close <= entryPrice * (1 - dropLevel)) {
            const addShares = lot((equity2 * p.addPct) / close);
            if (addShares >= LOT) {
              pending.push({
                side: "buy",
                reason: `跌 ${Math.round(dropLevel * 100)}% 加仓`,
                shares: addShares,
              });
              addsDone += 1;
              adds += 1;
              acted = true;
            }
          }
        }

        // 2.5 网格
        if (!acted && gridActive) {
          for (let k = 1; k <= cells; k += 1) {
            const buyLevel = entryPrice * (1 - k * p.gridStep);
            if (!bought.has(k) && close <= buyLevel) {
              const equity = cash + shares * close;
              const cellShares = lot((equity * p.gridCellPct) / close);
              if (cellShares >= LOT) {
                pending.push({ side: "buy", reason: `网格买入 -${k * p.gridStep * 100}%`, shares: cellShares });
                bought.add(k);
                gridBuys += 1;
              } else {
                smallCell = true;
              }
            }
            if (k < cells) {
              const sellLevel = entryPrice * (1 + k * p.gridStep);
              // 网格只卖「低吸来的筹码」：卖出格数不超过已买入格数，建仓底仓不参与做 T
              if (!sold.has(k) && close >= sellLevel && bought.size > sold.size) {
                const equity = cash + shares * close;
                const cellShares = lot((equity * p.gridCellPct) / close);
                if (cellShares >= LOT && shares > cellShares) {
                  pending.push({ side: "sell", reason: `网格卖出 +${k * p.gridStep * 100}%`, shares: cellShares });
                  sold.add(k);
                  gridSells += 1;
                }
              }
            }
          }
          if (close <= entryPrice * (1 - p.gridBand)) {
            gridActive = false;
            dipHalted = true;
          } else if (close >= entryPrice * (1 + p.gridBand)) {
            gridActive = false;
          } else if (allAbove) {
            gridActive = false;
          }
        } else if (!acted && dipHalted && entryPrice > 0) {
          // 2.6 跌破 -10% 后反弹回 -8%，网格重启
          if (close >= entryPrice * (1 - p.gridBand + p.gridStep)) {
            gridActive = true;
            dipHalted = false;
          }
        }
      }

      wasAbove = allAbove;
    }

    // 3) 记录净值
    const positionValue = shares * bar.close;
    const equity = cash + positionValue;
    const positionPct = equity > 0 ? positionValue / equity : 0;
    if (equity > peak) peak = equity;
    const drawdown = peak > 0 ? equity / peak - 1 : 0;
    if (drawdown < maxDrawdown) maxDrawdown = drawdown;
    if (i >= warmup) {
      posSum += positionPct;
      posDays += 1;
      if (positionPct > maxPos) maxPos = positionPct;
    }
    curve.push({ time: bar.time, equity, cash, positionValue, positionPct, drawdown });
  }

  const finalEquity = curve.length ? curve[curve.length - 1].equity : p.initialCapital;
  const tradeDays = Math.max(1, posDays);
  const totalReturn = finalEquity / p.initialCapital - 1;
  const annualReturn = Math.pow(1 + totalReturn, 252 / tradeDays) - 1;
  // 对照基准：从可交易的第一天买入并持有到期末
  const baseIndex = Math.min(warmup, closes.length - 1);
  const baseClose = closes[baseIndex] ?? 0;
  const buyHoldReturn = baseClose > 0 ? (closes[closes.length - 1] ?? baseClose) / baseClose - 1 : 0;

  const stats: BtStats = {
    bars: bars.length,
    days: tradeDays,
    totalReturn,
    buyHoldReturn,
    annualReturn: Number.isFinite(annualReturn) ? annualReturn : totalReturn,
    maxDrawdown,
    finalEquity,
    trades: trades.length,
    buys: trades.filter((t) => t.side === "buy").length,
    sells: trades.filter((t) => t.side === "sell").length,
    gridBuys,
    gridSells,
    adds,
    rebalances,
    cutsScale,
    winRate: closeCount ? winCount / closeCount : 0,
    avgPositionPct: posDays ? posSum / posDays : 0,
    maxPositionPct: maxPos,
    feeTotal,
  };

  if (!trades.length) warnings.push("区间内没有触发任何交易，检查建仓条件是否过严");
  if (smallEntry) {
    warnings.push(
      `建仓比例 ${Math.round(p.entryPct * 100)}% 的权益不足一手，股价相对资金过高；请调大资金或建仓比例`,
    );
  }
  if (smallCell) {
    warnings.push(
      `每格 ${Math.round(p.gridCellPct * 100)}% 的权益不足一手，网格实际无法成交；请调大资金或每格比例`,
    );
  }

  return { params: p, stats, trades, curve, bars, warnings };
}
