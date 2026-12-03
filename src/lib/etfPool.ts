/**
 * 选股用的场内 ETF 池。
 *
 * 回测清单（backtest/etfs.ts）是手挑的 21 只，选股要覆盖当前真正有量的 ETF，
 * 所以这里从东财按成交额降序拉活跃榜，取前 N 只。
 *
 * 货币/债券 ETF（511xxx）价格几乎是一条直线，均线金叉没有任何意义，直接排除。
 * 成交额门槛过滤掉几乎没有成交的品种，免得占扫描时间又选不出来。
 */
import { fetchJson } from "./http";

export type ScreenableEtf = {
  code: string;
  name: string;
  price: number | null;
  pct: number | null;
  amount: number | null;
};

type ClistRow = { f12?: string; f13?: number; f14?: string; f2?: number; f3?: number; f6?: number };
type ClistPayload = { data?: { total?: number; diff?: ClistRow[] } };

const CLIST_URL = "https://push2.eastmoney.com/api/qt/clist/get";
const FIELDS = "f12,f13,f14,f2,f3,f6";
/** 沪深两市 ETF 板块。 */
const FS = "b:MK0021,b:MK0022,b:MK0023,b:MK0024";
/** 单页上限就是 100，只能翻页。 */
const PAGE_SIZE = 100;
const MIN_AMOUNT = 50_000_000;

function num(value: unknown): number | null {
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

/** 货币、债券 ETF 的价格是平的，不进池。 */
function isCashLike(id: string): boolean {
  return id.startsWith("511");
}

/**
 * 东财清单拿不到时的备用池：只覆盖各主流宽基/跨境/商品/行业品种。
 * 不是完整清单，作用是在行情站抽风时别让 ETF 扫描整块变空。
 */
const FALLBACK_ETFS: Array<{ code: string; name: string }> = [
  { code: "sh510300", name: "沪深300ETF" },
  { code: "sh510500", name: "中证500ETF" },
  { code: "sh510050", name: "上证50ETF" },
  { code: "sh512100", name: "中证1000ETF" },
  { code: "sh563300", name: "中证2000ETF" },
  { code: "sh588000", name: "科创50ETF" },
  { code: "sh510880", name: "红利ETF" },
  { code: "sh515180", name: "红利ETF易方达" },
  { code: "sh515080", name: "中证红利ETF" },
  { code: "sh512890", name: "红利低波ETF" },
  { code: "sh515450", name: "红利低波50ETF" },
  { code: "sz159915", name: "创业板ETF" },
  { code: "sz159919", name: "沪深300ETF" },
  { code: "sh513100", name: "纳指ETF" },
  { code: "sh513500", name: "标普500ETF" },
  { code: "sh513130", name: "恒生科技ETF" },
  { code: "sh513050", name: "中概互联网ETF" },
  { code: "sh510900", name: "H股ETF" },
  { code: "sh518880", name: "黄金ETF" },
  { code: "sz159980", name: "有色期货ETF" },
  { code: "sh512880", name: "证券ETF" },
  { code: "sh512000", name: "券商ETF" },
  { code: "sh512480", name: "半导体ETF" },
  { code: "sh512760", name: "芯片ETF" },
  { code: "sh512690", name: "酒ETF" },
  { code: "sh512010", name: "医药ETF" },
  { code: "sh515790", name: "光伏ETF" },
  { code: "sh516160", name: "新能源ETF" },
  { code: "sh512660", name: "军工ETF" },
  { code: "sz159992", name: "创新药ETF" },
  { code: "sh512170", name: "医疗ETF" },
  { code: "sh512800", name: "银行ETF" },
  { code: "sh515220", name: "煤炭ETF" },
  { code: "sh516970", name: "基建ETF" },
  { code: "sz159611", name: "电力ETF" },
];

export type EtfPool = {
  etfs: ScreenableEtf[];
  /** true 表示用了备用清单，不是按成交额排的实时活跃榜。 */
  fallback: boolean;
};

async function fetchFromClist(limit: number): Promise<ScreenableEtf[]> {
  const pages = Math.max(1, Math.ceil(limit / PAGE_SIZE));
  const out: ScreenableEtf[] = [];
  const seen = new Set<string>();
  for (let pn = 1; pn <= pages; pn += 1) {
    const url = `${CLIST_URL}?pn=${pn}&pz=${PAGE_SIZE}&po=1&np=1&fltt=2&invt=2&fid=f6&fs=${FS}&fields=${FIELDS}`;
    let rows: ClistRow[] = [];
    try {
      const json = await fetchJson<ClistPayload>(url, { referer: "https://quote.eastmoney.com/" });
      rows = json.data?.diff ?? [];
    } catch {
      break;
    }
    if (!rows.length) break;
    for (const row of rows) {
      const id = (row.f12 ?? "").trim();
      const name = (row.f14 ?? "").trim();
      if (!/^\d{6}$/.test(id) || !name) continue;
      if (isCashLike(id) || seen.has(id)) continue;
      const amount = num(row.f6);
      if (amount != null && amount < MIN_AMOUNT) continue;
      seen.add(id);
      out.push({
        code: `${row.f13 === 1 ? "sh" : "sz"}${id}`,
        name,
        price: num(row.f2),
        pct: num(row.f3),
        amount,
      });
      if (out.length >= limit) return out;
    }
  }
  return out;
}

/** 先走东财活跃榜，连不上时退到内置清单，最多试两次。 */
export async function loadEtfPool(limit = 200): Promise<EtfPool> {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const etfs = await fetchFromClist(limit).catch(() => [] as ScreenableEtf[]);
    if (etfs.length) return { etfs, fallback: false };
  }
  return {
    etfs: FALLBACK_ETFS.slice(0, limit).map((item) => ({
      code: item.code,
      name: item.name,
      price: null,
      pct: null,
      amount: null,
    })),
    fallback: true,
  };
}

export async function listScreenableEtfs(limit = 200): Promise<ScreenableEtf[]> {
  return (await loadEtfPool(limit)).etfs;
}
