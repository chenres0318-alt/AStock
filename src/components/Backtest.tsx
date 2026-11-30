"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import AppHeader from "./AppHeader";
import { EmptyHint, PanelTitle } from "./ui";
import { formatPrice } from "@/lib/format";
import { BACKTEST_ETFS, FEATURED_ETFS } from "@/lib/backtest/etfs";
import type { BtPoint, BtStats, BtTrade } from "@/lib/backtest/gridMa";

type Payload = {
  code: string;
  name: string;
  etf: boolean;
  years: number;
  range: { from: string; to: string; bars: number };
  stats: BtStats;
  trades: BtTrade[];
  curve: BtPoint[];
  warnings: string[];
};

type ScanRow = {
  code: string;
  name: string;
  group: string;
  note: string;
  from: string;
  to: string;
  source?: string;
  stats: BtStats | null;
  error?: string;
};

const DEFAULT_FORM = {
  code: "sh510300",
  capital: "500000",
  years: "8",
  entryPct: "30",
  gridStep: "2",
  gridBand: "10",
  gridCellPct: "2",
};

type Form = typeof DEFAULT_FORM;

function pct(value: number, digits = 2): string {
  return `${(value * 100).toFixed(digits)}%`;
}

function tone(value: number | null | undefined): string {
  if (value == null || value === 0) return "text-flat";
  return value > 0 ? "text-up" : "text-down";
}

function EquityChart({ curve, initial }: { curve: BtPoint[]; initial: number }) {
  const geometry = useMemo(() => {
    if (curve.length < 2) return null;
    const width = 640;
    const height = 180;
    const pad = 10;
    const values = curve.map((point) => point.equity);
    const low = Math.min(...values, initial);
    const high = Math.max(...values, initial);
    const span = high - low || 1;
    const x = (index: number) => (index / (curve.length - 1)) * width;
    const y = (value: number) => height - pad - ((value - low) / span) * (height - pad * 2);
    const line = curve.map((point, index) => `${x(index).toFixed(1)},${y(point.equity).toFixed(1)}`).join(" ");
    const area = `0,${height} ${line} ${width},${height}`;
    return { width, height, line, area, baseY: y(initial), lastY: y(values[values.length - 1]) };
  }, [curve, initial]);

  if (!geometry) return <EmptyHint text="净值曲线需要至少两根 K 线" />;

  const up = curve[curve.length - 1].equity >= initial;

  return (
    <svg viewBox={`0 0 ${geometry.width} ${geometry.height}`} className="h-44 w-full">
      <polygon points={geometry.area} fill={up ? "rgba(255,92,92,0.10)" : "rgba(30,203,147,0.10)"} />
      <line
        x1="0"
        x2={geometry.width}
        y1={geometry.baseY}
        y2={geometry.baseY}
        stroke="#3a455c"
        strokeDasharray="4 4"
        strokeWidth="1"
      />
      <polyline
        points={geometry.line}
        fill="none"
        stroke={up ? "#ff5c5c" : "#1ecb93"}
        strokeWidth="1.5"
        strokeLinejoin="round"
      />
      <circle cx={geometry.width} cy={geometry.lastY} r="2.5" fill={up ? "#ff5c5c" : "#1ecb93"} />
    </svg>
  );
}

/** 内置 ETF 清单，按分组渲染成 optgroup。 */
function EtfSelect({ value, onChange }: { value: string; onChange: (code: string) => void }) {
  const groups = useMemo(() => {
    const map = new Map<string, typeof BACKTEST_ETFS>();
    for (const item of BACKTEST_ETFS) {
      const list = map.get(item.group) ?? [];
      list.push(item);
      map.set(item.group, list);
    }
    return Array.from(map.entries());
  }, []);

  const known = BACKTEST_ETFS.some((item) => item.code === value);

  return (
    <label className="flex flex-col gap-1">
      <span className="text-[11px] text-mute">ETF 清单</span>
      <select
        value={known ? value : ""}
        onChange={(event) => {
          if (event.target.value) onChange(event.target.value);
        }}
        className="w-full rounded-md bg-panel-2 px-2 py-1.5 text-sm ring-1 ring-line outline-none focus:ring-gold"
      >
        <option value="">{known ? "自定义代码" : "选择 ETF…"}</option>
        {groups.map(([group, items]) => (
          <optgroup key={group} label={group}>
            {items.map((item) => (
              <option key={item.code} value={item.code}>
                {item.name}（{item.code.slice(2)}）
              </option>
            ))}
          </optgroup>
        ))}
      </select>
    </label>
  );
}

export default function Backtest() {
  const [form, setForm] = useState<Form>(DEFAULT_FORM);
  const [query, setQuery] = useState<Form>(DEFAULT_FORM);
  const [data, setData] = useState<Payload | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [scanning, setScanning] = useState(false);
  const [scan, setScan] = useState<ScanRow[] | null>(null);

  const run = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams({
        code: query.code.trim(),
        capital: query.capital,
        years: query.years,
        entryPct: String(Number(query.entryPct) / 100),
        gridStep: String(Number(query.gridStep) / 100),
        gridBand: String(Number(query.gridBand) / 100),
        gridCellPct: String(Number(query.gridCellPct) / 100),
      });
      const response = await fetch(`/api/backtest?${params.toString()}`);
      const json = await response.json();
      if (!response.ok) throw new Error(json.error ?? `请求失败 ${response.status}`);
      setData(json as Payload);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setData(null);
    } finally {
      setLoading(false);
    }
  }, [query]);

  useEffect(() => {
    void run();
  }, [run]);

  const runScan = useCallback(async () => {
    setScanning(true);
    setError(null);
    try {
      const params = new URLSearchParams({
        scan: "1",
        capital: form.capital,
        years: form.years,
        entryPct: String(Number(form.entryPct) / 100),
        gridStep: String(Number(form.gridStep) / 100),
        gridBand: String(Number(form.gridBand) / 100),
        gridCellPct: String(Number(form.gridCellPct) / 100),
      });
      const response = await fetch(`/api/backtest?${params.toString()}`);
      const json = await response.json();
      if (!response.ok) throw new Error(json.error ?? `请求失败 ${response.status}`);
      setScan(json.items as ScanRow[]);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setScanning(false);
    }
  }, [form]);

  const pick = (code: string) => {
    const next = { ...form, code };
    setForm(next);
    setQuery(next);
  };

  const stats = data?.stats;
  const initial = Number(query.capital) || 500_000;

  const field = (key: keyof Form, label: string, hint?: string) => (
    <label className="flex flex-col gap-1">
      <span className="text-[11px] text-mute">{label}</span>
      <input
        value={form[key]}
        onChange={(event) => setForm((prev) => ({ ...prev, [key]: event.target.value }))}
        className="num w-full rounded-md bg-panel-2 px-2 py-1.5 text-sm ring-1 ring-line outline-none focus:ring-gold"
        placeholder={hint}
      />
    </label>
  );

  return (
    <div className="mx-auto flex max-w-6xl flex-col gap-4 p-4">
      <AppHeader />

      <section className="panel">
        <PanelTitle
          title="回测参数"
          extra={<span className="text-[11px] text-mute">日 K 前复权 · 收盘触发次日开盘成交</span>}
        />
        <div className="flex flex-wrap gap-1.5 px-3 pt-3">
          {FEATURED_ETFS.map((etf) => (
            <button
              key={etf.code}
              type="button"
              onClick={() => pick(etf.code)}
              className={`rounded-full px-3 py-1 text-[11px] ring-1 transition ${
                form.code === etf.code
                  ? "bg-gold text-bg ring-gold"
                  : "bg-panel-2 text-mute ring-line hover:text-ink"
              }`}
            >
              {etf.name}
            </button>
          ))}
        </div>
        <div className="grid grid-cols-2 gap-3 p-3 sm:grid-cols-3 lg:grid-cols-7">
          {field("code", "代码", "sh510300")}
          <EtfSelect value={form.code} onChange={pick} />
          {field("capital", "初始资金(元)")}
          {field("years", "回测年数")}
          {field("entryPct", "建仓比例(%)")}
          {field("gridStep", "网格间距(%)")}
          {field("gridBand", "网格上下限(%)")}
          {field("gridCellPct", "每格比例(%)")}
        </div>
        <div className="flex flex-wrap items-center gap-2 border-t border-line px-3 py-2">
          <button
            type="button"
            onClick={() => setQuery({ ...form })}
            disabled={loading}
            className="rounded-full bg-gold px-4 py-1.5 text-xs font-medium text-bg disabled:opacity-50"
          >
            {loading ? "回测中…" : "开始回测"}
          </button>
          <button
            type="button"
            onClick={runScan}
            disabled={scanning}
            className="rounded-full px-4 py-1.5 text-xs text-mute ring-1 ring-line disabled:opacity-50"
          >
            {scanning ? "扫描中…" : "扫一遍全部 ETF"}
          </button>
          {data ? (
            <span className="text-[11px] text-mute">
              {data.name !== data.code ? `${data.name} · ` : ""}
              {data.code} · {data.range.from} ~ {data.range.to} · {data.range.bars} 根日 K
              {data.etf ? " · ETF 费率（免印花税）" : " · 股票费率"}
            </span>
          ) : null}
          {error ? <span className="text-[11px] text-up">{error}</span> : null}
        </div>
      </section>

      {stats ? (
        <section className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-6">
          {[
            { label: "总收益", value: pct(stats.totalReturn), tone: stats.totalReturn },
            { label: "同期持有", value: pct(stats.buyHoldReturn), tone: stats.buyHoldReturn },
            { label: "年化", value: pct(stats.annualReturn), tone: stats.annualReturn },
            { label: "最大回撤", value: pct(stats.maxDrawdown), tone: stats.maxDrawdown },
            { label: "最终权益", value: formatPrice(stats.finalEquity, 0), tone: null },
            { label: "胜率", value: pct(stats.winRate, 1), tone: null },
            { label: "平均仓位", value: pct(stats.avgPositionPct, 1), tone: null },
            { label: "网格买入/卖出", value: `${stats.gridBuys} / ${stats.gridSells}`, tone: null },
            { label: "加仓次数", value: String(stats.adds), tone: null },
            { label: "站上三线平衡", value: String(stats.rebalances), tone: null },
            { label: "按档减仓", value: String(stats.cutsScale), tone: null },
            { label: "成交笔数", value: String(stats.trades), tone: null },
            { label: "累计费用", value: formatPrice(stats.feeTotal, 0), tone: null },
          ].map((item) => (
            <div key={item.label} className="panel px-3 py-2">
              <div className="text-[11px] text-mute">{item.label}</div>
              <div className={`num text-base ${item.tone == null ? "" : tone(item.tone)}`}>{item.value}</div>
            </div>
          ))}
        </section>
      ) : null}

      {data ? (
        <>
          <section className="panel">
            <PanelTitle
              title="净值曲线"
              extra={<span className="text-[11px] text-mute">虚线为初始资金 {formatPrice(initial, 0)}</span>}
            />
            <div className="px-2 py-3">
              <EquityChart curve={data.curve} initial={initial} />
            </div>
          </section>

          <section className="panel">
            <PanelTitle
              title="交易明细"
              extra={
                <span className="text-[11px] text-mute">
                  最近 {Math.min(data.trades.length, 80)} 笔 / 共 {data.trades.length} 笔
                </span>
              }
            />
            {data.trades.length ? (
              <div className="scroll-thin max-h-96 overflow-auto">
                <table className="w-full text-xs">
                  <thead className="sticky top-0 bg-panel text-mute">
                    <tr>
                      <th className="px-3 py-2 text-left font-normal">日期</th>
                      <th className="px-3 py-2 text-left font-normal">方向</th>
                      <th className="px-3 py-2 text-left font-normal">原因</th>
                      <th className="px-3 py-2 text-right font-normal">价格</th>
                      <th className="px-3 py-2 text-right font-normal">份额</th>
                      <th className="px-3 py-2 text-right font-normal">仓位</th>
                      <th className="px-3 py-2 text-right font-normal">已实现盈亏</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.trades.slice(-80).map((trade, index) => (
                      <tr key={`${trade.time}-${trade.reason}-${index}`} className="border-t border-line/60">
                        <td className="num px-3 py-1.5 text-mute">{trade.time}</td>
                        <td className={`px-3 py-1.5 ${trade.side === "buy" ? "text-up" : "text-down"}`}>
                          {trade.side === "buy" ? "买入" : "卖出"}
                        </td>
                        <td className="px-3 py-1.5">{trade.reason}</td>
                        <td className="num px-3 py-1.5 text-right">{formatPrice(trade.price)}</td>
                        <td className="num px-3 py-1.5 text-right">{trade.shares}</td>
                        <td className="num px-3 py-1.5 text-right text-mute">{pct(trade.positionPct, 1)}</td>
                        <td
                          className={`num px-3 py-1.5 text-right ${
                            trade.pnl == null ? "text-mute" : tone(trade.pnl)
                          }`}
                        >
                          {trade.pnl == null ? "--" : formatPrice(trade.pnl, 0)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <EmptyHint text="区间内没有触发建仓：需要收盘同时低于 MA60/120/250 后再首次上穿 MA5" />
            )}
          </section>

          {data.warnings.length ? (
            <div className="panel px-3 py-2 text-[11px] text-mute">
              {data.warnings.map((warning) => (
                <div key={warning}>· {warning}</div>
              ))}
            </div>
          ) : null}
        </>
      ) : null}

      {scan ? (
        <section className="panel">
          <PanelTitle
            title="ETF 横向对比"
            extra={<span className="text-[11px] text-mute">同一套参数跑全部标的，按总收益排序 · 点行切换</span>}
          />
          <div className="scroll-thin max-h-[28rem] overflow-auto">
            <table className="w-full text-xs">
              <thead className="sticky top-0 bg-panel text-mute">
                <tr>
                  <th className="px-3 py-2 text-left font-normal">标的</th>
                  <th className="px-3 py-2 text-left font-normal">区间</th>
                  <th className="px-3 py-2 text-right font-normal">总收益</th>
                  <th className="px-3 py-2 text-right font-normal">同期持有</th>
                  <th className="px-3 py-2 text-right font-normal">年化</th>
                  <th className="px-3 py-2 text-right font-normal">最大回撤</th>
                  <th className="px-3 py-2 text-right font-normal">网格</th>
                  <th className="px-3 py-2 text-right font-normal">加仓</th>
                  <th className="px-3 py-2 text-right font-normal">平衡/减档</th>
                  <th className="px-3 py-2 text-right font-normal">成交</th>
                  <th className="px-3 py-2 text-right font-normal">最大仓位</th>
                </tr>
              </thead>
              <tbody>
                {scan.map((row) => (
                  <tr
                    key={row.code}
                    onClick={() => pick(row.code)}
                    title={row.note}
                    className={`cursor-pointer border-t border-line/60 hover:bg-panel-2 ${
                      row.code === data?.code ? "bg-panel-2" : ""
                    }`}
                  >
                    <td className="px-3 py-1.5">
                      <span className="text-ink">{row.name}</span>
                      <span className="num ml-1 text-mute">{row.code.slice(2)}</span>
                    </td>
                    <td className="num px-3 py-1.5 text-[11px] text-mute">
                      {row.stats ? `${row.from.slice(2)}~${row.to.slice(2)}` : "--"}
                    </td>
                    {row.stats ? (
                      <>
                        <td className={`num px-3 py-1.5 text-right ${tone(row.stats.totalReturn)}`}>
                          {pct(row.stats.totalReturn, 1)}
                        </td>
                        <td className="num px-3 py-1.5 text-right text-mute">
                          {pct(row.stats.buyHoldReturn, 1)}
                        </td>
                        <td className={`num px-3 py-1.5 text-right ${tone(row.stats.annualReturn)}`}>
                          {pct(row.stats.annualReturn, 1)}
                        </td>
                        <td className="num px-3 py-1.5 text-right text-down">
                          {pct(row.stats.maxDrawdown, 1)}
                        </td>
                        <td className="num px-3 py-1.5 text-right text-mute">
                          {row.stats.gridBuys}/{row.stats.gridSells}
                        </td>
                        <td className="num px-3 py-1.5 text-right text-mute">{row.stats.adds}</td>
                        <td className="num px-3 py-1.5 text-right text-mute">
                          {row.stats.rebalances}/{row.stats.cutsScale}
                        </td>
                        <td className="num px-3 py-1.5 text-right text-mute">{row.stats.trades}</td>
                        <td className="num px-3 py-1.5 text-right text-mute">
                          {pct(row.stats.maxPositionPct, 0)}
                        </td>
                      </>
                    ) : (
                      <td colSpan={9} className="px-3 py-1.5 text-[11px] text-up">
                        {row.error ?? "无数据"}
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {scan.some((row) => row.source === "tencent-recent") ? (
            <div className="border-t border-line px-3 py-2 text-[11px] text-mute">
              部分标的只取到最近 640 根日 K（长历史数据源被限流），这些行的区间明显偏短，结论仅供参考。
            </div>
          ) : null}
        </section>
      ) : null}

      <p className="text-[11px] leading-relaxed text-mute">
        规则：三线（MA60/120/250）之下首次上穿 MA5 建仓，仓位补到总权益的 30%；±10% 区间内 2% 一格、每格 2% 权益网格做 T；
        跌破 −10% 停网格、反弹回 −8% 重启；跌 20%/30% 各加一次、每次买入 5% 权益市值，最多两次；
        涨 10% 卖出现有持仓市值的 5%（与网格第 5 格合并），持仓市值不低于总权益的 10%；
        收盘同时站上三条均线时把仓位平衡回 30%（低于则补、高于则减，只在首次站上那天做一次）。
        信号收盘产生、次日开盘成交，含双边滑点与费用。
        ETF 按佣金万 2.5 双边计费、免印花税与过户费；跨境与黄金 ETF 实际可 T+0，日线回测不体现。
        回测结果不代表未来收益。
      </p>
    </div>
  );
}
