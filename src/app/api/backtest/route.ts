import { NextResponse } from "next/server";
import { fail } from "@/lib/api";
import { isEtf, toTencentCode } from "@/lib/codes";
import { mapPool } from "@/lib/pool";
import { BACKTEST_ETFS, etfName } from "@/lib/backtest/etfs";
import { fetchLongDailyBars } from "@/lib/backtest/data";
import { DEFAULT_PARAMS, runBacktest, type BtParams } from "@/lib/backtest/gridMa";

export const dynamic = "force-dynamic";

/** ETF 免印花税、免过户费，只有佣金，双边同费率。 */
const ETF_FEE = { buyFee: 0.00025, sellFee: 0.00025 };
/** 股票：佣金万 2.6 + 过户费，卖出再加千分之 0.5 印花税。 */
const STOCK_FEE = { buyFee: 0.00026, sellFee: 0.00076 };

function num(value: string | null, fallback: number): number {
  if (value == null || value === "") return fallback;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function buildParams(searchParams: URLSearchParams, code: string): BtParams {
  const fee = isEtf(code) ? ETF_FEE : STOCK_FEE;
  return {
    ...DEFAULT_PARAMS,
    ...fee,
    initialCapital: num(searchParams.get("capital"), DEFAULT_PARAMS.initialCapital),
    entryPct: num(searchParams.get("entryPct"), DEFAULT_PARAMS.entryPct),
    gridStep: num(searchParams.get("gridStep"), DEFAULT_PARAMS.gridStep),
    gridBand: num(searchParams.get("gridBand"), DEFAULT_PARAMS.gridBand),
    gridCellPct: num(searchParams.get("gridCellPct"), DEFAULT_PARAMS.gridCellPct),
    scalePct: num(searchParams.get("scalePct"), DEFAULT_PARAMS.scalePct),
    floorPct: num(searchParams.get("floorPct"), DEFAULT_PARAMS.floorPct),
    balancePct: num(searchParams.get("balancePct"), DEFAULT_PARAMS.balancePct),
    balanceMode: searchParams.get("balance") === "state" ? "state" : DEFAULT_PARAMS.balanceMode,
  };
}

/**
 * 均线 + 网格回测。日 K 走腾讯 fqkline 分段拼接的多年复权序列。
 *
 * 单标的：GET /api/backtest?code=sh510300&years=8
 * 批量扫：GET /api/backtest?scan=1&years=8  —— 跑一遍内置 ETF 清单，返回排名
 * 参数覆盖：entryPct / gridStep / gridBand / gridCellPct / capital
 */
export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    const years = num(searchParams.get("years"), 8);

    if (searchParams.get("scan") === "1") {
      const items = await mapPool(BACKTEST_ETFS, 4, async (etf) => {
        try {
          const { bars, source } = await fetchLongDailyBars(etf.code, years);
          const params = buildParams(searchParams, etf.code);
          const result = runBacktest(bars, params);
          return {
            code: etf.code,
            name: etf.name,
            group: etf.group,
            note: etf.note ?? "",
            from: bars[0]?.time ?? "",
            to: bars[bars.length - 1]?.time ?? "",
            source,
            stats: result.stats,
          };
        } catch (error) {
          return {
            code: etf.code,
            name: etf.name,
            group: etf.group,
            note: etf.note ?? "",
            from: "",
            to: "",
            stats: null,
            error: error instanceof Error ? error.message : String(error),
          };
        }
      });
      return NextResponse.json({
        years,
        items: items.sort((a, b) => (b.stats?.totalReturn ?? -9) - (a.stats?.totalReturn ?? -9)),
      });
    }

    const code = searchParams.get("code");
    if (!code) return NextResponse.json({ error: "缺少 code" }, { status: 400 });

    const { bars: klines, source } = await fetchLongDailyBars(code, years);
    if (!klines.length) {
      return NextResponse.json({ error: "没有取到日 K 数据" }, { status: 502 });
    }

    const result = runBacktest(klines, buildParams(searchParams, code));
    const etf = isEtf(code);
    const warnings = [...result.warnings];
    if (source === "tencent-recent") {
      warnings.push(
        `长历史数据源不可用，本次只取到最近 ${klines.length} 根日 K，MA250 预热后可交易区间很短`,
      );
    }

    return NextResponse.json({
      code,
      name: etfName(toTencentCode(code)),
      etf,
      years,
      source,
      range: { from: klines[0].time, to: klines[klines.length - 1].time, bars: klines.length },
      params: result.params,
      stats: result.stats,
      trades: result.trades,
      curve: result.curve,
      warnings,
    });
  } catch (error) {
    return fail(error);
  }
}
