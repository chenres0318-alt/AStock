import { maAt, priceOnMa } from "./ma";
import { alignedLivePrice } from "./thsRealtime";
import type { KBar } from "./types";

export type ScreenerBoardRef = {
  code: string;
  name: string;
  /** 该板块当前红框已持续的交易日数。 */
  days?: number;
  /** 选股附加条件用：该板块指数本身站上 MA5 或 MA5 在 MA10 上方。 */
  ma5?: boolean;
};

function stockId(code: string): string {
  return code.replace(/^[a-z]+/i, "").replace(/\D/g, "").slice(-6);
}

/** 选股池：沪深主板，不含科创、创业、北交所、ST。 */
export function isScreenerShare(code: string, name = ""): boolean {
  const upper = name.toUpperCase();
  if (upper.includes("ST") || name.includes("退")) return false;
  const id = stockId(code);
  if (id.startsWith("688") || id.startsWith("689") || id.startsWith("300") || id.startsWith("301")) return false;
  const raw = code.trim().toLowerCase();
  if (raw.startsWith("bj") || raw.startsWith("2.")) return false;
  if (id.startsWith("92") || id.startsWith("8") || id.startsWith("4")) return false;
  return true;
}

function weekStart(time: string): string {
  const [year, month, day] = time.slice(0, 10).split("-").map(Number);
  if (!year || !month || !day) return time.slice(0, 10);
  const date = new Date(Date.UTC(year, month - 1, day));
  const dow = date.getUTCDay();
  const offset = dow === 0 ? 6 : dow - 1;
  date.setUTCDate(date.getUTCDate() - offset);
  return date.toISOString().slice(0, 10);
}

function collapseBars(groups: Map<string, KBar[]>): KBar[] {
  const out: KBar[] = [];
  for (const list of groups.values()) {
    const first = list[0];
    const last = list[list.length - 1];
    out.push({
      time: last.time,
      open: first.open,
      high: Math.max(...list.map((item) => item.high)),
      low: Math.min(...list.map((item) => item.low)),
      close: last.close,
      volume: list.reduce((sum, item) => sum + item.volume, 0),
    });
  }
  return out;
}

/** 用日 K 拼周 K，当周未走完也算一根，收盘用最近一个交易日。 */
export function dailyToWeekly(bars: KBar[]): KBar[] {
  const groups = new Map<string, KBar[]>();
  for (const bar of bars) {
    const key = weekStart(bar.time);
    const list = groups.get(key);
    if (list) list.push(bar);
    else groups.set(key, [bar]);
  }
  return collapseBars(groups);
}

/** 用日 K 拼月 K，当月未走完也算一根，收盘用最近一个交易日。 */
export function dailyToMonthly(bars: KBar[]): KBar[] {
  const groups = new Map<string, KBar[]>();
  for (const bar of bars) {
    const key = bar.time.slice(0, 7);
    if (key.length < 7) continue;
    const list = groups.get(key);
    if (list) list.push(bar);
    else groups.set(key, [bar]);
  }
  return collapseBars(groups);
}

function isIndustryBoard(code: string): boolean {
  return /^881\d{3}$/.test(code.trim());
}

function ribbonHitBoards(stock: {
  sector?: string;
  sectorCode?: string;
  boards?: ScreenerBoardRef[];
}): ScreenerBoardRef[] {
  const ordered = sortScreenerBoards(stock.boards ?? []);
  if (ordered.length) return ordered;
  const code = stock.sectorCode ?? "";
  const name = stock.sector ?? "";
  if (!code && !name) return [];
  return [{ code, name: name || code }];
}

function sortScreenerBoards(boards: ScreenerBoardRef[]): ScreenerBoardRef[] {
  const seen = new Set<string>();
  const unique: ScreenerBoardRef[] = [];
  for (const board of boards) {
    if (!board.code || seen.has(board.code)) continue;
    seen.add(board.code);
    unique.push(board);
  }
  return unique.sort((a, b) => {
    const byKind = Number(isIndustryBoard(b.code)) - Number(isIndustryBoard(a.code));
    if (byKind !== 0) return byKind;
    return a.name.localeCompare(b.name, "zh-CN");
  });
}

/** 均线排列：多头指 MA10 在 MA60 上方，空头指 MA10 在 MA60 下方。 */
export type MaTrend = "bull" | "bear";

function ma5AboveMa10At(closes: number[], index: number): boolean {
  const fast = maAt(closes, 5, index);
  const slow = maAt(closes, 10, index);
  return fast != null && slow != null && fast > slow;
}

/**
 * MA5 在 MA10 上方的连续交易日数。上叉当天算 1 天，没在上方则为 0。
 * MA10 要 10 根才成型，所以少于 10 根日线一律当没上叉。
 */
export function consecutiveMa5AboveMa10(closes: number[]): number {
  if (closes.length < 10) return 0;
  const last = closes.length - 1;
  if (!ma5AboveMa10At(closes, last)) return 0;
  let n = 1;
  for (let i = last - 1; i >= 9; i -= 1) {
    if (!ma5AboveMa10At(closes, i)) break;
    n += 1;
  }
  return n;
}

/**
 * 最新一根的 MA10 与 MA60 谁在上面。MA60 要 60 根才成型，不够或两根粘合都返回 null，
 * 判不出属于哪种形态的标的不进池。
 */
export function ma10Trend(closes: number[]): MaTrend | null {
  const last = closes.length - 1;
  const fast = maAt(closes, 10, last);
  const slow = maAt(closes, 60, last);
  if (fast == null || slow == null) return null;
  if (Math.round(fast * 100) === Math.round(slow * 100)) return null;
  return fast > slow ? "bull" : "bear";
}

/**
 * 板块指数是否「站上 MA5」或「MA5 在 MA10 上方」。
 * 板块指数一般拿不到实时价，就用最新一根日线的收盘；传入 spot 时按现价优先。
 * 不足 5 根日线判不出来，当不满足。
 */
export function boardPassesMa5(bars: KBar[], spot?: number | null): boolean {
  const closes = bars.map((bar) => bar.close);
  const last = closes.length - 1;
  const ma5 = maAt(closes, 5, last);
  if (ma5 == null) return false;
  const price = alignedLivePrice(spot, closes[last]) ?? closes[last];
  if (priceOnMa(price, ma5)) return true;
  const ma10 = maAt(closes, 10, last);
  return ma10 != null && ma5 > ma10;
}

/** 当日收盘（现价优先）站上 MA5。 */
export function closeAboveMa5(closes: number[], spot?: number | null): boolean {
  const last = closes.length - 1;
  const ma5 = maAt(closes, 5, last);
  if (ma5 == null) return false;
  const price = alignedLivePrice(spot, closes[last]) ?? closes[last];
  return priceOnMa(price, ma5);
}

export type MaCrossKind = "stock" | "etf";

/**
 * 选股扫描手里的序列。
 * 只需要收盘价和最近几根日期，不必常驻整根 KBar：
 * 全市场几千只 × 80 根 K 对象会把进程内存吃穿（dev 下直接 Zone Allocation failed）。
 */
export type ScreenSeries = {
  code: string;
  name: string;
  bars?: KBar[];
  closes?: number[];
  /** 与 closes 尾部对齐的日期，够回推上叉那根就行，上叉最多 2 天，留 3 个足够。 */
  times?: string[];
  price?: number | null;
  pct?: number | null;
  turnover?: number | null;
  sector?: string;
  sectorCode?: string;
  boards?: ScreenerBoardRef[];
  kind?: MaCrossKind;
};

export type Ma5CrossHit = {
  code: string;
  name: string;
  kind: MaCrossKind;
  price: number | null;
  pct: number | null;
  turnover: number | null;
  /** 多头 = MA10 在 MA60 上方（回踩后再上）；空头 = MA10 在 MA60 下方（下跌中反抽）。 */
  trend: MaTrend;
  /** MA5 在 MA10 上方的连续交易日数，上叉当天为 1。 */
  crossDays: number;
  /** MA5 上叉 MA10 的那根 K 线日期。 */
  crossAt: string;
  /** 当日 MA5，用来对照收盘价站上多少。 */
  ma5: number | null;
  sector: string;
  sectorCode: string;
  boards: ScreenerBoardRef[];
};

/**
 * 选 MA5 刚上叉 MA10 的标的，同时要求当日收盘站上 MA5，按 MA10 与 MA60 的排列分两种形态：
 *   1. 多头回踩：MA10 > MA60，趋势向上，价格回踩后重新拉起；
 *   2. 空头反抽：MA10 < MA60，趋势还没走好，属于下跌过程中的反抽。
 * MA5 在 MA10 上方不超过 maxCrossDays 个交易日（上叉当天算第 1 天）。
 *
 * 股票照旧只留沪深主板，科创、创业、北交所、ST 不进池；ETF 是有意放进来的，
 * 不过 isScreenerShare 那套代码前缀规则不适用，走 kind 分支跳过。
 * 同一只标的同时命中多个板块时合并板块，上叉天数取较短的。
 */
export function collectMa5CrossHits(
  stocks: ScreenSeries[],
  maxCrossDays = 2,
  /**
   * 板块过关判定：true 站上 MA5 或 MA5>MA10，false 明确不过，null 表示这块数据没取到。
   * 不传就只按个股规则选，老行为不变。
   */
  boardState?: (code: string) => boolean | null,
): Ma5CrossHit[] {
  const best = new Map<string, Ma5CrossHit>();
  /** 上叉那根 K 线的日期：优先用压缩后的日期尾巴，没有就回落到完整 bars。 */
  const timeAt = (stock: ScreenSeries, closes: number[], index: number): string => {
    if (stock.times?.length) {
      const offset = closes.length - stock.times.length;
      const at = index - offset;
      if (at >= 0 && at < stock.times.length) return stock.times[at] ?? "";
      return "";
    }
    return stock.bars?.[index]?.time ?? "";
  };
  for (const stock of stocks) {
    const kind: MaCrossKind = stock.kind ?? "stock";
    if (kind === "stock" && !isScreenerShare(stock.code, stock.name)) continue;
    const closes = stock.closes?.length
      ? stock.closes
      : (stock.bars ?? []).map((bar) => bar.close);
    if (!closes.length) continue;
    const trend = ma10Trend(closes);
    if (!trend) continue;
    const crossDays = consecutiveMa5AboveMa10(closes);
    if (crossDays < 1 || crossDays > maxCrossDays) continue;
    if (!closeAboveMa5(closes, stock.price)) continue;
    const ribbon = kind === "etf" ? [] : ribbonHitBoards(stock);
    if (kind === "stock" && boardState) {
      let passed = false;
      let known = false;
      for (const board of ribbon) {
        if (!board.code) continue;
        const verdict = boardState(board.code);
        if (verdict === true) {
          passed = true;
          break;
        }
        if (verdict === false) known = true;
      }
      // 板块全都没取到时不冤枉标的，放行；有明确不过的板块但一个都没过，才剔除。
      if (!passed && known) continue;
    }
    const boards: ScreenerBoardRef[] =
      kind === "etf"
        ? [{ code: "", name: "ETF" }]
        : ribbon.map((board) =>
            board.code && boardState?.(board.code) === true ? { ...board, ma5: true } : board,
          );
    const primary = boards.find((item) => isIndustryBoard(item.code)) ?? boards[0] ?? { code: "", name: "" };
    const hit: Ma5CrossHit = {
      code: stock.code,
      name: stock.name,
      kind,
      price: stock.price ?? null,
      pct: stock.pct ?? null,
      turnover: stock.turnover ?? null,
      trend,
      crossDays,
      crossAt: timeAt(stock, closes, closes.length - crossDays),
      ma5: maAt(closes, 5, closes.length - 1),
      sector: primary.name,
      sectorCode: primary.code,
      boards,
    };
    const prev = best.get(hit.code);
    if (!prev) {
      best.set(hit.code, hit);
      continue;
    }
    const merged = sortScreenerBoards([...prev.boards, ...hit.boards]);
    const home = merged.find((item) => isIndustryBoard(item.code)) ?? merged[0] ?? prev;
    // 同一只标的多板块命中时，取上叉天数更短的那条；天数一样则多头优先。
    const keep =
      hit.crossDays < prev.crossDays ||
      (hit.crossDays === prev.crossDays && hit.trend === "bull" && prev.trend === "bear")
        ? hit
        : prev;
    best.set(hit.code, { ...keep, boards: merged, sector: home.name, sectorCode: home.code });
  }
  return [...best.values()].sort((a, b) => {
    if (a.crossDays !== b.crossDays) return a.crossDays - b.crossDays;
    if (a.trend !== b.trend) return a.trend === "bull" ? -1 : 1;
    const pa = a.pct ?? Number.NEGATIVE_INFINITY;
    const pb = b.pct ?? Number.NEGATIVE_INFINITY;
    if (pa !== pb) return pb - pa;
    return a.name.localeCompare(b.name, "zh-CN");
  });
}

/** 红框从 start 到 end 的天数；有 K 线时按交易日计。 */
export function trendBoxDays(start: string, end: string, bars?: Array<{ time: string }>): number {
  if (bars?.length) {
    const n = bars.filter((bar) => bar.time >= start && bar.time <= end).length;
    if (n > 0) return n;
  }
  const from = Date.parse(`${start.slice(0, 10)}T00:00:00Z`);
  const to = Date.parse(`${end.slice(0, 10)}T00:00:00Z`);
  if (!Number.isFinite(from) || !Number.isFinite(to) || to < from) return 1;
  return Math.floor((to - from) / 86_400_000) + 1;
}

