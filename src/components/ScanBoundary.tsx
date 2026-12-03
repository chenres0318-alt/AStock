"use client";

import { Component, type ReactNode } from "react";

/**
 * 选股页的兜底边界。
 *
 * 扫描过程中结果会一轮轮替换，某些行的数据形状异常（或开发模式下 HMR 换掉了 chunk）时，
 * React 会直接把整页替换成 "Application error"，看起来就像网页崩了。
 * 这里把异常收在本地区域，显示一句可重试的提示，页面其他部分照常可用。
 */
export default class ScanBoundary extends Component<
  { children: ReactNode },
  { failed: boolean }
> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: unknown) {
    console.error("[screener] 渲染失败，已拦下", error);
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div className="panel flex flex-col items-start gap-2 px-4 py-6 text-sm">
        <div className="text-ink">这一屏渲染出错了，已经拦下，没让整页崩掉。</div>
        <div className="text-xs text-mute">重新加载会重新开始扫描。</div>
        <button
          type="button"
          className="rounded-full bg-gold px-3 py-1 text-xs text-bg"
          onClick={() => window.location.reload()}
        >
          重新加载
        </button>
      </div>
    );
  }
}
