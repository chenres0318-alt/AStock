/**
 * 自检脚本用的模块解析钩子。
 *
 * src/lib 里跨模块导入按 Next 的习惯不写扩展名，Node 原生 ESM 解析不了。
 * 这里只在默认解析失败时补 .ts / .tsx / index.ts，业务代码不用为了跑自检改成带扩展名。
 */
const SUFFIXES = [".ts", ".tsx", "/index.ts"];

export async function resolve(specifier, context, nextResolve) {
  try {
    return await nextResolve(specifier, context);
  } catch (error) {
    if (!specifier.startsWith(".") || /\.[cm]?[jt]sx?$/.test(specifier)) throw error;
    for (const suffix of SUFFIXES) {
      try {
        return await nextResolve(`${specifier}${suffix}`, context);
      } catch {
        // 换下一个后缀
      }
    }
    throw error;
  }
}
