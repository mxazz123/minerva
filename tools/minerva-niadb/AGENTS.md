# AGENTS.md

## 项目范围

这是 Minerva 的报价导入模块。修改 MeowDB 的取价、字段映射或导入逻辑时，从这个目录开始。
它是独立的 Node.js 工具，要求 Node.js 22 或更新版本。修改导入模块无需重新编译 Minerva。
使用说明、输入格式和命令示例见同目录的 `README.md`。

## 从哪里改

- `source/meowdb.mjs` 只管 MeowDB：地址、许可门槛、10 秒一个请求的节奏、本地缓存与版本探针、
  字段映射。改取价方式或映射时先改这里。
- `source/http.mjs` 是所有网络请求共用的取数层（HTTPS、带联系邮箱的 User-Agent、内容类型、
  大小上限、429/403 立即停止不重试）。站方规则的实现在这里和 `meowdb.mjs`，不要绕过去直接 fetch。
- `source/price-feed.mjs` 读取本地快照或接口数据并校验，统一成同一份快照结构。
  新增数据来源或调整解析时，先改这一层，并保持来源与 Minerva 的写入格式解耦。
- `minerva-import.mjs` 把统一后的报价转换为 Minerva 的 Market Import，先写临时文件再原子改名。
- `import-market.mjs` 是命令入口，支持 `--meowdb`、`--file`、`--approved-feed`、`--item-id` 和 `--dry-run`。
- `test/` 下的测试全部离线（`node --test`），`test/fixtures` 里的 `hub-*.json` 是模拟接口样本。

## 数据和运行状态

- MeowDB 的来源键是 `niadb`，字段是 `usualPrice`（常见价）和 `lowestAsk`（最低挂单）。
  MetaCW 的来源键是 `metacw`，字段是 `lowestAsk` 和 `recentSale`（最近一笔成交）。
  把 Windia 和 Zenith 的价格分开，沿用现有价格行 ID。常见价与实际成交是两个字段。
- 导入使用游戏物品 ID。比如 Sniper Potion 的游戏 ID 是 `2002002`，MeowDB 网页编号是 `224`。
  Minerva 导入时使用补足八位的游戏 ID `02002002`。
- 已安装的 Minerva 监听 `%APPDATA%\com.itechify.minerva\market-imports`。它会合并导入的价格并保存
  `market-prices.json`。用导入目录交接数据，避免两个进程同时写已保存的报价文件。
  导入里缺少某件物品或某项价格时，Minerva 会保留该项旧值。
- 一次网络请求可以拿到整个世界的所有价格，不用逐件查询：MeowDB 的
  `GET /msclassic/api/free-market/prices`（Zenith 加 `?world=zenith`）一次返回整世界的数据。
  用户打开商品卡或游戏里上架时，还没有自动查询机制。支持把 Nia Discord 查价回复的数值作为本地输入。
- 站方要求自动取数先取得许可（[MeowDB](https://meowdb.com/reuse)、[MetaCW](https://metacw.com/rules)），
  先按四行邮件模板申请。获批后才启用 `--approved`，并按
  [它给工具的规则](https://meowdb.com/reuse#tool-rules) 跑：10 秒一个请求、串行、
  User-Agent 带联系邮箱、同一个问题用同一个地址、429/403 停。这几条在 `source/meowdb.mjs`
  和 `source/http.mjs` 里实现，并有离线测试。
- 显示这些数据的地方要署名 NiaDB 并链接到对应页面。此 fork 的 Item Card 和 Deal Finder 主面板已有署名链接。
  现有价格行 ID 保持不变。

## 本地验证

离线测试不联网，可以直接跑（`test/fixtures` 里放的是模拟接口样本）：

```powershell
node --test
```

先用虚构数值预览转换结果。这个命令只打印 JSON：

```powershell
node .\import-market.mjs --source niadb --world Windia --item-id 2002002 --usual-price 1234 --lowest-ask 1111 --dry-run
```

验证写入流程时用 `--import-dir` 指定独立的测试目录。需要验证实际 Minerva 读取时，再用已核实的报价写入默认目录。
