import { listAllIndustryBoards, listBoardMembers, listTonghuashunConcepts } from "./boards";
import { bareCode, toTencentCode } from "./codes";
import { loadEtfPool, type ScreenableEtf } from "./etfPool";
import { loadBoardMa5Bars, loadScreenerMemberKlines } from "./sectorTrendData";
import {
  boardPassesMa5,
  collectMa5CrossHits,
  isScreenerShare,
  type Ma5CrossHit,
  type MaTrend,
  type ScreenerBoardRef,
} from "./screenerLogic";
import { mapPool, raceDeadline, runDynamicPool } from "./pool";
import { SCREENER_BOARD_MEMBER_LIMIT } from "./thsMemberPages";
import type { BoardMember, ScreenerHit } from "./types";

const BOARD_CONCURRENCY = 6;
/** 判板块 MA5 只用一根日线的均线，并发可以比拉成分股高一些。 */
const BOARD_MA5_CONCURRENCY = 8;
/** 活跃 ETF 只扫前这么多只，按成交额降序，足够覆盖主流品种。 */
const ETF_SCAN_LIMIT = 200;
/**
 * 普涨日半个市场都会在一两天内上叉 MA10，命中上千条。
 * 前端一次渲染上千行、还每轮轮询重刷一遍会被拖死，所以只回优先级最高的前这么多条，
 * 总数另外用 total 带回去，前端提示「共 N 只，这里列前 M 只」。
 */
const MAX_HITS = 300;
const RESULT_TTL_MS = 2 * 60_000;
const SCAN_MAX_MS = 300_000;
const FIRST_WAIT_MS = 2_000;

const TREND_LABEL: Record<MaTrend, string> = { bull: "多头回踩", bear: "空头反抽" };

function hitReasons(row: Ma5CrossHit): string[] {
  return [TREND_LABEL[row.trend], `MA5 上叉 MA10 第 ${row.crossDays} 天`, "收盘站上 MA5"];
}

function toHit(row: Ma5CrossHit): ScreenerHit {
  const code = toTencentCode(row.code);
  return {
    code,
    name: row.name,
    kind: row.kind,
    price: row.price ?? 0,
    pct: row.pct,
    turnover: row.turnover,
    trend: row.trend,
    crossDays: row.crossDays,
    crossAt: row.crossAt,
    ma5: row.ma5,
    reasons: hitReasons(row),
    sector: row.sector || null,
    sectorCode: row.sectorCode || null,
    boards: row.boards,
  };
}

export type StockScreenResult = {
  scanned: number;
  universe: number;
  liveBoards: number;
  /** 真正命中的总数，可能大于 items.length（items 只回前 MAX_HITS 条）。 */
  total: number;
  items: ScreenerHit[];
  source: string;
  scanning: boolean;
  discovering?: boolean;
  industryLive?: number;
  conceptLive?: number;
  etfCount?: number;
  etfScanned?: number;
  /** ETF 清单退到了内置备用池，不是实时活跃榜。 */
  etfFallback?: boolean;
  /** 已判完的板块指数数量 / 板块总数，前端用来显示「板块 MA5 核对中」。 */
  boardChecked?: number;
  boardTotal?: number;
  boardsReady?: boolean;
  timedOut?: boolean;
};

type ScanJob = {
  startedAt: number;
  promise: Promise<StockScreenResult>;
  snapshot: () => StockScreenResult;
};

type StockRow = {
  code: string;
  name: string;
  /** 板块成分股为 stock，活跃 ETF 为 etf。只有 stock 走主板过滤。 */
  kind: "stock" | "etf";
  /**
   * 只留收盘价和最后几根日期，不常驻整根 KBar。
   * 几千只 × 80 根 K 对象会让扫描期间的常驻内存翻好几倍，dev 下会直接把进程撑死。
   */
  closes: number[];
  times: string[];
  price: number | null;
  pct: number | null;
  turnover: number | null;
  sector: string;
  sectorCode: string;
  boards: ScreenerBoardRef[];
};

let job: ScanJob | null = null;
let cachedResult: { value: StockScreenResult; expireAt: number } | null = null;

export async function screenStocks(): Promise<StockScreenResult> {
  if (!job && cachedResult && cachedResult.expireAt > Date.now()) {
    return { ...cachedResult.value, scanning: false };
  }
  const created = !job;
  if (!job) job = startJob();
  if (created) {
    const done = await raceDeadline(job.promise, FIRST_WAIT_MS);
    if (done) return { ...done, scanning: false };
  }
  return job.snapshot();
}

function startJob(): ScanJob {
  const startedAt = Date.now();
  const state = {
    scanned: 0,
    universe: 0,
    liveBoards: 0,
    industryLive: 0,
    conceptLive: 0,
    etfCount: 0,
    etfScanned: 0,
    etfFallback: false,
    stocks: [] as StockRow[],
    boardsById: new Map<string, ScreenerBoardRef[]>(),
    done: false,
    discovering: true,
    /** 真的撞到扫描截止时间才置位，用来区分「扫不完」和「个别板块成分股没取到」。 */
    deadlineHit: false,
    /** 板块指数过没过 MA5：true 过，false 不过，null 没取到。 */
    boardState: new Map<string, boolean | null>(),
    boardChecked: 0,
    /** 全部板块都判完才启用这条过滤，免得判一半时结果来回跳。 */
    boardsReady: false,
  };
  const withBoards = (stock: StockRow): StockRow => ({
    ...stock,
    boards: state.boardsById.get(bareCode(stock.code)) ?? stock.boards,
  });
  /**
   * 前端每轮轮询都会来取一次快照，而扫描期间一两秒内往往没有新数据落库。
   * 没有新进展时直接复用上一份结果，别让几千只股票的重算跟着轮询次数一起涨。
   */
  let memo: { key: string; value: StockScreenResult } | null = null;
  const snapshot = (): StockScreenResult => {
    const key = `${state.scanned}:${state.universe}:${state.liveBoards}:${state.done}:${state.discovering}:${state.etfScanned}:${state.boardsById.size}:${state.boardChecked}:${state.boardsReady}`;
    if (memo?.key === key) return memo.value;
    const boardState = state.boardsReady
      ? (code: string) => state.boardState.get(code) ?? null
      : undefined;
    const all = collectMa5CrossHits(state.stocks.map(withBoards), 2, boardState);
    const value: StockScreenResult = {
      scanned: state.scanned,
      universe: state.universe,
      liveBoards: state.liveBoards,
      total: all.length,
      items: all.slice(0, MAX_HITS).map(toHit),
      source: "ths-board",
      scanning: !state.done,
      discovering: state.discovering,
      industryLive: state.industryLive,
      conceptLive: state.conceptLive,
      etfCount: state.etfCount,
      etfScanned: state.etfScanned,
      etfFallback: state.etfFallback,
      boardChecked: state.boardChecked,
      boardTotal: state.liveBoards,
      boardsReady: state.boardsReady,
      timedOut: state.done && state.deadlineHit,
    };
    memo = { key, value };
    return value;
  };
  const deadline = startedAt + SCAN_MAX_MS;
  const promise = (async () => {
    const pending: string[] = [];
    const seenBoards = new Set<string>();
    const seenStocks = new Set<string>();
    const boardNames = new Map<string, string>();
    /** 板块指数的实时点位，判「站上 MA5」时优先用它，没有就退回最新收盘。 */
    const boardSpot = new Map<string, number | null>();
    const quotes = new Map<string, BoardMember>();
    const addBoard = (id: string, board: ScreenerBoardRef) => {
      if (!board.code) return;
      const list = state.boardsById.get(id) ?? [];
      if (list.some((item) => item.code === board.code)) return;
      list.push(board);
      state.boardsById.set(id, list);
    };
    let listingDone = false;
    let waiters: Array<() => void> = [];
    const wake = () => {
      const list = waiters;
      waiters = [];
      for (const resolve of list) resolve();
    };
    const enqueue = (code: string) => {
      if (seenBoards.has(code)) return;
      seenBoards.add(code);
      state.liveBoards = seenBoards.size;
      if (Date.now() <= deadline) pending.push(code);
      else state.deadlineHit = true;
      wake();
    };
    const scanBoard = async (code: string) => {
      if (Date.now() > deadline) {
        state.deadlineHit = true;
        return;
      }
      try {
        const members = await listBoardMembers(code, SCREENER_BOARD_MEMBER_LIMIT);
        const sector = boardNames.get(code) ?? "";
        const board = { code, name: sector || code };
        const fresh: BoardMember[] = [];
        for (const member of members) {
          if (!isScreenerShare(member.code, member.name)) continue;
          const id = bareCode(member.code);
          if (!quotes.has(id)) quotes.set(id, member);
          addBoard(id, board);
          if (seenStocks.has(id)) continue;
          seenStocks.add(id);
          state.universe = seenStocks.size;
          fresh.push(member);
        }
        if (fresh.length && Date.now() <= deadline) {
          const rows = await loadScreenerMemberKlines(fresh);
          for (const row of rows) {
            const id = bareCode(row.code);
            const quote = quotes.get(id);
            state.stocks.push({
              code: row.code,
              name: row.name,
              kind: "stock",
              closes: row.bars.map((bar) => bar.close),
              times: row.bars.slice(-3).map((bar) => bar.time),
              price: row.price,
              pct: quote?.pct ?? null,
              turnover: quote?.turnover ?? null,
              sector: "",
              sectorCode: "",
              boards: state.boardsById.get(id) ?? [],
            });
            state.scanned += 1;
          }
        } else if (fresh.length) {
          state.deadlineHit = true;
        }
      } catch {
        // skip board
      }
    };
    /**
     * 活跃 ETF 单独跑一遍，和板块成分股并行。
     * ETF 不属于任何行业板块，命中后板块列固定显示 ETF，不做行业归类。
     */
    const scanEtfs = async () => {
      let etfs: ScreenableEtf[] = [];
      try {
        const pool = await loadEtfPool(ETF_SCAN_LIMIT);
        etfs = pool.etfs;
        state.etfFallback = pool.fallback;
      } catch {
        return;
      }
      state.etfCount = etfs.length;
      if (!etfs.length) return;
      if (Date.now() > deadline) {
        state.deadlineHit = true;
        return;
      }
      const members: BoardMember[] = etfs.map((etf) => ({
        code: etf.code,
        name: etf.name,
        price: etf.price,
        pct: etf.pct,
        amount: etf.amount,
        turnover: null,
      }));
      const byId = new Map(members.map((item) => [bareCode(item.code), item]));
      try {
        const rows = await loadScreenerMemberKlines(members);
        for (const row of rows) {
          const quote = byId.get(bareCode(row.code));
          state.stocks.push({
            code: row.code,
            name: row.name,
            kind: "etf",
            closes: row.bars.map((bar) => bar.close),
            times: row.bars.slice(-3).map((bar) => bar.time),
            price: row.price,
            pct: quote?.pct ?? null,
            turnover: quote?.turnover ?? null,
            sector: "ETF",
            sectorCode: "",
            boards: [{ code: "", name: "ETF" }],
          });
          state.etfScanned += 1;
        }
      } catch {
        // ETF 拉不到不影响股票结果
      }
    };
    const enqueueList = (
      boards: Array<{ code: string; name: string; price?: number | null }>,
      kind: "industry" | "concept",
    ) => {
      for (const board of boards) {
        boardNames.set(board.code, board.name);
        boardSpot.set(board.code, board.price ?? null);
        enqueue(board.code);
      }
      if (kind === "concept") state.conceptLive = boards.length;
      else state.industryLive = boards.length;
      state.liveBoards = state.industryLive + state.conceptLive;
    };
    const listing = Promise.all([
      listAllIndustryBoards()
        .then((boards) => enqueueList(boards, "industry"))
        .catch(() => enqueueList([], "industry")),
      listTonghuashunConcepts()
        .then((boards) => enqueueList(boards, "concept"))
        .catch(() => enqueueList([], "concept")),
    ]).finally(() => {
      listingDone = true;
      state.discovering = false;
      wake();
    });
    /**
     * 附加条件：个股所属板块或概念里，至少要有一个「站上 MA5 或 MA5>MA10」。
     * 板块指数日线跟板块页共用缓存，等板块清单齐了再统一判一遍；
     * 判完之前先不套这条过滤，避免结果判一半就被剔掉一半。
     */
    const checkBoards = async () => {
      await listing.catch(() => undefined);
      const codes = [...seenBoards];
      if (!codes.length || Date.now() > deadline) {
        state.boardsReady = true;
        return;
      }
      await mapPool(codes, BOARD_MA5_CONCURRENCY, async (code) => {
        let verdict: boolean | null = null;
        // 上游抽风时别让板块核对把整个扫描拖过截止时间，超时就当没取到（放行）。
        if (Date.now() > deadline) {
          state.boardState.set(code, null);
          return;
        }
        try {
          const bars = await loadBoardMa5Bars(code);
          verdict = bars.length ? boardPassesMa5(bars, boardSpot.get(code) ?? null) : null;
        } catch {
          verdict = null;
        }
        state.boardState.set(code, verdict);
        state.boardChecked = state.boardState.size;
      });
      state.boardChecked = codes.length;
      state.boardsReady = true;
    };
    await Promise.all([
      listing,
      checkBoards(),
      runDynamicPool(BOARD_CONCURRENCY, {
        pull: () => pending.shift(),
        closed: () => listingDone && pending.length === 0,
        wait: () => {
          if (listingDone || pending.length) return Promise.resolve();
          return new Promise<void>((resolve) => waiters.push(resolve));
        },
        work: scanBoard,
      }),
      scanEtfs(),
    ]);
    state.done = true;
    state.discovering = false;
    return snapshot();
  })()
    .then((value) => {
      cachedResult = {
        value: { ...value, scanning: false },
        expireAt: Date.now() + (value.timedOut || !value.items.length ? 20_000 : RESULT_TTL_MS),
      };
      return value;
    })
    .finally(() => {
      state.done = true;
      if (job?.startedAt === startedAt) job = null;
    });
  return { startedAt, promise, snapshot };
}
