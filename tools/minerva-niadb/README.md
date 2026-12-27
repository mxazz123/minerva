# Cozy Markets prices for Minerva

Install Node.js 22 or later. With Minerva closed, configure
`%APPDATA%\com.itechify.minerva\niadb-poll.json` using absolute paths to Node and this directory.
For example, a Windows installation can use the following file.

```json
{
  "node": "C:/Program Files/nodejs/node.exe",
  "importerDir": "C:/src/minerva/tools/minerva-niadb",
  "worlds": ["Windia", "Zenith"]
}
```

Open Settings, get a [Cozy Markets developer key](https://cozy.markets/developers) and save it.
The Windows app stores it under the current user with DPAPI and supplies it over stdin. Keep the
key out of this file and the repository. The worker runs with Minerva, respects the feed refresh time,
and stops on authentication failures. Check Settings for the time and count per world. Only the usual
price is imported. Run `node --test` in this directory for offline tests.

## MeowDB 和 MetaCW 价格导入 Minerva

适用于 Minerva 0.19.0。Windows 上需要 Node.js 22 或以上。扩展使用 Minerva 自带的
[Market Imports](https://github.com/itechify/minerva/blob/v0.19.0/docs/adr/0013-market-imports-taken-in-while-minerva-runs.md)。
商品卡显示 MeowDB 常见价、MeowDB 最低挂单、MetaCW 最低挂单和 MetaCW 最近成交。
在 Minerva 的 **Deal Line** 可以选择其中一行来比较价格。关闭设置里的
**Prices from maplestory.market** 可隐藏旧来源。

## 一个接口直接取价

MeowDB 有一个地址可以一次给出整个世界的价格，不用一件一件查：

```powershell
node .\import-market.mjs --source niadb --meowdb --world Windia --contact you@example.com --approved --dry-run
node .\import-market.mjs --source niadb --meowdb --world Windia --contact you@example.com --approved
```

`--contact`（或环境变量 `MARKET_FEED_CONTACT`）会写进 User-Agent。拿到许可前请不要加
`--approved`：没有它工具不会向 MeowDB 发请求，只会读本地缓存，手工输入照常用。

接口的地址和返回内容：

| 问题 | 地址 |
| --- | --- |
| Windia 价格 | `https://meowdb.com/msclassic/api/free-market/prices` |
| Zenith 价格 | 同一地址加 `?world=zenith` |
| 版本探针 | 同一地址加 `/version`，用来判断缓存是否还有效 |

字段对应：接口的 `price` 是常见价（`usualPrice`），`ask` 是最低挂单（`lowestAsk`），
物品 ID 用接口的 `iconKey`（游戏物品 ID），导入时补足八位。Zenith 只给常见价，
接口没有 Zenith 的挂单数据，这一行会是空的。

请求串行，相邻两个请求至少间隔 10 秒，Windia 和 Zenith 共用同一个跨进程锁。
同一个问题使用同一个地址。默认 10 分钟内重复运行会直接读取本地缓存。Windia 缓存超过窗口时，
先查询版本，版本没变就沿用缓存。遇到 HTTP 429 或 403 会停止本次运行。
需要 token 时用环境变量 `MARKET_FEED_TOKEN`。

缓存默认放在 `%LOCALAPPDATA%\com.itechify.minerva\market-import-cache`，用 `--cache-dir`
换位置，`--no-cache` 关掉，`--refresh` 强制重新读一次，`--max-age-minutes` 改窗口。
跨进程节奏使用独立的 `%LOCALAPPDATA%\com.itechify.minerva\niadb-requests`，不随缓存选项变化。
如果进程被强行终止且锁文件仍在，确认所有取价进程已经退出后再移除 `request.lock`。

接口若返回机器可读投影（`meta` 加 `items`，每件物品有自己的观察时间），按投影的时间写入；
返回页面用的载荷时用本次读取的时间。署名要求由接口给出，导入完成后命令行会提示一次
（署 NiaDB，链接到对应页面）。本 fork 的 Minerva 商品卡和 Deal Finder 主面板提供署名链接，
价格行名称与 ID 沿用已有配置。

## 导入 Discord 查价结果

在 [Nia Discord Bot](https://meowdb.com/msclassic/discord-bot) 用 `/meowdb pricecheck` 查 Windia 的物品，
把机器人显示的常见价及最低挂单填到命令里。参数用枫币整数，如把 30k 写成 30000。
下面是格式示例。导入时使用实际看到的数值，没给出的价格可以省略对应参数。

```powershell
node .\import-market.mjs --source niadb --world Windia --item-id 1302021 --usual-price 30000 --lowest-ask 25000
```

这个命令会把结果交给运行中的 Minerva。Discord 查价由你启动。MeowDB 的常见价可能基于最近 24 小时、7 天或 14 天，
具体看机器人返回的统计区间。

## 导入网页上查到的个别报价

从 [MeowDB 自由市场](https://meowdb.com/msclassic/free-market) 或 [MetaCW Price Check](https://metacw.com/price-check)
查价后，将最低挂单记为 `lowestAsk`，MeowDB 的常见价记为 `usualPrice`，
MetaCW 最近一笔确认的成交记为 `recentSale`。价格以单件枫币为单位。
`observedAt` 是你查见该批价格的时间，需要带时区。把下面的值替换为实际数据。

```json
{
  "version": 2,
  "source": "niadb",
  "world": "Windia",
  "observedAt": "2026-11-29T15:00:00+08:00",
  "items": [
    { "gameItemId": "02043102", "lowestAsk": 1000, "usualPrice": 1234 }
  ]
}
```

`gameItemId` 是游戏物品 ID。例如单手斧攻击卷轴 Greater 的游戏 ID 是 `2043102`，
NiaDB 商品页的短编号 `2` 是另一个编号。

```powershell
node .\import-market.mjs --source niadb --file .\prices.json --world Windia --dry-run
node .\import-market.mjs --source niadb --file .\prices.json --world Windia
```

导入 MetaCW 时，把 JSON 的 `source` 和命令的 `--source` 都设为 `metacw`，用 `recentSale` 填最近成交。
去掉 `--dry-run` 后，扩展会提交到 `%APPDATA%\com.itechify.minerva\market-imports`。
Minerva 运行时会读取这个目录。Windia 和 Zenith 分开存放。
Minerva 会保留之前已经导入、这次没有给出报价的物品。用商品卡上的日期判断时效。
需要清空某个来源的历史报价时，在商品卡里移除对应的价格行。

## 获准之后

[MeowDB 数据复用规则](https://meowdb.com/reuse)和 [MetaCW 市场规则](https://metacw.com/rules)要求先取得
自动取数许可。许可拿到后把 `--approved` 加上，`--meowdb` 就会真的发请求；规则细节见上面一节。
MetaCW 目前还没有可直接取数的地址，仍然用上面的 JSON 文件或命令行手工录入。
站点的 Free Market HTML 网页可用于人工查价。

离线检查转换和写入：

```powershell
node .\import-market.mjs --source niadb --file .\test\fixtures\snapshot-sample.json --world Windia --dry-run
node .\import-market.mjs --source niadb --file .\test\fixtures\hub-windia.json --world Windia --dry-run
```

第二个例子读的是 MeowDB 页面用的载荷文件；`--source niadb` 时，
不含 `version` 的输入会先经 `source/meowdb.mjs` 转换，再走同一套校验。

## 代码分工

- `import-market.mjs` 是命令行入口；`--meowdb` 走 MeowDB 接口，`--file`、`--approved-feed`、
  `--item-id` 保持不变。
- `source/meowdb.mjs` 只管 MeowDB：地址、许可、10 秒节奏、本地缓存与版本探针、字段转换。
- `source/http.mjs` 是所有网络请求共用的取数层（HTTPS、User-Agent、内容类型、大小上限、429/403 停止）。
- `source/snapshot.mjs` 定义统一后的快照格式并做校验，`minerva-import.mjs` 转成 Minerva 的格式
  并原子写入。
- `test/` 下的测试全部离线，`node --test` 即可运行；`test/fixtures` 里是模拟接口样本。
