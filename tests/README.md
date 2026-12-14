# 离线回归测试

测试使用 Node.js 的内置测试运行器和锁定版本的 `playwright-core`。浏览器以临时配置运行，禁止测试上下文联网。在本地拦截脚本匹配地址并返回 `mock.html`，用内存中的模拟函数响应 `GM_xmlhttpRequest`。不连接真实站点或答题桥，不需要登录，不提交真实回答。

## 运行

需要 Node.js 20 或更高版本、npm，以及已安装的 Chrome 或兼容 Chromium。首次安装测试依赖需要访问 npm 仓库或已有的本地缓存。进入项目根目录执行以下命令。

```sh
npm ci --ignore-scripts
npm test
```

默认使用系统 Chrome。通过 `CHROME_PATH` 指定浏览器可执行文件可切换 Chromium。Windows 如已安装 OCS Desktop 且具有下列目录结构，可以在 PowerShell 中运行以下命令，仅对当前会话生效。

```powershell
$env:CHROME_PATH = Join-Path $env:APPDATA 'OCS Desktop\bin\chrome\chrome\chrome.exe'
Test-Path -LiteralPath $env:CHROME_PATH
npm test
```

若 `Test-Path` 返回 `False`，请改用实际浏览器可执行文件位置。无需传入个人浏览器配置目录。仅检查脚本语法可用 `npm run check`。

## 主要断言

- 默认试填不点击发布，题面去掉计数栏，草稿不被覆盖，手动提交后记录结果。
- 原生 `window.open` 多标签页协作，支持延迟开页。其他标签不得抢占任务，列表和详情页均可停止。
- 提交前中止、提交后停止、关页、切换列表和两个任务同时启动时，不重复点击或继续下一题。
- 只认可新出现的成功提示。旧提示、弹窗关闭、异常提示和“未发布成功”不能计为成功。
- 确认记录及待核对状态在刷新后仍生效。相同题名不同题号、不同课程相同题号、旧版记录和单题解除分别检查。
- 健康检查、端口范围、口令传递及错误处理均在本机模拟。出现空值、占位答案、网络异常或无效响应时不提交。

测试不会修改脚本的站点匹配规则。它不覆盖实际站点改版、真实账号状态、真实扩展权限、模型效果及平台审核。
