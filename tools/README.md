# 开发工具

使用 Node.js 22.12+；`seed-probe.mjs` 与 `mobile-probe.mjs` 通过 CDP 驱动本机已安装的 Edge / Chrome。

## 常用命令

```bash
npm test        # Node Test Runner
npm run build   # Vite 生产构建，输出 dist/
npm start       # 开发服务 http://127.0.0.1:3000/
```

## 浏览器探测

### 生产版离线回归

在仓库根目录运行，无需启动开发服务。默认使用 Windows 版 Edge；也可以在 PowerShell 中先设置 `$env:EDGE` 为本机 Chrome 或其他 Chromium 浏览器的可执行文件路径。

```powershell
npm run build
node tools/workbench-smoke.mjs
```

脚本使用独立临时浏览器配置和随机本机端口。首次打开首页时应用默认职业视图，不导入网站；检查 Service Worker 已缓存页面脚本、样式和代表性图标后，停止静态服务并模拟断网，整个过程禁用 HTTP 缓存。随后逐页检查全部 14 个页面（含项目、网址、笔记和工具箱）能否离线加载，并验证职业选择保留、移动端横向溢出、80/81/240 行列表、键盘操作和焦点恢复。结束后清理临时配置，不接触日常浏览器记录。

### 开发版截图

先启动 `npm start`，再运行：

```bash
# 390px 视口横向溢出检查 + 截图
node tools/mobile-probe.mjs "http://127.0.0.1:3000/?page=home"

# 写入示例数据并截取多个页面
PREFIX=desktop WIDTH=1440 HEIGHT=1000 node tools/seed-probe.mjs "home,todo,ledger,calendar,me"
PREFIX=mobile  WIDTH=390  HEIGHT=900  PORT=9336 node tools/seed-probe.mjs "home,me"
```

| 工具 | 用途 |
|---|---|
| `mobile-probe.mjs` | 模拟 390px 视口检查横向溢出并截图 |
| `seed-probe.mjs` | 写入示例数据后逐页截图；使用独立临时 profile，不接触真实记录 |
| `check-native.mjs` | 只读检查 Tauri 配置（版本一致性、CSP、图标、构建钩子） |

截图仅用于本机目视核对。临时 profile 位于系统临时目录。
