# scripts 目录说明

本目录存放 DSH Forge 的开发、构建、发行和集成验收脚本。命令默认从项目根目录执行；PowerShell 脚本使用 `.\scripts\xxx.ps1`，Node 脚本使用 `node scripts/xxx.mjs`。

> 日常开发优先使用 `dev-windows.ps1`，源码检查优先使用 `verify-quality.mjs`，已有 EXE 的发行组包优先使用 `package-portable.ps1`。其余脚本多数依赖完整的本地发行运行时或仅供内部调用，不建议在不清楚输入目录时直接运行。

## 快速索引

| 脚本 | 类型 | 用途 |
|---|---|---|
| `dev-windows.ps1` | 日常入口 | 配置便携开发环境，启动或复用 Vite，再运行 Tauri 开发进程 |
| `build-windows.ps1` | 日常入口 | 执行测试、前端构建和 Windows Tauri release 构建，可继续生成发行候选包 |
| `package-portable.ps1` | 日常入口 | 使用已有 EXE 和运行时生成独立 layout-v2 候选目录，可选生成 ZIP |
| `migrate-layout-v2.mjs` | 迁移入口 | 将停止写入的 layout-v1 实例复制、校验并切换到三根 layout-v2，保留完整回滚目录 |
| `verify-quality.mjs` | 日常入口 | 运行 TypeScript 检查和全部 Node 测试，可选执行不落盘的前端构建 |
| `prepare-pnpm.mjs` | 工具准备 | 查找、校验或准备固定版本 pnpm 11.25.0 |
| `resolve-test-python.mjs` | 环境检查 | 查找能正常导入 PyYAML 的 Python，供构建和测试使用 |
| `build-layout.mjs` | 内部模块 | 统一解析源码、构建、发行、缓存、工具和证据目录 |
| `package-layout-v2.mjs` | 内部实现 | 校验发行输入并生成全新的 layout-v2 目录；由打包脚本调用 |
| `desktop-test-host.mjs` | 测试夹具 | 启动本地 HTTP/SSE 模型夹具，供桌面端到端测试使用 |
| `engine-integration.mjs` | 集成验收 | 启动隔离的官方 Harness，验证认证、WebSocket、会话和 RPC 协议 |
| `engine-local-model.mjs` | 集成验收 | 用本地确定性 SSE 模型验证 Harness 流式响应、去重和取消行为 |
| `extensions-integration.mjs` | 集成验收 | 在隔离目录验证官方运行时的扩展/技能目录发现和刷新行为 |
| `runtime-validation.mjs` | 集成验收 | 汇总原生模块、托管进程、ConPTY、Moli 表单、CDP 和截图测试 |
| `runtime-native.mjs` | 内部测试 | 执行原生依赖、Harness 托管子进程和 ConPTY 检查；由运行时验收脚本拉起 |
| `verify-factory-official.mjs` | 专项验收 | 用官方公开包 API 验证出厂报告插件、Skill 和可选离线安装流程 |
| `factory-evidence.mjs` | 批次留证 | 为 F48/B07 出厂预设批次生成快照、哈希和自有差异，不是通用工具 |

## 日常入口

### `dev-windows.ps1`

设置 Node、Rust、Cargo 缓存、临时目录和 `DSH_FORGE_ROOT`，缺少前端依赖时执行 `npm ci`；随后复用或启动 `127.0.0.1:1420` 的 Vite 服务，并运行 `tauri dev`。脚本退出时只关闭本次自行启动的 Vite 进程。

```powershell
.\scripts\dev-windows.ps1
.\scripts\dev-windows.ps1 -CheckOnly
.\scripts\dev-windows.ps1 -PortableRoot '<隔离测试目录>'
```

主要参数：`-BuildRoot`、`-PortableRoot`、`-NodeDirectory`、`-RustDirectory`、`-CheckOnly`。默认 `PortableRoot` 是构建工程的 `debug`，与正式 `release` 的数据和运行时隔离；首次启动前应先按根目录 `README.md` 或 `命令执行.txt` 准备完整调试实例。

### `build-windows.ps1`

先检查release占用、锁和未完成暂存，再检查工具并执行Node测试、Rust release测试、React构建和 `tauri build --no-bundle`。裸命令更新固定release；`-Package`另外生成构建工程根目录 `DSH-Forge-portable-<时间戳>.zip`，`-ArchivePath`可指定新的ZIP位置。打包每10秒输出当前阶段和耗时，校验显示计数。

```powershell
.\scripts\build-windows.ps1 -CheckOnly
.\scripts\build-windows.ps1
.\scripts\build-windows.ps1 -Package
```

主要参数：`-BuildRoot`、`-NodeDirectory`、`-RustDirectory`、`-SkipTests`、`-Package`、`-BuildOnly`、`-RuntimeSource`、`-SdkSource`、`-PnpmSource`、`-PackageDestination`、`-ArchivePath`、`-CheckOnly`。

该脚本会编译原生程序并写入构建缓存；仅做源码验证时不要运行它。

SDK构建源默认是源码工程`integrations/message-mcp`，编译前检查锁文件、SDK版本与生产依赖闭包。缺失时按提示运行`npm ci --ignore-scripts --prefix ./integrations/message-mcp`；SdkSource只覆盖构建源码，不是指定发行包的runtime.mjs目录。

### `package-portable.ps1`

打包现有 layout-v2 感知 EXE，不重新编译。脚本先调用 `package-layout-v2.mjs` 校验 EXE 回执、官方引擎、Node、Moli、WebView2、VC Runtime、MCP SDK、pnpm 和许可证，再生成一个全新的候选目录。`-ArchivePath` 会额外生成 ZIP 及 `<zip>.manifest.json`。

```powershell
.\scripts\package-portable.ps1 -CheckOnly
.\scripts\package-portable.ps1
.\scripts\package-portable.ps1 -Executable '<已有 EXE>' -ArchivePath '<新的 ZIP 路径>'
```

主要参数：`-BuildRoot`、`-Executable`、`-Destination`、`-RuntimeSource`、`-SdkSource`、`-PnpmSource`、`-NodeExecutable`、`-ArchivePath`、`-CheckOnly`。

默认经发布器更新固定release，仅替换程序资产并保留data/work；运行中拒绝更新，不杀用户进程。显式指定其他Destination时必须是全新目录且在运行时源目录之外。失败保留回退日志或partial现场，重新打包前须检查，不可直接删除锁绕过。已有EXE可单独打包，不必重复编译。

### `migrate-layout-v2.mjs`

把已有 layout-v1 正式实例迁移到已生成且实例数据为空的 layout-v2 候选目录。默认只预检并输出分类、文件数和容量；`--execute` 才复制，`--activate` 才执行最终目录切换。SQLite 主库通过 Python 标准库 `sqlite3.backup()` 合并 WAL，并执行 `integrity_check`；普通文件逐个做 SHA-256 源目标校验，未知临时资料只归档、不作为活动锁恢复。

```powershell
node scripts/migrate-layout-v2.mjs --source '<旧 release>' --candidate '<v2 候选>' --python '<python.exe>'
node scripts/migrate-layout-v2.mjs --source '<旧 release>' --candidate '<v2 候选>' --python '<python.exe>' --execute
node scripts/migrate-layout-v2.mjs --source '<旧 release>' --candidate '<v2 候选>' --python '<python.exe>' --execute --activate
node scripts/migrate-layout-v2.mjs --source '<旧 release>' --candidate '<已验证候选>' --ledger '<迁移账本>' --activate-verified
```

迁移和激活前都会检查源实例及候选目录下的运行进程。`--activate-verified` 用于复制验证已完成但目录切换被 Windows 占用阻止的情况，会重新校验源、候选和 SQLite 摘要，不跳过验证。激活后旧目录保留为 `release-v1-backup-<时间>`；迁移账本位于新实例 `data/backups/layout-v1-*/migration-ledger.json`。不应手工复制 SQLite 主文件、删除 WAL，或在程序/引擎/浏览器运行时执行迁移。

### `verify-quality.mjs`

源码级质量门禁：执行 `tsc --noEmit` 和 `tests/*.test.ts`，并检查验证期间源码是否发生变化。`--bundle` 会增加一次 `write: false` 的 Vite 内存构建，不写 `dist`，但脚本会在设计工程的 `分析/证据/质量回归-<时间>` 下写日志和结果。

```powershell
node scripts/verify-quality.mjs
node scripts/verify-quality.mjs --bundle
```

它不会启动 Harness、编译 Tauri/Cargo、读取用户数据或生成发行包。

## 环境与打包内部模块

### `build-layout.mjs`

导出各脚本共用的路径：`workspaceRoot`、`buildRoot`、`releaseRoot`、`cacheRoot`、`toolsRoot`、`evidenceRoot` 和固定 Node 路径。可用 `DSH_FORGE_BUILD_ROOT`、`DSH_FORGE_RELEASE_ROOT` 覆盖构建根和发行根。它是导入模块，没有独立命令入口。

### `prepare-pnpm.mjs`

只接受 pnpm `11.25.0`/MIT，并检查 `bin/pnpm.mjs`、`dist/pnpm.mjs` 和许可证。查找顺序为显式目录、发行运行时、构建工具目录；带 `--prepare` 时才根据仓库内锁文件从 npm 官方仓库准备依赖，且禁用安装脚本。

```powershell
node scripts/prepare-pnpm.mjs --prepare
node scripts/prepare-pnpm.mjs --source '<pnpm 包目录>'
node scripts/prepare-pnpm.mjs --runtime-source '<发行根>'
```

其他参数：`--runtime-path`、`--tools-root`、`--json`。该脚本不会安装到正在运行的实例中。

### `resolve-test-python.mjs`

依次检查 `DSH_FORGE_PYTHON`、项目 `.venv`/`venv`、Windows 命令解析结果、`PATH` 和常见 Python 命令；只有能执行并导入 PyYAML 的解释器才会被接受。成功时输出真实可执行文件路径，不会自动安装 Python 或 PyYAML。

```powershell
node scripts/resolve-test-python.mjs
```

### `package-layout-v2.mjs`

layout-v2 打包核心实现，同时导出 `executableReceipt()` 和 `packageLayout()` 供测试及 PowerShell 包装脚本调用。它负责拒绝符号链接/特殊文件、校验固定依赖版本、复制受审清单中的运行时和服务、生成 `layout.json`、使用说明及发行清单，并保证不把实例数据带入候选包。

常规操作应使用 `package-portable.ps1`。内部 CLI 支持 `--runtime-source`、`--executable`、`--destination`、`--sdk-source`、`--pnpm-source`、`--tools-root`、`--check-only`，以及构建阶段使用的 `--write-executable-receipt`。

## 集成与运行时验收

以下脚本不是单元测试。它们依赖构建工程中完整的发行运行时，可能启动本地 Harness、HTTP 服务、浏览器进程或原生子进程，并把报告写入设计工程的证据目录。

### `engine-integration.mjs`

在 `build-cache/engine-test` 创建隔离 HOME、AppData 和工作目录，启动真实官方 Harness，验证连接认证、事件流、会话创建及 RPC 行为。认证令牌和 Cookie 会在报告中脱敏，结果写入 `引擎集成测试.json`。

### `engine-local-model.mjs`

启动仅监听回环地址的确定性 SSE 模型夹具，再让真实 Harness 使用该夹具完成会话测试；验证流式文本、工具/事件去重和取消，不读取私人凭据，也不产生付费模型请求。结果写入 `Harness本地模型端到端测试.json`。

### `extensions-integration.mjs`

创建临时扩展与 Skill 目录并启动隔离 Harness，验证扩展目录、Skill 清单、无效配置处理和刷新行为。结果写入 `原生扩展接入-官方运行时-20261202.json`。

### `runtime-validation.mjs` 与 `runtime-native.mjs`

`runtime-validation.mjs` 是总入口：它通过 IPC 拉起 `runtime-native.mjs`，检查原生模块加载、Harness 托管子进程和 ConPTY 清理；随后使用本地页面夹具验证 Moli 的 Markdown 提取、表单操作、CDP 输入/点击和截图。结果写入 `原生模块与Moli实测.json`，并可能生成 Markdown 和 PNG 证据。

`runtime-native.mjs` 是子进程测试单元，通常不要单独运行；直接运行时会把 JSON 结果输出到终端。

这些验收脚本均无命令行参数：

```powershell
node scripts/engine-integration.mjs
node scripts/engine-local-model.mjs
node scripts/extensions-integration.mjs
node scripts/runtime-validation.mjs
```

### `desktop-test-host.mjs`

启动一个长期运行的本地 HTTP/SSE 夹具，模拟模型回复、工具调用和取消场景，并在测试根目录写入补丁、请求记录和验证产物。第一个位置参数可指定隔离测试根；未指定时使用 `build-cache/desktop-test`。进程会一直运行，直到收到 `SIGINT` 或 `SIGTERM`。

```powershell
node scripts/desktop-test-host.mjs '<隔离测试根>'
```

启动后会向标准输出打印包含 `origin`、`patch` 和 `artifact` 的 JSON，供桌面端到端测试读取。

## 专项与留证脚本

### `verify-factory-official.mjs`

只通过官方公开包 API 验证出厂报告插件补丁组合、适配器导入、Skill 发现和加载，不启动用户 Host，也不读取用户 profile。默认从相邻构建工程的发行运行时加载官方包；可用 `FORGE_PUBLIC_ENGINE` 指定其他隔离运行时。

设置 `FORGE_TEST_PNPM_ENTRY` 后，还会在系统临时目录创建合成 profile，执行一次离线本地 Bundle 安装测试。该模式需要传入经验证的 pnpm 入口。

### `factory-evidence.mjs`

这是 F48/B07 出厂预设实施批次的专用证据脚本，输出固定到设计工程 `分析/证据/引擎出厂预设-20261204`：

- `--before`：对脚本内固定文件清单创建一次性改前快照；快照已存在时会失败。
- `--extend <文件...>`：把指定文件追加到改前快照。
- 无参数：基于已有快照生成该批次的 `source.diff` 和 `changes.json`。

它包含针对该历史批次的差异归属规则，会写证据文件，不适合作为新任务的通用快照工具。

## 使用约束

- 不要把 `release`、用户数据目录或正在运行的实例当作集成测试根。
- `-CheckOnly` 只做预检；未带该参数的构建和打包命令会写构建缓存或候选目录。
- layout-v2 候选包必须使用新的目标目录，不通过修改 `layout.json` 切换旧实例。
- layout-v2 的 `DSH-Forge.exe` 与 `app`、`data`、`work` 同级；`app` 只承载底层运行支持。
- 运行集成验收前先确认没有占用同一测试目录的遗留进程。
- PowerShell 默认不搜索当前目录；即使终端已经位于 `scripts`，也要使用 `.\脚本名.ps1`。
