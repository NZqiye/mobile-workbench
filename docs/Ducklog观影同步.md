# Ducklog 观影同步

更新日期：2026-12-26。

Ducklog 是工作台新增的观影来源，用来替代 Trakt 承担观看历史同步。切换后继续使用“设置 → 观影同步”卡片、每天北京时间 07:00 的定时任务和现有 TMDB 出口，不另建一套观影记录。Trakt 仍保留为可切换来源。

## 与 Trakt 的差异

| 项目 | Ducklog | 工作台处理 |
| --- | --- | --- |
| 站点 / API | `https://ducklog.feifeiduck.cn` / `https://ducklog-api.feifeiduck.cn` | 服务端固定使用这两个域名 |
| 授权 | OAuth 2 + PKCE S256，请求 `public offline_access` | 回调仍为 `/api/trakt/callback`，凭据仍单独加密保存 |
| 观看历史 | `/sync/history`，读取电影和单集的 `watched_at` | 首次完整同步后按增量时间窗口更新；Ducklog 每次增量都读取窗口，不因活动时间戳未变而跳过 |
| 活动检查 | `/sync/last_activities` | 只用于记录快照哈希与读取完整性校验，不作为 Ducklog 的“无变化”依据 |
| 待看清单 | 支持 Trakt 兼容的 `/sync/watchlist` 子集 | 搜索后加入待看时写入当前来源 |
| 评分、评论、收藏、自定义清单 | 不支持，或当前实现不调用相关接口 | 不读取 `/sync/ratings*`、`/users/settings`、`/sync/collection*`、`/comments*`、`/checkin` |
| 作品 ID | 电影、剧集、季和单集的 `ids.trakt` 等于 TMDB ID | 缺少 `ids.tmdb` 时用 `ids.trakt` 作为 TMDB ID；新导入条目不写 Trakt ID |
| 单集匹配 | 观看历史带季、集编号，部分单集 ID 与 TMDB 不一致，含第 0 季特别篇 | Ducklog 单集优先按季、集编号匹配 TMDB，再按单集 ID 匹配；第 0 季特别篇同样参与匹配，匹配后把事件修正为 TMDB 单集 ID |

## 切换后的数据规则

- 第一次完成且稳定的 Ducklog 全量快照会把旧的 Trakt 或 legacy 观看事件标为 `sourceActive: false`。原始事件继续保留，不会删除，也不会与 Ducklog 历史重复计算进度。
- 未完成的 Ducklog 分页或部分快照不会归档旧 Trakt 历史；只有完整、稳定且云端保存并回读成功的快照才执行切换。
- 旧 Trakt 评分、手工评分、影评、手动观看进度、隐藏与归档状态继续保留。Ducklog 同步不会生成或撤销这些评分。
- 同一部作品匹配后，来源和平台文字会更新为 Ducklog；用户自行填写的平台名称不会被覆盖。
- Ducklog 重看事件按来源账号和事件 ID 分别保留；观看进度按集去重，不因重看或旧 Trakt 档案而重复计数。
- 第 0 季特别篇在观看记录中单独显示为“特别篇”，不并入正季进度，也不影响正季完成度与 TMDB 出口判断。
- 旧来源归档事件（`sourceActive: false`）不计入待匹配数量，也不会随当前来源的“尝试映射”提交；切回对应来源后会重新参与匹配。
- TMDB 片单判断改用 Ducklog 观看历史；TMDB 评分继续使用保留下来的 Trakt 评分档案。两种来源身份分开，不会把 Ducklog 历史误当成 Trakt 评分来源。
- 切回 Trakt（设置 `WATCH_PROVIDER=trakt` 或移除 `DUCKLOG_CLIENT_ID`）并重新授权后，首次完整且稳定的 Trakt 快照会把 Ducklog 历史标为失效并接管进度；Ducklog 原始事件仍保留在档案中。Ducklog 模式下 Trakt 的评分接口不会被调用，旧 Trakt 评分继续按原样保留和导出。

## 一次接入配置

1. 打开 [Ducklog 应用设置](https://ducklog.feifeiduck.cn/settings/apps)，创建一个应用。
   - **应用名称**：Ducklog 明确禁止名称中包含 `Trakt` 或 `Ducklog` 字样，请填 `七夜online观影`、`七夜工作台` 这类不含两者名称的名字（1–64 个字符）。
   - **客户端类型**：推荐选 **公开客户端（PKCE）**，后端换令牌和刷新都只凭 Client ID + PKCE；如果选“机密客户端”，Ducklog 只显示一次 `Client Secret`，需妥善保存。
   - **设备码流程**：不用电视配对就不用勾选。
2. Redirect URI 填写 `https://qiyeonline.cc.cd/api/trakt/callback`，必须与部署环境完全一致。
3. 在 Vercel 的 **Settings → Environment Variables** 配置：

```dotenv
WATCH_PROVIDER=ducklog
DUCKLOG_CLIENT_ID=在Ducklog应用设置中取得的Client ID
DUCKLOG_REDIRECT_URI=https://qiyeonline.cc.cd/api/trakt/callback
```

4. 只有 Ducklog 应用为机密客户端时才需要 `DUCKLOG_CLIENT_SECRET`。公开客户端使用 PKCE，不需要 Client Secret（公开客户端多配了不正确的 Secret 反而会触发 `401 invalid_client`）。
5. 部署后进入工作台“设置 → 观影同步”，连接 Ducklog，再执行一次“首次完整同步”。

`WATCH_PROVIDER=ducklog` 会明确选择 Ducklog。未设置该变量但存在 `DUCKLOG_CLIENT_ID` 时也会自动选择 Ducklog；两个来源同时配置时建议始终显式设置 `WATCH_PROVIDER`。Ducklog 不会借用 `TRAKT_CLIENT_ID`。未设置 `DUCKLOG_REDIRECT_URI` 时才会回退到已有的 `TRAKT_REDIRECT_URI`。

凭据加密密钥继续沿用现有的 `TRAKT_TOKEN_SECRET`；没有它时沿用 `WORKBENCH_SESSION_SECRET`。切换来源时不要更换实际使用的加密密钥，否则旧连接行无法解密。原 Trakt 变量可以暂时保留，便于切回或排查；在 `WATCH_PROVIDER=ducklog` 下不会用于 Ducklog 请求。

## iCal 链接不是观看历史

Ducklog 的 `/calendars/ical/<私有 token>.ics` 是追剧播出日历，不包含已经看过的观看历史，也不是本项目的同步接口。该 URL 中的 token 属于私人凭据，不要写入仓库、部署变量、文档、截图、日志或聊天记录。工作台不会读取这个 iCal 地址。

## 授权与隐私

- Ducklog 访问令牌、刷新令牌和 OAuth 临时状态使用 AES-256-GCM 加密，只保存在 `workbench_records` 的 `integration_credentials` 页面，不进入普通云同步、本机记录或备份。
- 刷新令牌不发送 `redirect_uri`；机密客户端会附带 `client_secret`。断开 Ducklog 时尝试向 Ducklog 撤销当前访问令牌。
- 从 Trakt 切换到 Ducklog 时，工作台不会使用 Ducklog 凭据撤销旧 Trakt 令牌，也不会自动删除旧 Trakt 授权。需要彻底断开旧来源时，请在 Trakt 的已连接应用页面单独撤销。
- 观看历史仍属于工作台业务数据，会按既有规则保存在本机和云端；包含观影记录的完整备份仍应视为私人文件。

## 验证与待验收

自动化测试覆盖 Ducklog 配置选择、OAuth 域名与 scope、`/users/me?extended=full`、刷新请求不携带 `redirect_uri`、仅读取历史、无评分快照、旧 Trakt 历史归档、评分与手工字段保留、未匹配记录重映射、TMDB 片单与旧评分导出。测试使用模拟 Ducklog 响应，不代表真实账号已接通。

正式上线后还需要用真实 Ducklog 应用完成一次授权、首次完整同步、增量更新和 TMDB 出口验收。Ducklog 的接口范围可能变化，后续以其实际响应为准。
