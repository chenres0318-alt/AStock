import { mergeTrendScan, type TrendScan } from "./boardLive";
import { listAllIndustryBoards, listBoardMembers, listTonghuashunConcepts } from "./boards";
import { cached } from "./cache";
import { bareCode, isGrowthBoardShare, isTonghuashunBoard } from "./codes";
import { UpstreamError } from "./http";
import { mapPool } from "./pool";
import {
  captureSectorTrends,
  indexCouldBeOpen,
  listMa5CrossStocks,
  memberGainsInWindow,
  standsOnMa5,
  type SectorMemberPath,
  type SectorTrendSegment,
} from "./sectorTrend";
import { alignedLivePrice, shanghaiTradeDate, withLiveClose } from "./thsRealtime";
import { fetchTonghuashunSeries } from "./sources/tonghuashun";
import { fetchTencentKline } from "./sources/tencent";
import { SCREENER_BOARD_MEMBER_LIMIT, TREND_BOARD_MEMBER_LIMIT } from "./thsMemberPages";
import type { BoardMember, KBar, SectorItem } from "./types";

export { SCREENER_BOARD_MEMBER_LIMIT, TREND_BOARD_MEMBER_LIMIT };

type MemberKline = { code: string; name: string; bars: KBar[]; price: number | null };

export type SectorTrendMember = BoardMember & {
  gain: number | null;
};

export type MaCrossStockView = {
  code: string;
  name: string;
  time: string;
  days: number;
};

export type SectorTrendView = SectorTrendSegment & {
  roster: SectorTrendMember[];
  maCrosses: MaCrossStockView[];
};

export type SectorTrendReport = {
  board: SectorItem;
  bars: KBar[];
  trends: SectorTrendView[];
  roster: SectorTrendMember[];
  pct5: number | null;
  memberCount: number;
  onMa5: boolean;
};

/**
 * 批量取成分股日 K。cacheTtlMs <= 0 表示不进缓存。
 * 选股一次要看全市场几千只，扫描过程自己会持有这些 K 线，
 * 再往缓存里存一份等于双倍内存，还会把看盘要用的缓存挤掉，所以选股走不缓存这条路。
 * 板块页只看几十只，照旧缓存，重复打开不用重抓。
 */
async function memberSeries(
  members: BoardMember[],
  count = 160,
  concurrency = 5,
  cacheTtlMs = 10 * 60_000,
): Promise<Array<{ code: string; name: string; bars: KBar[]; price: number | null }>> {
  const rows = await mapPool(members, concurrency, async (member) => {
    try {
      const load = () => fetchTencentKline(member.code, "day", count);
      const history =
        cacheTtlMs > 0
          ? await cached(`trend-member:${member.code}:${count}`, cacheTtlMs, load, undefined, Math.ceil(count / 20))
          : await load();
      if (!history.length) return null;
      const bars = withLiveClose(history, member.price, shanghaiTradeDate());
      const lastClose = bars.at(-1)?.close ?? null;
      return {
        code: member.code,
        name: member.name,
        bars,
        price: alignedLivePrice(member.price, lastClose) ?? lastClose,
      };
    } catch {
      return null;
    }
  });
  return rows.filter(
    (item): item is { code: string; name: string; bars: KBar[]; price: number | null } => item != null,
  );
}

function fillMemberQuotes(
  members: BoardMember[],
  stocks: Array<{ code: string; name: string; bars: KBar[]; price: number | null }>,
): BoardMember[] {
  const byId = new Map(stocks.map((stock) => [bareCode(stock.code), stock]));
  return members.map((item) => {
    const series = byId.get(bareCode(item.code));
    const last = series?.bars.at(-1);
    const prev = series?.bars.at(-2);
    const lastClose = last?.close ?? series?.price ?? null;
    const price = alignedLivePrice(item.price, lastClose) ?? lastClose ?? item.price;
    const keepRosterPct = item.pct != null && alignedLivePrice(item.price, lastClose) != null;
    return {
      ...item,
      price,
      pct: keepRosterPct
        ? item.pct
        : last && prev && prev.close > 0
          ? (last.close / prev.close - 1) * 100
          : item.pct,
    };
  });
}

function toMemberPaths(series: Array<{ code: string; name: string; bars: KBar[] }>): SectorMemberPath[] {
  return series.map((stock) => {
    const closes = new Map<string, number>();
    for (const bar of stock.bars) closes.set(bar.time, bar.close);
    return { code: stock.code, name: stock.name, closes };
  });
}

/** 日线 MA10 只要 10 根；多留一些以便红框从更早的起点走到现在。 */
const TREND_BARS = 700;
/** 红框是否还开着要够算日线 MA5>MA10，至少 10 根，多留一些。 */
const LIVE_BARS = 160;

async function boardSeries(code: string, count: number): Promise<{ name: string; bars: KBar[] }> {
  return cached(`ths-industry-series:${code}:${count}`, 10 * 60_000, () => fetchTonghuashunSeries(code, count));
}

async function industrySeries(code: string): Promise<{ name: string; bars: KBar[] }> {
  return boardSeries(code, TREND_BARS);
}

async function liveSeries(code: string): Promise<{ name: string; bars: KBar[] }> {
  return boardSeries(code, LIVE_BARS);
}

async function loadMembers(code: string, limit = TREND_BOARD_MEMBER_LIMIT): Promise<BoardMember[]> {
  let last: BoardMember[] = [];
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      last = await listBoardMembers(code, limit, "amount");
      if (last.length) return last;
    } catch {
      last = [];
    }
  }
  return last;
}

export async function getSectorTrend(code: string): Promise<SectorTrendReport> {
  const boardCode = code.trim();
  if (!isTonghuashunBoard(boardCode)) throw new UpstreamError("请从同花顺行业或概念里选择一个板块", 400);
  return cached(
    `sector-trend-report:v25:${boardCode}`,
    10 * 60_000,
    () => loadSectorTrend(boardCode),
    (report) => report.memberCount >= 5 || report.trends.length > 0,
  );
}

export async function loadScreenerMemberKlines(members: BoardMember[]): Promise<MemberKline[]> {
  return memberSeries(members, 80, 8, 0);
}

/**
 * 选股要按板块指数日线判「站上 MA5 或 MA5>MA10」。
 * 和板块页共用同一个缓存键，板块页刚扫过的话这里直接命中，不重复抓。
 */
export async function loadBoardMa5Bars(code: string): Promise<KBar[]> {
  const series = await liveSeries(code);
  return series.bars;
}

async function loadSectorTrend(boardCode: string): Promise<SectorTrendReport> {
  const [series, seededMembers] = await Promise.all([
    industrySeries(boardCode),
    loadMembers(boardCode),
  ]);
  let members = seededMembers;
  if (members.length < 5) members = await loadMembers(boardCode);
  const bars = series.bars;
  const last = bars.at(-1);
  const prev = bars.at(-2);
  const dayPct = last && prev && prev.close > 0 ? (last.close / prev.close - 1) * 100 : null;
  const board: SectorItem = {
    code: boardCode,
    name: series.name || boardCode,
    pct: dayPct,
    price: last?.close ?? null,
    leader: members[0]?.name ?? null,
    leaderCode: members[0]?.code ?? null,
    upCount: null,
    downCount: null,
    source: "ths",
  };
  const stocks = await memberSeries(members, 80, 6);
  const quoted = fillMemberQuotes(members, stocks);
  const paths = toMemberPaths(stocks);
  const roster = quoted.map((item) => ({ ...item, gain: null as number | null }));
  const trends = captureSectorTrends(bars, paths).map((segment) => {
    const gains = new Map(
      memberGainsInWindow(bars, paths, segment.start, segment.end).map((item) => [item.code, item.gain]),
    );
    const trendRoster = quoted
      .map((item) => ({ ...item, gain: gains.get(item.code) ?? null }))
      .sort((a, b) => (b.gain ?? -999) - (a.gain ?? -999));
    const maCrosses = listMa5CrossStocks(
      segment,
      stocks.filter((stock) => !isGrowthBoardShare(stock.code)),
    );
    return { ...segment, roster: trendRoster, maCrosses };
  });
  const base = bars.length >= 6 ? bars[bars.length - 6] : null;
  const pct5 = last && base && base.close > 0 ? (last.close / base.close - 1) * 100 : null;
  return {
    board,
    bars,
    trends,
    roster,
    pct5,
    memberCount: members.length,
    onMa5: standsOnMa5(bars, board.price),
  };
}

async function scanOpenTrend(
  boards: SectorItem[],
  concurrency: number,
  onLive?: (code: string) => void,
): Promise<TrendScan> {
  const klines = await mapPool(boards, concurrency, async (board) => {
    try {
      const series = await liveSeries(board.code);
      const row = { code: board.code, bars: series.bars };
      if (indexCouldBeOpen(row.bars)) onLive?.(board.code);
      return row;
    } catch {
      return { code: board.code, bars: [] as KBar[] };
    }
  });
  if (boards.length && klines.every((item) => item.bars.length < 3)) {
    throw new UpstreamError("板块日线暂时取不到");
  }
  const live = klines.filter((item) => indexCouldBeOpen(item.bars));
  return {
    codes: live.map((item) => item.code),
    offMa5: live.filter((item) => !standsOnMa5(item.bars)).map((item) => item.code),
  };
}

/**
 * 最新一根还落在趋势区间里的板块代码。
 * 下拉标红只看日线 MA5>MA10 开出的红框是否还在（指数未低于日线 MA10），避免对全市场成分股再扫一遍把当前板块拖死。
 * 选股扫行业和概念。板块页一进就扫指数红框给下拉标红，不等点进某个板块；点进去只补成分股龙头，不再改红白。
 */
export async function listBoardsInTrend(
  scope: "industry" | "concept" | "all" = "industry",
  onLive?: (code: string) => void,
): Promise<TrendScan> {
  try {
    if (scope === "all") {
      const [industry, concept] = await Promise.all([
        listBoardsInTrend("industry", onLive),
        listBoardsInTrend("concept", onLive),
      ]);
      return mergeTrendScan(industry, concept);
    }
    if (scope === "concept") {
      return await loadTrendScan("boards-in-open-trend:concept:v23", onLive, async (emit) => {
        const boards = await listTonghuashunConcepts().catch(() => [] as SectorItem[]);
        if (!boards.length) return { codes: [] as string[], offMa5: [] as string[] };
        return scanOpenTrend(boards, 10, emit);
      });
    }
    return await loadTrendScan("boards-in-open-trend:v27", onLive, async (emit) => {
      const boards = await listAllIndustryBoards();
      return scanOpenTrend(boards, 8, emit);
    });
  } catch {
    return { codes: [], offMa5: [] };
  }
}

/** 缓存未命中时边判红框边回调；命中时把已有名单一次交给回调。 */
async function loadTrendScan(
  key: string,
  onLive: ((code: string) => void) | undefined,
  loader: (emit?: (code: string) => void) => Promise<TrendScan>,
): Promise<TrendScan> {
  let streamed = false;
  const scan = await cached(
    key,
    10 * 60_000,
    async () => {
      streamed = true;
      return loader(onLive);
    },
    (value) => value.codes.length > 0,
  );
  if (!streamed) scan.codes.forEach((code) => onLive?.(code));
  return scan;
}
