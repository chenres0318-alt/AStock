export type Market = "SH" | "SZ" | "BJ";

export type WatchItem = {
  code: string;
  name: string;
};

export type OrderLevel = {
  price: number | null;
  volume: number | null;
};

export type Quote = {
  code: string;
  name: string;
  market: Market;
  price: number | null;
  preClose: number | null;
  open: number | null;
  high: number | null;
  low: number | null;
  change: number | null;
  pct: number | null;
  volume: number | null;
  amount: number | null;
  turnover: number | null;
  amplitude: number | null;
  pe: number | null;
  pb: number | null;
  floatMv: number | null;
  totalMv: number | null;
  limitUp: number | null;
  limitDown: number | null;
  inner: number | null;
  outer: number | null;
  bids: OrderLevel[];
  asks: OrderLevel[];
  time: string | null;
  halted: boolean;
};

export type KBar = {
  time: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  turnover?: number | null;
  /** 主力净流入，元。小于 0 为净流出。日 K 才有。 */
  mainNet?: number | null;
};

export type TrendPoint = {
  time: string;
  timestamp: number;
  price: number;
  avg: number | null;
  volume: number;
};

export type SearchItem = {
  code: string;
  name: string;
  market: Market;
  typeName: string;
};

export type RankItem = {
  code: string;
  name: string;
  price: number | null;
  change: number | null;
  pct: number | null;
  volume: number | null;
  amount: number | null;
  turnover: number | null;
};

export type SectorItem = {
  code: string;
  name: string;
  pct: number | null;
  price: number | null;
  leader: string | null;
  leaderCode: string | null;
  upCount: number | null;
  downCount: number | null;
  source: "bk" | "etf" | "sina" | "ths";
};

export type BoardMember = {
  code: string;
  name: string;
  price: number | null;
  pct: number | null;
  amount: number | null;
  turnover: number | null;
};

export type MarketPhase =
  | "closed"
  | "pre"
  | "auction"
  | "trading"
  | "lunch"
  | "post";

export type MarketStatus = {
  phase: MarketPhase;
  label: string;
  trading: boolean;
  weekday: boolean;
  serverTime: string;
};

export type KlinePeriod = "day" | "week" | "month";

export type ScreenerHit = {
  code: string;
  name: string;
  /** 股票还是场内 ETF。ETF 不套主板前缀过滤，板块列固定显示 ETF。 */
  kind: "stock" | "etf";
  price: number;
  pct: number | null;
  turnover: number | null;
  /** 多头 = MA10 在 MA60 上方（回踩后再上）；空头 = MA10 在 MA60 下方（下跌中反抽）。 */
  trend: "bull" | "bear";
  /** MA5 在 MA10 上方的连续交易日数，上叉当天为 1。 */
  crossDays: number;
  /** MA5 上叉 MA10 的那根日 K 日期。 */
  crossAt: string;
  /** 当日 MA5，用来对照收盘价站上多少。 */
  ma5: number | null;
  reasons: string[];
  sector: string | null;
  sectorCode: string | null;
  /** ma5 标记该板块本身也站上 MA5 或 MA5>MA10，是它把这票顶进榜的。 */
  boards?: Array<{ code: string; name: string; days?: number; ma5?: boolean }>;
};

export type HoldingItem = {
  code: string;
  name: string;
  sector: string | null;
  sectorCode: string | null;
};

export type HoldingAdvice = {
  action: "hold" | "exit";
  label: "继续持有" | "离场清仓";
  stockOnMa5: boolean;
  sectorOnMa5: boolean;
  sectorInRedBox: boolean;
  conceptInRedBox: boolean;
  stockCloseDown: boolean;
  sectorCloseDown: boolean;
  stockAbovePrev: boolean;
  notes: string[];
};

export type HoldingStatus = HoldingAdvice & {
  code: string;
  standDays: number;
  sector: string | null;
  sectorCode: string | null;
};
