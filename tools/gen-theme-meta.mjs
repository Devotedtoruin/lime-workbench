// Vite 只调用内存中的生成与校验函数。显式运行 npm run gen:meta 才会重写源码入口；
// 产物与离线清单必须一起构建，不能事后单独改写 dist/index.html。
import { readFileSync, writeFileSync } from 'node:fs';
import { createHash, randomBytes } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { THEME_COLORS } from '../js/theme.js';

const MARK = '<!-- lime:csp -->';
export const sha256 = bytes => `sha256-${createHash('sha256').update(bytes).digest('base64')}`;

/** 内联引导脚本：首帧前定主题，避免浅色闪白；并把 nonce 交给运行期样式节点。 */
export const bootScript = nonce => `!function(){try{var m=${JSON.stringify(THEME_COLORS)},t=localStorage.getItem('lime-appearance-v2'),v=t?JSON.parse(t).theme:'system',d=v==='dark'||(v==='system'&&matchMedia('(prefers-color-scheme:dark)').matches),a=document.querySelectorAll('meta[name="theme-color"]');for(var i=0;i<a.length;i++)a[i].content=m[d?'dark':'light'];window.__limeCspNonce=${JSON.stringify(nonce)};var s=document.createElement('style');s.setAttribute('nonce',${JSON.stringify(nonce)});s.textContent='html{color-scheme:'+(d?'dark':'light')+'}';document.head.appendChild(s)}catch(e){}}();`;

export function cspFor(scriptContent, nonce) {
  return [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' '${sha256(scriptContent)}'`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "media-src 'self' data: blob:",
    "font-src 'self' data: blob:",
    // 只允许 HTTPS 与本地回环：自定义本地模型地址需要 localhost，其余一律不出站。
    // 注意 http://[::1]:* 不是合法 CSP source（浏览器会丢弃并报错），回环 IPv6 改用 https/本机
    // 域名之外的写法没有必要；IPv6 用户填 https://[::1] 走 https: 一项即可。
    "connect-src 'self' https: http://localhost:* http://127.0.0.1:*",
    "worker-src 'self'",
    "manifest-src 'self'",
    "object-src 'none'",
    "frame-src 'none'",
    "base-uri 'self'",
    "form-action 'none'"
    // frame-ancestors 只能在 HTTP 头里生效，写在 <meta> 里会被浏览器忽略；
    // 静态托管无法下发响应头，如需防嵌套请在反向代理 / Pages 前置层加 X-Frame-Options。
  ].join('; ');
}

export function renderThemeMeta(html) {
  const nonce = randomBytes(16).toString('base64url');
  const script = bootScript(nonce);
  const csp = `<meta http-equiv="Content-Security-Policy" content="${cspFor(script, nonce)}">`;
  const boot = `<script data-lime-boot nonce="${nonce}">${script}</script>`;
  const parts = html.split(MARK);
  if (parts.length !== 3) throw new Error(`index.html: 需要一对 ${MARK} 标记`);
  return `${parts[0]}${MARK}\n${csp}\n${boot}\n${MARK}${parts[2]}`;
}

export function verifyThemeMeta(html, { template = false } = {}) {
  const policies = [...html.matchAll(/<meta http-equiv="Content-Security-Policy" content="([^"]+)">/g)];
  const boots = [...html.matchAll(/<script data-lime-boot nonce="([\w-]+)">([\s\S]*?)<\/script>/g)];
  if (policies.length !== 1 || boots.length !== 1) throw new Error('需要唯一的 CSP 与主题引导脚本');
  const [, nonce, script] = boots[0];
  const policy = policies[0];
  if (script !== bootScript(nonce) || !policy[1].includes(`'nonce-${nonce}'`)) {
    throw new Error('主题引导脚本或 CSP nonce 不一致');
  }
  for (const color of Object.values(THEME_COLORS)) {
    if (!html.includes(`content="${color}"`)) throw new Error(`缺少主题色 ${color}`);
  }
  // 源码中的旧标记块会在构建时整块替换；最终产物必须先声明策略，再执行引导。
  if (!template && (policy.index > html.indexOf('<script') || boots[0].index > html.indexOf('</head>') ||
      policy[1] !== cspFor(script, nonce))) {
    throw new Error('CSP 位置、策略或引导脚本哈希不一致');
  }
}

function main() {
  const source = readFileSync('index.html', 'utf8');
  if (process.argv.includes('--check')) {
    verifyThemeMeta(source, { template: true });
    verifyThemeMeta(readFileSync('dist/index.html', 'utf8'));
    console.log('CSP 与主题色元数据一致');
    return;
  }
  const next = renderThemeMeta(source);
  verifyThemeMeta(next);
  writeFileSync('index.html', next);
  console.log('已更新源码 index.html；请重新构建以同步离线清单');
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) main();
