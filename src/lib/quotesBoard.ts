import { maAt } from "./ma";
import type { KBar } from "./types";

export type QuotesInstrument = {
  code: string;
  name: string;
  source: "tencent" | "sina";
  sinaSymbol?: string;
  digits?: number;
};

/** 行情页指数，银行指数只列一次。科创 / 创业分开看。 */
export const QUOTES_INSTRUMENTS: QuotesInstrument[] = [
  { code: "usIXIC", name: "纳斯达克指数", source: "tencent" },
  { code: "usINX", name: "标普指数", source: "tencent" },
  { code: "sh000300", name: "沪深300", source: "tencent" },
  { code: "sh000688", name: "科创50", source: "tencent" },
  { code: "sz399006", name: "创业板指", source: "tencent" },
  { code: "GC", name: "黄金", source: "sina", sinaSymbol: "GC", digits: 2 },
  { code: "sh000922", name: "红利指数", source: "tencent" },
  { code: "sz399986", name: "银行指数", source: "tencent" },
  { code: "CL", name: "石油", source: "sina", sinaSymbol: "CL", digits: 2 },
  { code: "NK", name: "日经225", source: "sina", sinaSymbol: "NK" },
];

export function quotesInstrument(code: string): QuotesInstrument | undefined {
  const raw = code.trim();
  return QUOTES_INSTRUMENTS.find((item) => item.code.toLowerCase() === raw.toLowerCase());
}

/**
 * 已经是周 K 的入参，最新一根呈 MA5>MA10>MA60。
 * 注意与 screenerLogic 的日 K 判定区分：那个接日 K，会先拼周再比。
 */
export function weeklyStacked(bars: KBar[] | null | undefined): boolean {
  if (!bars || bars.length < 60) return false;
  const closes = bars.map((bar) => bar.close);
  const last = closes.length - 1;
  const ma5 = maAt(closes, 5, last);
  const ma10 = maAt(closes, 10, last);
  const ma60 = maAt(closes, 60, last);
  return ma5 != null && ma10 != null && ma60 != null && ma5 > ma10 && ma10 > ma60;
}

/** 周 K 已呈 MA5>MA10>MA60 的排前面，其余保持原顺序。 */
export function sortQuotesByWeekStack<T>(items: readonly T[], stacked: (item: T) => boolean): T[] {
  const ranked = items.map((item, index) => ({ item, index, on: stacked(item) }));
  ranked.sort((a, b) => Number(b.on) - Number(a.on) || a.index - b.index);
  return ranked.map((row) => row.item);
}
