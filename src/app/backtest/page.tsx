import Backtest from "@/components/Backtest";
import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "回测 · AStock 看盘",
  description:
    "均线 + 网格策略回测：三线（MA60/120/250）之下首次上穿 MA5 建仓，±10% 区间 2% 一格网格做 T，跌破停网反弹重启，分批加仓与减仓",
};

export default function BacktestPage() {
  return <Backtest />;
}
