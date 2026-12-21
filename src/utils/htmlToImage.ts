/** 懒加载 html-to-image：仅题目排版渲染时需要，不进启动主包 */
let pending: Promise<typeof import('html-to-image')> | null = null

export function loadHtmlToImage(): Promise<typeof import('html-to-image')> {
  if (!pending) pending = import('html-to-image')
  return pending
}
