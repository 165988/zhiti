/**
 * 从 katex 官方 CSS 生成仅含 woff2 字体的版本（WebView2 只用到 woff2）。
 * 去掉 ttf/woff 副本后，安装包少打包约 700KB 字体。
 * 升级 katex 后运行：node scripts/katex-woff2-css.mjs
 */
import { readFileSync, writeFileSync } from 'node:fs'

const source = readFileSync('node_modules/katex/dist/katex.min.css', 'utf8')
const out = source
  .replace(/,url\(fonts\/[^)]+\.(?:woff|ttf)\) format\("(?:woff|truetype)"\)/g, '')
  .replace(/url\(fonts\//g, 'url(../../node_modules/katex/dist/fonts/')

const header =
  '/* Generated from katex/dist/katex.min.css (MIT), woff2-only. Regenerate: node scripts/katex-woff2-css.mjs */\n'
writeFileSync('src/assets/katex.woff2.min.css', header + out)
console.log('written src/assets/katex.woff2.min.css', out.length, 'chars')
