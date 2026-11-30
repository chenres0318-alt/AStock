/**
 * 均线与价格比较的唯一实现。
 *
 * 之前 maAt / emaSeries 在 8 个文件各写一份，"站上均线"同时存在 `>=` 与 `>` 两套写法，
 * 改一条口径要同步多处。这里把原语集中到一处，业务模块只 import：
 * - priceOnMa / closeOnMa：四舍五入到分后 `>=`，容忍浮点误差（选股、板块均线用）
 * - aboveMa：严格 `>`（板块红框的日线 MA4 起点用）
 * - belowMa：严格 `<`（跌破判定用）
 */

/** 简单移动平均。index 不足 period-1 或越界返回 null。 */
export function maAt(values: number[], period: number, index: number): number | null {
  if (index < period - 1 || index >= values.length) return null;
  let sum = 0;
  for (let i = index - period + 1; i <= index; i += 1) sum += values[i];
  return sum / period;
}

/** EMA，前 period 根用算术平均做种子。下标与入参对齐，前期为 null。 */
export function emaSeries(values: number[], period: number): Array<number | null> {
  const out: Array<number | null> = Array(values.length).fill(null);
  if (values.length < period) return out;
  const k = 2 / (period + 1);
  let sum = 0;
  for (let i = 0; i < period; i += 1) sum += values[i];
  let prev = sum / period;
  out[period - 1] = prev;
  for (let i = period; i < values.length; i += 1) {
    prev = values[i] * k + prev * (1 - k);
    out[i] = prev;
  }
  return out;
}

/** 价格站上均线：两边都四舍五入到分再比，避免 22.549999 与 22.55 的假跌破。选股、龙头名单用。 */
export function priceOnMa(spot: number, ma: number | null): boolean {
  if (ma == null || !(ma > 0) || !Number.isFinite(spot) || !(spot > 0)) return false;
  return Math.round(spot * 100) >= Math.round(ma * 100);
}

/** 收盘站上均线，不做四舍五入。板块红框的均线站上判定用。 */
export function closeOnMa(values: number[], period: number, index: number, spot = values[index]): boolean {
  const ma = maAt(values, period, index);
  return ma != null && ma > 0 && spot >= ma;
}

/** 收盘严格高于均线。均线还没成型时不算站上。 */
export function aboveMa(values: number[], period: number, index: number, spot = values[index]): boolean {
  const ma = maAt(values, period, index);
  return ma != null && ma > 0 && spot > ma;
}

/** 收盘严格低于均线。均线还没成型时不算跌破。 */
export function belowMa(values: number[], period: number, index: number, spot = values[index]): boolean {
  const ma = maAt(values, period, index);
  return ma != null && ma > 0 && spot < ma;
}

/** 均线当日高于前一日，即拐头向上。 */
export function maRising(values: number[], period: number, index: number): boolean {
  const cur = maAt(values, period, index);
  const prev = maAt(values, period, index - 1);
  return cur != null && prev != null && cur > prev;
}
