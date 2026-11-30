import { isEtf, toTencentCode } from "../codes";
import { BACKTEST_ETFS, FEATURED_ETFS, etfName } from "./etfs";
import { mergeBars, shiftDate } from "./bars";
import type { BtBar } from "./gridMa";

function ok(condition: boolean, message: string): void {
  if (!condition) {
    console.error(`✗ ${message}`);
    process.exitCode = 1;
    return;
  }
  console.log(`✓ ${message}`);
}

const bar = (time: string, close: number): BtBar => ({ time, open: close, high: close, low: close, close });

// 1. 日期位移跨月、跨年、闰年
ok(shiftDate("2024-03-01", -1) === "2024-02-29", "跨闰年回退一天");
ok(shiftDate("2024-01-01", -1) === "2023-12-31", "跨年回退一天");
ok(shiftDate("2024-12-31", 1) === "2025-01-01", "跨年前进一天");

// 2. 合并去重并升序
{
  const merged = mergeBars(
    [bar("2024-01-03", 3), bar("2024-01-05", 5)],
    [bar("2024-01-05", 6), bar("2024-01-02", 2)],
  );
  ok(merged.length === 3, `合并后 3 根，实际 ${merged.length}`);
  ok(
    merged.map((item) => item.time).join(",") === "2024-01-02,2024-01-03,2024-01-05",
    "合并结果按日期升序",
  );
  ok(merged[2].close === 6, "重复日期取后抓到的值");
}

// 3. 清单完整性
{
  const codes = BACKTEST_ETFS.map((item) => item.code);
  ok(new Set(codes).size === codes.length, `ETF 清单无重复代码，共 ${codes.length} 只`);
  ok(
    codes.every((code) => /^(sh|sz)\d{6}$/.test(code)),
    "所有代码都是 sh/sz + 6 位数字",
  );
  ok(
    codes.every((code) => isEtf(toTencentCode(code))),
    "所有代码都被 isEtf 识别为 ETF（否则会按股票费率回测）",
  );
  ok(FEATURED_ETFS.length >= 4, `首页固定入口至少 4 只，实际 ${FEATURED_ETFS.length}`);
  ok(etfName("sh510300") === "沪深300ETF", "代码能反查名称");
  ok(etfName("sh999999") === "sh999999", "未知代码回退为原始代码");
}
