/**
 * 选股与板块均线规则的自检。
 * 只覆盖生产代码在用的函数：选股池过滤、日/周/月拼接、
 * MA5 上叉 MA10 的判定与命中聚合（collectMa5CrossHits）、红框天数、并发池。
 * 已下线的旧规则（4/7 排列选股、10/60 金叉、板块 screen 补周月）不再保留测试。
 */
import {
  boardPassesMa5,
  closeAboveMa5,
  collectMa5CrossHits,
  consecutiveMa5AboveMa10,
  dailyToMonthly,
  dailyToWeekly,
  isScreenerShare,
  ma10Trend,
  trendBoxDays,
} from "./screenerLogic.ts";
import { consecutiveMa5Days } from "./holdingAdvice.ts";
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

// MA5 上叉 MA10：一路上涨时 MA5 一直在 MA10 上方，跌破当天归零
{
  const up = rising(30);
  eq(consecutiveMa5AboveMa10(up), 30 - 9, "一路上涨时 MA5 在 MA10 上方的根数 = 总根数 - 9");
  eq(consecutiveMa5AboveMa10(falling(30)), 0, "下跌不算 MA5 在 MA10 上方");
  eq(consecutiveMa5AboveMa10(up.slice(0, 8)), 0, "不到 10 根算不出 MA10");
}

// 选股夹具：多头回踩与空头反抽各造一段，确认上叉天数、形态、站上 MA5 都对得上
const bullBase = Array.from({ length: 120 }, (_, i) => Number((50 + i * 0.2).toFixed(4)));
const bullDip = Array.from({ length: 4 }, (_, i) => Number((73.8 - 0.3 * (i + 1)).toFixed(4)));
const bullUp1 = Number((bullDip[3] + 2.4).toFixed(4));
const bullUp2 = Number((bullUp1 + 1.44).toFixed(4));
const bullUp3 = Number((bullUp2 + 1.44).toFixed(4));
const bearBase = Array.from({ length: 120 }, (_, i) => Number((100 - i * 0.3).toFixed(4)));
const bearUp = (len: number) =>
  Array.from({ length: len }, (_, i) => Number((bearBase[119] + 1.0 * (i + 1)).toFixed(4)));

// 多头：慢涨后回调 4 天，反弹第 1 天 MA5 刚好上叉 MA10，第 2、3 天持续在上方
const bullDay1 = [...bullBase, ...bullDip, bullUp1];
const bullDay2 = [...bullDay1, bullUp2];
const bullDay3 = [...bullDay2, bullUp3];
// 空头：单边下跌后反抽，第 3 根阳线 MA5 上叉 MA10
const bearDay1 = [...bearBase, ...bearUp(3)];
const bearDay2 = [...bearDay1, ...bearUp(4).slice(3)];
const bearDay3 = [...bearDay2, ...bearUp(5).slice(4)];
{
  eq(consecutiveMa5AboveMa10(bullDay1), 1, "多头夹具：反弹首日 MA5 上叉 MA10 算第 1 天");
  eq(consecutiveMa5AboveMa10(bullDay2), 2, "多头夹具：反弹次日算第 2 天");
  eq(consecutiveMa5AboveMa10(bullDay3), 3, "多头夹具：反弹第 3 天算第 3 天");
  eq(ma10Trend(bullDay1), "bull", "多头夹具：MA10 在 MA60 上方");
  eq(closeAboveMa5(bullDay1), true, "多头夹具：收盘站上 MA5");
  eq(consecutiveMa5AboveMa10(bearDay1), 1, "空头夹具：反抽首日 MA5 上叉 MA10 算第 1 天");
  eq(consecutiveMa5AboveMa10(bearDay2), 2, "空头夹具：反抽次日算第 2 天");
  eq(ma10Trend(bearDay1), "bear", "空头夹具：MA10 在 MA60 下方");
  eq(closeAboveMa5(bearDay1), true, "空头夹具：收盘站上 MA5");
  eq(ma10Trend(bullDay1.slice(0, 55)), null, "不到 60 根日线判不出形态");
  eq(closeAboveMa5(bullDay1, bullDay1[bullDay1.length - 1] * 0.9), false, "现价掉到 MA5 下方不算站上");
}

// 选股命中：MA5 上叉 MA10 不超过 2 天，且当日收盘站上 MA5，多空两种形态都收
{
  const bullBelowMa5 = bullDay1[bullDay1.length - 1] * 0.9;
  const hits = collectMa5CrossHits([
    { code: "sh600100", name: "多头首日", bars: barsFromCloses(bullDay1), pct: 1.5, sector: "半导体", sectorCode: "881121" },
    { code: "sz000100", name: "多头次日", bars: barsFromCloses(bullDay2), pct: 9.9, sector: "半导体", sectorCode: "881121" },
    { code: "sh600101", name: "多头第三天", bars: barsFromCloses(bullDay3), sector: "半导体", sectorCode: "881121" },
    { code: "sh600102", name: "空头首日", bars: barsFromCloses(bearDay1), pct: 2.0, sector: "银行", sectorCode: "881155" },
    { code: "sh600103", name: "空头次日", bars: barsFromCloses(bearDay2), pct: 2.0, sector: "银行", sectorCode: "881155" },
    { code: "sh600104", name: "空头第三天", bars: barsFromCloses(bearDay3), sector: "银行", sectorCode: "881155" },
    {
      code: "sh600105",
      name: "上叉了但没站上MA5",
      bars: barsFromCloses(bullDay1),
      price: bullBelowMa5,
      sector: "半导体",
      sectorCode: "881121",
    },
    { code: "sh600106", name: "历史不足60根", bars: barsFromCloses(bullDay1.slice(0, 55)), sector: "半导体", sectorCode: "881121" },
    { code: "sh688103", name: "科创首日", bars: barsFromCloses(bullDay1), sector: "半导体", sectorCode: "881121" },
    { code: "sz300104", name: "创业首日", bars: barsFromCloses(bullDay1), sector: "半导体", sectorCode: "881121" },
    { code: "sh600107", name: "ST首日", bars: barsFromCloses(bullDay1), sector: "半导体", sectorCode: "881121" },
    { code: "sh515180", name: "红利ETF", bars: barsFromCloses(bullDay1), pct: 3.2, kind: "etf" },
    { code: "sh511880", name: "银华日利ETF", bars: barsFromCloses(Array.from({ length: 120 }, () => 100)), kind: "etf" },
  ]);
  eq(
    hits.length,
    5,
    "上叉超 2 天、没站上 MA5、历史不足 60 根、科创创业 ST、横盘货基都不进，只留三只多头加两只空头",
  );
  eq(
    hits.map((hit) => hit.code).join(","),
    "sh515180,sh600100,sh600102,sz000100,sh600103",
    "先按上叉天数、同一天多头在前、再按涨跌幅排",
  );
  eq(hits[0].trend, "bull", "ETF 命中的是空头形态外的多头回踩");
  eq(hits[0].kind, "etf", "ETF 标成 etf");
  eq(hits[0].sector, "ETF", "ETF 板块固定显示 ETF");
  eq(hits[0].boards.length, 1, "ETF 只挂一个 ETF 标签，不参与行业归类");
  eq(hits[1].trend, "bull", "多头首日标为多头回踩");
  eq(hits[1].crossDays, 1, "多头首日标为上叉第 1 天");
  eq(hits[1].crossAt, barsFromCloses(bullDay1).at(-1)?.time, "上叉日期取上叉那根 K 线");
  eq(hits[1].sectorCode, "881121", "股票保留行业板块");
  eq(hits[2].trend, "bear", "空头首日标为空头反抽");
  eq(hits[2].crossDays, 1, "空头首日也是上叉第 1 天");
  eq(hits[3].crossDays, 2, "多头次日标为上叉第 2 天");
  eq(hits[3].crossAt, barsFromCloses(bullDay2).at(-2)?.time, "次日上叉的日期取倒数第二根");
  eq(hits[4].trend, "bear", "空头次日排在上叉第 2 天里多头之后");
  assert((hits[1].ma5 ?? 0) > 0, "命中带上当日 MA5 值");
  eq(collectMa5CrossHits([{ code: "sh600101", name: "放宽关卡", bars: barsFromCloses(bullDay3) }], 3).length, 1, "放宽到 3 天后第 3 天也能进");
}

// 压缩序列（只有收盘价 + 尾部日期）要和完整 bars 算出同样的结果，扫描时才不用常驻 KBar
{
  const bars = barsFromCloses(bullDay2);
  const full = collectMa5CrossHits([{ code: "sh600300", name: "完整", bars }]);
  const lean = collectMa5CrossHits([
    {
      code: "sh600300",
      name: "完整",
      closes: bars.map((bar) => bar.close),
      times: bars.slice(-3).map((bar) => bar.time),
    },
  ]);
  eq(lean.length, full.length, "压缩序列命中数量一致");
  eq(lean[0]?.crossDays, 2, "压缩序列上叉天数一致");
  eq(lean[0]?.crossAt, full[0]?.crossAt, "压缩序列回推的上叉日期一致");
  eq(lean[0]?.ma5, full[0]?.ma5, "压缩序列算出的 MA5 一致");
}

// 板块均线：站上 MA5，或 MA5 在 MA10 上方，满足一条就算过关
{
  eq(boardPassesMa5(barsFromCloses(rising(30))), true, "一路上涨的板块站上 MA5");
  const pullback = [...rising(30), 12.4];
  eq(boardPassesMa5(barsFromCloses(pullback)), true, "收盘掉到 MA5 下方，但 MA5 仍在 MA10 上方也算过关");
  eq(boardPassesMa5(barsFromCloses(falling(30))), false, "单边下跌的板块两条都不满足");
  eq(boardPassesMa5(barsFromCloses(rising(4))), false, "不足 5 根判不出来");
}

// 附加条件：所属板块任意一个过关就留；板块全取不到时不冤枉标的；ETF 不套这条
{
  const base = barsFromCloses(bullDay1);
  const verdicts = new Map<string, boolean | null>([
    ["881121", false],
    ["885001", true],
    ["885002", null],
  ]);
  const state = (code: string) => verdicts.get(code) ?? null;
  const hits = collectMa5CrossHits(
    [
      {
        code: "sh600200",
        name: "板块全不过",
        bars: base,
        boards: [{ code: "881121", name: "半导体" }],
      },
      {
        code: "sh600201",
        name: "有一个过关",
        bars: base,
        boards: [
          { code: "881121", name: "半导体" },
          { code: "885001", name: "概念A" },
        ],
      },
      {
        code: "sh600202",
        name: "板块取不到",
        bars: base,
        boards: [{ code: "885002", name: "概念B" }],
      },
      { code: "sh515180", name: "红利ETF", bars: base, kind: "etf" as const },
    ],
    2,
    state,
  );
  eq(
    hits.map((hit) => hit.code).sort().join(","),
    "sh515180,sh600201,sh600202",
    "板块全不过的剔掉，含过关板块的留下，板块取不到的放行，ETF 不套板块条件",
  );
  const passed = hits.find((hit) => hit.code === "sh600201");
  eq(
    (passed?.boards ?? []).filter((board) => board.ma5).map((board) => board.code).join(","),
    "885001",
    "过关的板块打上 ma5 标记",
  );
  eq(
    collectMa5CrossHits([{ code: "sh600200", name: "不传板块判定", bars: base, boards: [{ code: "881121", name: "半导体" }] }]).length,
    1,
    "不传板块判定时保持老行为，只按个股规则选",
  );
}

// 红框天数：有 K 线按交易日计，没有就按自然日兜底
{
  const bars = barsFromCloses(rising(5));
  eq(trendBoxDays(bars[0].time, bars[4].time, bars), 5, "有 K 线时红框按交易日记");
  eq(trendBoxDays("2026-11-02", "2026-11-06"), 5, "没有 K 线时按自然日兜底");
  eq(trendBoxDays("2026-11-02", "2026-11-02"), 1, "同一天至少算 1 天");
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

// 现价接到日 K：开盘前不新增交易日，站上 MA5 的天数不重复计
{
  const firstStandBars = [
    { time: "2026-11-05", open: 10, high: 10.1, low: 9.9, close: 10, volume: 1000 },
    { time: "2026-11-06", open: 10, high: 10.1, low: 9.9, close: 10, volume: 1000 },
    { time: "2026-11-09", open: 10, high: 10.1, low: 9.9, close: 10, volume: 1000 },
    { time: "2026-11-10", open: 10, high: 10.1, low: 8.9, close: 9, volume: 1000 },
    { time: "2026-11-11", open: 9.8, high: 12.1, low: 9.7, close: 12, volume: 1000 },
  ];
  eq(consecutiveMa5Days(firstStandBars), 1, "周四是站上 MA5 的第一天");
  const overnight = withLiveClose(firstStandBars, 12, shanghaiTradeDate(new Date("2026-11-13T01:14:00+08:00")));
  eq(overnight.at(-1)?.time, "2026-11-12", "开盘前现价补到最近一个交易日，不新增周五那根");
  eq(consecutiveMa5Days(overnight), 2, "开盘前现价不额外多算一天");
  const afterOpen = withLiveClose(firstStandBars, 12.2, shanghaiTradeDate(new Date("2026-11-13T09:30:00+08:00")));
  eq(afterOpen.at(-1)?.time, "2026-11-13", "9:15 之后现价成为新的日 K");
  eq(consecutiveMa5Days(afterOpen), 2, "开盘后也只多一根，天数仍是 2");
}

console.log("screener.check ok");
