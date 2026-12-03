import ScanBoundary from "@/components/ScanBoundary";
import Screener from "@/components/Screener";
import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "选股 · AStock 看盘",
  description:
    "不看板块红框，股价站上MA5。按 MA5 上叉 MA10 不超过 2 天、当天收盘站上 MA5 选股，MA10 在 MA60 上方记多头回踩、下方记空头反抽",
};

export default function ScreenerPage() {
  return (
    <ScanBoundary>
      <Screener />
    </ScanBoundary>
  );
}
