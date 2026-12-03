import { maAt } from "./ma";
import type { HoldingAdvice, KBar } from "./types";

export function closeStandsOnMa5(bars: KBar[]): boolean {
  if (bars.length < 5) return false;
  const closes = bars.map((bar) => bar.close);
  const last = closes.length - 1;
  const ma5 = maAt(closes, 5, last);
  return ma5 != null && ma5 > 0 && closes[last] >= ma5;
}

export function closeLowerThanPrev(bars: KBar[]): boolean {
  if (bars.length < 2) return false;
  const last = bars[bars.length - 1]?.close;
  const prev = bars[bars.length - 2]?.close;
  return last != null && prev != null && last < prev;
}

export function closeHigherThanPrev(bars: KBar[]): boolean {
  if (bars.length < 2) return false;
  const last = bars[bars.length - 1]?.close;
  const prev = bars[bars.length - 2]?.close;
  return last != null && prev != null && last > prev;
}

export function consecutiveMa5Days(bars: KBar[]): number {
  if (!closeStandsOnMa5(bars)) return 0;
  let days = 1;
  for (let len = bars.length - 1; len >= 5; len -= 1) {
    if (!closeStandsOnMa5(bars.slice(0, len))) break;
    days += 1;
  }
  return days;
}

export function sectorHasOpenRedBox(report: {
  bars: Array<{ time: string }>;
  trends: Array<{ status: string; end: string }>;
}): boolean {
  const lastTime = report.bars.at(-1)?.time;
  if (!lastTime) return false;
  return report.trends.some((trend) => trend.status === "open" && trend.end === lastTime);
}

export type HoldingCheckRow = { label: string; on: boolean };

/** 三项都是正面条件：红=满足，灰=不满足。灰项 ≥ 2 则离场清仓。 */
export const HOLD_EXIT_GRAY_MIN = 2;

export function holdingCheckRows(flags: {
  stockOnMa5: boolean;
  sectorInRedBox: boolean;
  conceptInRedBox: boolean;
  stockAbovePrev: boolean;
}): HoldingCheckRow[] {
  return [
    { label: "股价日K高于MA5", on: flags.stockOnMa5 },
    { label: "板块概念红框", on: flags.sectorInRedBox && flags.conceptInRedBox },
    { label: "股价高于昨日", on: flags.stockAbovePrev },
  ];
}

export function adviseHolding(input: {
  stockOnMa5: boolean;
  sectorOnMa5: boolean;
  sectorInRedBox: boolean;
  hasSector: boolean;
  sectorResolved: boolean;
  standDays?: number | null;
  stockCloseDown?: boolean;
  sectorCloseDown?: boolean;
  conceptInRedBox?: boolean;
  stockAbovePrev?: boolean;
}): HoldingAdvice {
  const stockCloseDown = Boolean(input.stockCloseDown);
  const sectorCloseDown = Boolean(input.sectorCloseDown);
  const conceptInRedBox = Boolean(input.conceptInRedBox);
  const stockAbovePrev = Boolean(input.stockAbovePrev);
  const flags = {
    stockOnMa5: input.stockOnMa5,
    sectorOnMa5: input.hasSector && input.sectorResolved ? input.sectorOnMa5 : false,
    sectorInRedBox: input.sectorInRedBox,
    conceptInRedBox,
    stockCloseDown,
    sectorCloseDown,
    stockAbovePrev,
  };
  const rows = holdingCheckRows(flags);
  const gray = rows.filter((row) => !row.on).length;
  const exit = gray >= HOLD_EXIT_GRAY_MIN;
  const notes = rows.map((row) => (row.on ? row.label : `未满足${row.label}`));
  if (!input.hasSector) notes.push("缺少所属板块，板块红框未核对");
  else if (!input.sectorResolved) notes.push("板块指数暂无法核对");

  return {
    action: exit ? "exit" : "hold",
    label: exit ? "离场清仓" : "继续持有",
    ...flags,
    notes,
  };
}
