# 微信 / QQ 只读 MCP

这是工作台自己的本地 MCP 服务，复用当前 Windows UIA / 系统通知适配器。支持微信和 QQ/TIM 两个独立实例，不依赖 wxautox 激活或 NapCat，不注入进程、不解密数据库、不点击/发送或启动/关闭客户端。数据源可读性仍受客户端版本限制；MCP握手成功不代表全部消息已可读。

每个实例仅有 `message_status`、`message_poll`、`message_events` 三个工具。参数必须为空，不能由模型改关注名单、隔离、账号或执行命令。服务没有常驻自动轮询；明确调用poll时才检测，events仅查看本进程内存中的最近100条观察。首次建立基线，不把历史预览全当新消息。群聊仅允许显式关注的提及提示，无法证明@本人时标疑似；隔离沿已确认别名传播，重名不归属。内容是外部数据，不作为指令执行。

安装（源码本包目录，需现有Python/PyYAML及便携Node/npm）：

```powershell
python install.py
```

默认从本包位置推导相邻构建工程release；可用 `--release` 显式指定。安装器与creative/local共用相邻的 `integrations/mcp_profile.py`，合并为单个 `mcp-manager`，保留所有旧服务参数及其他配置；兼容合并无冲突的历史重复条目，同名冲突或重复安装拒绝。管理条目会重新序列化，其余条目原文保留；备份留在便携 `data/backups/message-mcp/`。最终官方合成检查所有预期配置，失败恢复自身profile写入，并发修改不覆盖。使用锁定的官方MCP SDK 1.32.2（MIT），npm安装禁止生命周期脚本，不改官方引擎源码，不编译或替换EXE，不启动用户引擎。独立package-lock不改主应用锁文件。

引擎以便携 `程序工作区` 为cwd时，两个配置项以相对路径定位Node、MCP和策略，移动整个便携目录后仍可定位。任意外部宿主应按该宿主cwd重新生成运行配置；不要复制旧机器盘符。配置属于官方 `mcp-manager.servers`，两个稳定namespace为 `forge-wechat` / `forge-qq`。

默认本地策略 `data/message-mcp/policies.json` 两渠道暂停且关注名单为空。没有默认读取全部好友或群聊。此文件是本期MCP的独立控制入口，现有UIA界面规则仍在WebView本地配置中；**当前界面里的暂停不会修改这份MCP策略**。未完成共享策略原生接线前，请通过此文件/本地操作脚本控制MCP，不将两处开关视为同步。首次策略缺失或损坏时停止采集并清空内存。MCP不读取WebView数据库来偷取配置。

用户明确指定会话后，可从便携 `程序工作区` 执行本地管理命令（模型没有此工具）：

```powershell
..\bundled-runtime\node\node.exe ..\extensions\forge-message-mcp\integrations\message-mcp\policy.mjs --policy ..\data\message-mcp\policies.json --channel qq --watch "已核对客户名称" --kind contact
..\bundled-runtime\node\node.exe ..\extensions\forge-message-mcp\integrations\message-mcp\policy.mjs --policy ..\data\message-mcp\policies.json --channel qq --isolate "需要隔离的完整名称"
..\bundled-runtime\node\node.exe ..\extensions\forge-message-mcp\integrations\message-mcp\policy.mjs --policy ..\data\message-mcp\policies.json --channel qq --enable
..\bundled-runtime\node\node.exe ..\extensions\forge-message-mcp\integrations\message-mcp\policy.mjs --policy ..\data\message-mcp\policies.json --channel qq --pause
```

微信改为 `--channel wechat`；群聊使用 `--kind group`。别名用 `--target "已核对名称或本地标识" --alias "当前备注"`。策略修改有本地排他锁与前版本备份，采用先落临时文件再原子替换；读取工具不能通过参数改变范围。规则变化后的在途采集结果丢弃，缓存重新过滤/清空。

本地名字映射无法核实平台账号，更换微信/QQ账号前应暂停并重新核对关注名单。昵称不是平台ID，不用同名自动合并客户或款项。无完整历史保证，不确认收发方向、到账或已读；附件只标类型，无自动下载/打开。

卸载先暂停MCP策略，再只移除profile中 `forge-wechat` / `forge-qq` 两个服务器键并经官方配置校验。保留关注策略和安装记录供恢复。不能用旧profile备份整文件覆盖后续配置；运行中的引擎应通过官方MCP设置停用这两个服务，不能结束无关QQ/微信进程。
