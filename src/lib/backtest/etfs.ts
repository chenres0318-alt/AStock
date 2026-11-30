/**
 * 回测可选的场内 ETF 清单。
 *
 * 只做指数/商品类 ETF：这类标的不会退市、没有个股黑天鹅，均线 + 网格的规则才有可比性。
 * 名称取常见简称，代码是交易所原始代码（sh/sz 前缀），全部经腾讯日 K 接口验证可取。
 */

export type BacktestEtf = {
  code: string;
  name: string;
  /** 分组，用于页面上分组展示 */
  group: "宽基" | "跨境" | "商品" | "行业";
  /** 用户最常看的一批，页面直接给按钮 */
  featured?: boolean;
  /** 备注，说明这个标的的规则适配性 */
  note?: string;
};

export const BACKTEST_ETFS: BacktestEtf[] = [
  { code: "sh510300", name: "沪深300ETF", group: "宽基", featured: true, note: "核心宽基，波动适中" },
  { code: "sh510500", name: "中证500ETF", group: "宽基", featured: true, note: "中盘，弹性大于沪深300" },
  { code: "sz159915", name: "创业板ETF", group: "宽基", featured: true, note: "高波动，网格触发频繁" },
  { code: "sh588000", name: "科创50ETF", group: "宽基", featured: true, note: "高波动，趋势性强" },
  { code: "sh510050", name: "上证50ETF", group: "宽基", note: "大盘价值，波动最低" },
  { code: "sh512100", name: "中证1000ETF", group: "宽基", note: "小盘，回撤深" },
  { code: "sh563300", name: "中证2000ETF", group: "宽基", note: "2023 年上市，历史短" },
  { code: "sh510880", name: "红利ETF", group: "宽基", note: "红利低波，长期向上" },
  { code: "sh513100", name: "纳指ETF", group: "跨境", featured: true, note: "美股科技，T+0 有溢价" },
  { code: "sh513500", name: "标普500ETF", group: "跨境", note: "美股宽基，T+0 有溢价" },
  { code: "sh513130", name: "恒生科技ETF", group: "跨境", note: "港股科技，波动极大" },
  { code: "sh513050", name: "中概互联网ETF", group: "跨境", note: "长期下跌后修复" },
  { code: "sh518880", name: "黄金ETF", group: "商品", featured: true, note: "与股市低相关，T+0" },
  { code: "sz159980", name: "有色期货ETF", group: "商品", note: "商品期货，T+0" },
  { code: "sh512880", name: "证券ETF", group: "行业", note: "高弹性，牛市旗手" },
  { code: "sh512480", name: "半导体ETF", group: "行业", note: "波动极大" },
  { code: "sh512690", name: "酒ETF", group: "行业", note: "长周期下行" },
  { code: "sh515790", name: "光伏ETF", group: "行业", note: "深度回撤" },
  { code: "sz159992", name: "创新药ETF", group: "行业", note: "医药主题" },
  { code: "sh512660", name: "军工ETF", group: "行业", note: "事件驱动" },
  { code: "sh516160", name: "新能源ETF", group: "行业", note: "2021 年后长期调整" },
];

export const FEATURED_ETFS = BACKTEST_ETFS.filter((item) => item.featured);

export function etfName(code: string): string {
  return BACKTEST_ETFS.find((item) => item.code === code)?.name ?? code;
}
