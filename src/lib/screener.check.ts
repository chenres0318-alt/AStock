/**
 * 选股与板块均线规则的自检。
 * 只覆盖生产代码在用的函数：选股池过滤、日/周/月拼接、多头排列天数、
 * 命中聚合（collectRibbonHits）、红框天数、并发池。
 * 已下线的旧规则（红框双框命中、行业名匹配、条件持续天数）不再保留测试。
 */
import {
  collectRibbonHits,
  consecutiveMa4AboveMa7,
  consecutiveMaRibbonStackDays,
  consecutiveOnMa4,
  consecutiveOnMa4AndMa7AndMa10,
  consecutiveWeekMaStacked,
  dailyToMonthly,
  dailyToWeekly,
  decorateMa4Crosses,
  isScreenerShare,
  ma4CrossedUpMa7,
  maRibbonOk,
  trendBoxDays,
  weekMaStacked,
  weeksOffMa4Before,
  type SectorMa4Cross,
} from "./screenerLogic.ts";
import { raceDeadline, runDynamicPool } from "./pool.ts";
import { shanghaiTradeDate, withLiveClose } from "./thsRealtime.ts";
import type { KBar } from "./types.ts";

function assert(cond: unknown, message: string) {
  if (!cond) throw new Error(message);
}

function eq(actual: unknown, expected: unknown, message: string) {
  assert(actual === expected, `${message}: expected ${expected}, got ${actual}`);
}

/** 从 start 起按工作日排日期，跳过周末。 */
function weekdayDates(count: number, start = Date.UTC(2026, 10, 2)): string[] {
  const out: string[] = [];
  let cursor = start;
  while (out.length < count) {
    const day = new Date(cursor).getUTCDay();
    if (day !== 0 && day !== 6) out.push(new Date(cursor).toISOString().slice(0, 10));
    cursor += 86_400_000;
  }
  return out;
}

function barsFromCloses(closes: number[], start = Date.UTC(2026, 10, 2)): KBar[] {
  const times = weekdayDates(closes.length, start);
  return closes.map((close, i) => ({
    time: times[i],
    open: close,
    high: Number((close * 1.01).toFixed(4)),
    low: Number((close * 0.99).toFixed(4)),
    close,
    volume: 1000 + i,
  }));
}

function rising(days: number, start = 10, step = 0.1): number[] {
  return Array.from({ length: days }, (_, i) => Number((start + i * step).toFixed(4)));
}

function falling(days: number, start = 20, step = 0.1): number[] {
  return Array.from({ length: days }, (_, i) => Number((start - i * step).toFixed(4)));
}

// 选股池：只留沪深主板，科创、创业、北交所、ST 都不进
assert(isScreenerShare("sh600519", "贵州茅台"), "主板沪市股票进池");
assert(isScreenerShare("sz002475", "立讯精密"), "主板深市股票进池");
assert(!isScreenerShare("sh688981", "中芯国际"), "科创板不进池");
assert(!isScreenerShare("sz300750", "宁德时代"), "创业板不进池");
assert(!isScreenerShare("bj430047", "诺思兰德"), "北交所不进池");
assert(!isScreenerShare("sh600001", "ST示例"), "ST 不进池");
assert(!isScreenerShare("sh600002", "退市样本"), "退市股不进池");
assert(isScreenerShare("sz000001", "平安银行"), "深市主板 000001 进池");

// 日线拼周线：当周未走完也算一根，收盘取最近一个交易日
{
  const fiveDays = barsFromCloses([10, 11, 12, 13, 14]);
  eq(dailyToWeekly(fiveDays).length, 1, "同一周的 5 个交易日拼成 1 根周 K");
  const week = dailyToWeekly(fiveDays)[0];
  eq(week.open, 10, "周 K 开盘取周一开盘");
  eq(week.close, 14, "周 K 收盘取周五收盘");
  eq(week.high, Number((14 * 1.01).toFixed(4)), "周 K 最高取整周最高");
  eq(week.volume, 1000 + 1001 + 1002 + 1003 + 1004, "周 K 成交量累加");
  const sixDays = barsFromCloses([10, 11, 12, 13, 14, 15]);
  eq(dailyToWeekly(sixDays).length, 2, "跨周后变成 2 根周 K");
  eq(dailyToWeekly(sixDays)[1].close, 15, "第二根周 K 用最新的收盘");
}

// 日线拼月线：跨月才分叉
{
  const november = barsFromCloses(rising(20, 10, 0.1), Date.UTC(2026, 10, 2));
  eq(dailyToMonthly(november).length, 1, "11 月的 20 个交易日拼成 1 根月 K");
  eq(dailyToMonthly(november)[0].close, november.at(-1)?.close, "月 K 收盘取最新收盘");
  const acrossMonths = barsFromCloses(rising(26, 10, 0.1), Date.UTC(2026, 10, 23));
  assert(dailyToMonthly(acrossMonths).length >= 2, "跨月后出现 2 根月 K");
}

// 日线均线多头排列与持续天数（精确到根）
{
  const closes = rising(30);
  assert(maRibbonOk(closes, closes.length - 1), "单边上涨最后一根满足站上 MA4 且三线向上且多头排列");
  eq(consecutiveMaRibbonStackDays(closes), 30 - 10, "多头排列可数的根数 = 总根数 - 10");
  eq(consecutiveOnMa4(closes), 30 - 3, "站上 MA4 可数的根数 = 总根数 - 3");
  eq(consecutiveOnMa4AndMa7AndMa10(closes), 30 - 9, "同时站上三根均线可数的根数 = 总根数 - 9");
  eq(consecutiveMaRibbonStackDays(Array.from({ length: 30 }, () => 12)), 0, "横盘不算多头排列");
  eq(consecutiveMaRibbonStackDays(falling(30)), 0, "下跌不算多头排列");
}

// MA4 上叉 MA7：横盘后拉升，上叉发生在第一根拉升日
{
  const closes = [...Array.from({ length: 10 }, () => 20), 21, 22];
  assert(ma4CrossedUpMa7(closes, 10), "横盘后第一根拉升日 MA4 上叉 MA7");
  assert(!ma4CrossedUpMa7(closes), "上叉之后的日子不再算刚上叉");
  eq(consecutiveMa4AboveMa7(closes), 2, "MA4 在 MA7 上方持续 2 天");
  assert(!ma4CrossedUpMa7(rising(20)), "一路上涨不是刚上叉");
}

// 周 K 多头排列与空缺周
{
  const sixty = barsFromCloses(rising(60, 10, 0.1));
  assert(weekMaStacked(sixty), "持续上涨的周 K 呈 MA4>MA7>MA10");
  eq(consecutiveWeekMaStacked(sixty), 12 - 9, "60 个交易日 = 12 周，可数周数 = 12 - 9");
  eq(weeksOffMa4Before(dailyToWeekly(sixty).map((item) => item.close)), 0, "一路上涨没有跌破周 MA4 的空缺");
  assert(!weekMaStacked(barsFromCloses(falling(60))), "下跌周 K 不成多头排列");
}

// 选股命中：只留主板、周 K 多头排列、日 K 多头排列，按周数再按天数排序
{
  const longUp = barsFromCloses(rising(120, 10, 0.1));
  const hits = collectRibbonHits([
    { code: "sh600100", name: "样本甲", bars: longUp, price: longUp.at(-1)?.close ?? null, sector: "半导体", sectorCode: "881121" },
    { code: "sh600101", name: "样本乙", bars: barsFromCloses(falling(120, 30, 0.1)), sector: "半导体", sectorCode: "881121" },
    { code: "sh600102", name: "ST样本", bars: longUp, sector: "半导体", sectorCode: "881121" },
    { code: "sh688103", name: "科创样本", bars: longUp, sector: "半导体", sectorCode: "881121" },
    { code: "sh600100", name: "样本甲", bars: longUp, sector: "存储", sectorCode: "885001" },
  ]);
  eq(hits.length, 1, "同一只股票只留一条命中，不合条件的都不进");
  const hit = hits[0];
  eq(hit.code, "sh600100", "留下的是主板上涨样本");
  eq(hit.weekDays, 24 - 9, "命中周数按周 K 多头排列计");
  eq(hit.dayDays, 120 - 10, "命中天数按日 K 多头排列计");
  eq(hit.boards.length, 2, "同一只股票的两个板块合并到一条");
  eq(hit.sectorCode, "881121", "行业板块排在概念前面作为主板块");
}

// 红框天数：有 K 线按交易日计，没有就按自然日兜底
{
  const bars = barsFromCloses(rising(5));
  eq(trendBoxDays(bars[0].time, bars[4].time, bars), 5, "有 K 线时红框按交易日记");
  eq(trendBoxDays("2026-11-02", "2026-11-06"), 5, "没有 K 线时按自然日兜底");
  eq(trendBoxDays("2026-11-02", "2026-11-02"), 1, "同一天至少算 1 天");
}

// 给命中补周/月/上叉信息
{
  const bars = barsFromCloses(rising(120, 10, 0.1));
  const crosses: SectorMa4Cross[] = [{ code: "sh600100", name: "样本甲", days: 1, time: bars[60].time }];
  const decorated = decorateMa4Crosses(crosses, [{ code: "sh600100", bars, price: bars.at(-1)?.close ?? null }]);
  const row = decorated[0];
  assert(row.weekOnMa4 === true, "补出周 K 站上 MA4");
  eq(row.weekDays, 24 - 3, "补出周 K 连续站上 MA4 的周数");
  assert(row.ma4OnMa7 === true, "补出日线 MA4 在 MA7 上方");
  eq(row.monthOnMa4, true, "补出月 K 站上 MA4");
  eq(row.holdDays, 120 - 9, "补出同时站上三根均线的天数");
  assert((row.crossDays ?? 0) > 0, "补出 MA4 在 MA7 上方的天数");
  const missing = decorateMa4Crosses(crosses, []);
  eq(missing[0].weekDays, 0, "没有 K 线时周数归零");
  eq(missing[0].ma4CrossUpMa7, false, "没有 K 线时上叉为否");
}

// 并发池：到期不阻塞、动态队列边到边处理
{
  const missed = await raceDeadline(new Promise((resolve) => setTimeout(() => resolve("late"), 80)), 15);
  assert(missed === undefined, "到期返回 undefined，后台任务继续跑");
  const hit = await raceDeadline(Promise.resolve("now"), 50);
  assert(hit === "now", "已完成的直接返回");
  const skipped = await raceDeadline(Promise.resolve("now"), 0);
  assert(skipped === undefined, "零等待不阻塞");
}

{
  const pending: number[] = [];
  const seen: number[] = [];
  let closed = false;
  let waiters: Array<() => void> = [];
  const wake = () => {
    const list = waiters;
    waiters = [];
    for (const resolve of list) resolve();
  };
  const producer = (async () => {
    for (const value of [1, 2, 3, 4]) {
      pending.push(value);
      wake();
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    closed = true;
    wake();
  })();
  await Promise.all([
    producer,
    runDynamicPool(2, {
      pull: () => pending.shift(),
      closed: () => closed && pending.length === 0,
      wait: () => {
        if (closed || pending.length) return Promise.resolve();
        return new Promise<void>((resolve) => waiters.push(resolve));
      },
      work: async (value) => {
        seen.push(value);
        await new Promise((resolve) => setTimeout(resolve, 8));
      },
    }),
  ]);
  assert(seen.slice().sort().join(",") === "1,2,3,4", "动态池处理全部任务");
  assert(seen[0] === 1, "先入队的先开工");
}

// 现价接到日 K：开盘前不新增交易日，站上 MA4 的天数不重复计
{
  const firstStandBars = [
    { time: "2026-11-05", open: 10, high: 10.1, low: 9.9, close: 10, volume: 1000 },
    { time: "2026-11-06", open: 10, high: 10.1, low: 9.9, close: 10, volume: 1000 },
    { time: "2026-11-09", open: 10, high: 10.1, low: 9.9, close: 10, volume: 1000 },
    { time: "2026-11-10", open: 10, high: 10.1, low: 8.9, close: 9, volume: 1000 },
    { time: "2026-11-11", open: 9.8, high: 12.1, low: 9.7, close: 12, volume: 1000 },
  ];
  eq(consecutiveOnMa4(firstStandBars.map((item) => item.close)), 1, "周四是站上 MA4 的第一天");
  const overnight = withLiveClose(firstStandBars, 12, shanghaiTradeDate(new Date("2026-11-13T01:14:00+08:00")));
  eq(overnight.at(-1)?.time, "2026-11-12", "开盘前现价补到最近一个交易日，不新增周五那根");
  eq(consecutiveOnMa4(overnight.map((item) => item.close), 12), 2, "开盘前现价不额外多算一天");
  const afterOpen = withLiveClose(firstStandBars, 12.2, shanghaiTradeDate(new Date("2026-11-13T09:30:00+08:00")));
  eq(afterOpen.at(-1)?.time, "2026-11-13", "9:15 之后现价成为新的日 K");
  eq(consecutiveOnMa4(afterOpen.map((item) => item.close), 12.2), 2, "开盘后也只多一根，天数仍是 2");
}

console.log("screener.check ok");
