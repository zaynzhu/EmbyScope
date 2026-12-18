# Emby 识别批量重刮与 MetaTube 源排查

## 结论速览

- 批量修复走 API：按目录番号调用 `/emby/Items/RemoteSearch/Movie`，只接受 Name 番号与目标完全一致的候选；先用 GET 备份原条目字段，再向 `/emby/Items/RemoteSearch/Apply/<条目id>?ReplaceAllImages=true` 提交单个结果，轮询 GET 校验通过后全库重拉做 diff。
- 适用条件：Emby 4.9.5.0、MetaTube 插件 2025.1102.2200.0、MetaTube 服务 v1.3.1 实测（更新到 v1.4.1-d530c13 后 JavBus 恢复）；请求间隔 ≥2.1 秒；不要脚本化点击网页「识别」跨条目操作。

> 说明：本文件各条目于 2026-12-19 凭会话摘要回填落盘，部分命令与报错原文未能在当轮逐字核对原始工具输出；复用前按当前环境重跑确认。

## ✅ 用 RemoteSearch/Apply API 按精确番号批量修复 Emby 错配元数据（2026-12-18）

- **为何值得记**：网页手动逐条识别很慢；批量脚本一旦匹配错或打到错条目，会静默覆盖标题、简介与海报。2026-12-18–19 批次修复 50 条，跨多轮搜索、更新和全库校验，摸索出了可复用的安全流程与边界。
- **最终方案**：

```http
POST /emby/Items/RemoteSearch/Movie
Content-Type: application/json

{
  "SearchInfo": { "ProviderIds": {}, "Name": "<目录番号>" },
  "ItemId": "<条目id>"
}
```

```http
POST /emby/Items/RemoteSearch/Apply/<条目id>?ReplaceAllImages=true
Content-Type: application/json

<从搜索响应中选中的 RemoteSearchResult 原对象>
```

- **为什么这样做**：`RemoteSearch/Apply` 与网页「识别 → 确认」走同一套后端逻辑，传入条目 id 明确绑定目标，不依赖浏览器当前显示页面。`ReplaceAllImages=true` 会替换海报；不传则只改文字元数据。应用是异步的：接口先返回 `204`，条目字段稍后才变化。
- **适用条件**：Emby 4.9.5.0、MetaTube 插件 2025.1102.2200.0；调用方持有该服务器授权；同一 Emby 服务器连续请求间隔 ≥2.1 秒。条目 `Id` 在该环境是数字字符串，但流程本身只依赖 API 返回的 `Id`。
- **验证证据**：三轮累计 50 条应用成功。每轮应用前后重新拉取全库 5854 条比较：实际变化条目集合与预期完全一致，Name/ProviderIds 为目标值，`Path` 全部未变；50/50 逐条 GET 校验通过（`ProviderIds.MetaTube` 等于预期 `<Provider>:<providerId>`，Name 首个 token 与目标番号规范化后一致，`ImageTags.Primary` 已更新）。全库检查无额外条目元数据变化。
- **交叉验证**：单 agent 多轮实测与全库比对收敛；无多 agent 审查产物，口头收敛、无仓库内书面轨迹。
- **关键步骤**：
  1. 先只读搜索全部候选并保存原始响应；不要边搜边改。
  2. 只对“精确匹配”候选执行后续步骤：从结果 `Name` 去掉前缀方括号（如 `[JAV321]`）后取首 token，按 `label + 数字去前导零 + 可选后缀` 规范化，必须与目标目录番号规范化结果完全相等；或者 `ProviderIds.MetaTube` 的 `<Provider>:<providerId>` 可规范化到同一番号。仅有模糊结果时跳过并单独报告，绝不拿现有错配 ProviderIds 当目标。
  3. 应用前 GET 备份条目：`/emby/Users/<userId>/Items/<id>?Fields=Path,ProviderIds,ProductionYear,PremiereDate,Genres,People,ImageTags,Overview`。
  4. 用搜索响应里与该候选完全相等的那一个对象提交 Apply，记录 HTTP 状态。
  5. 轮询验证：应用后先等约 8 秒再 GET（首次曾因 4.5 秒就查而误以为失败）；若尚未生效，再间隔约 5 秒重试 GET。校验项：`ProviderIds.MetaTube == "<Provider>:<providerId>"`、Name 首 token 番号一致、`Path` 与备份一致、`ImageTags.Primary` 非空且已变化。
  6. 每轮结束后全库分页重拉，按 `Name`/`ProviderIds.MetaTube`/`Path` 与处理前快照 diff；确认只有预期条目改变。
- **易错点**：
  - Apply 返回 `204` 不代表此时已可读到新元数据，立即 GET 会看到旧值；必须轮询。
  - 仅按搜索结果顺序取第一条会选到错作品：同一次 Emby 识别可能返回大量 JavBus 模糊结果，或把条目**原来的错配元数据**再返回一遍。
  - 只改文字时不要带 `ReplaceAllImages=true`；要换海报时必须带上并检查 `ImageTags.Primary`。
  - 全库比对时不要只用 ImageTags 作为唯一变化判据：期间观察到 6 条未操作条目的 Primary 图标签自行变化但 Name/ProviderIds/Path 未变；应核对关键字段并接受图片缓存的外部变动。
  - 误改恢复不要直传图片二进制给图片接口（见下方 ⛔ 条目）；优先保留备份并用 GET 复核。

## ✅ MetaTube 更新后 JavBus 恢复，VR 番号可改用 provider id 搜索（2026-12-19）

- **为何值得记**：MetaTube 的数据源适配会随网站变化而失效；更新镜像后多个源恢复，但有些番号仍因搜索词规则被模糊结果淹没。知道“换 provider id 搜索”和“源状态排查”能省下大量重试。
- **最终方案**：
  - 更新 NAS 上的 MetaTube（`image` 为 `:latest`），先备份配置目录，再拉取并重建：

```sh
cp -a ./config ./config.bak-$(date +%Y%m%d)
docker compose pull api
docker compose up -d api
docker compose logs --tail 50 api
```

  - 更新后用 MetaTube 根路径 `/` 核对版本，并用 `/v1/movies/search?q=<关键词>&provider=<Provider>&fallback=false` 直接测源。Emby 识别搜不到正确结果时，先把“番号搜索”和“provider id 搜索”分开验证。
  - 对于 VR 类番号：目录番号可能去掉了 JavBus 的 `3` 前缀（目录 `DSVR-xxxx` 对应 JavBus `3DSVR-xxxx`）。用 `DSVR-xxxx` 调 Emby `RemoteSearch/Movie` 时，返回 30 条近期 JavBus 模糊结果，JAV321 的精确结果不在其中；但 MetaTube 直连搜索实际同时有 JAV321 与 JavBus 精确结果。改用 JAV321 的 provider id（形如 `13dsvr0xxxx`，即 JAV321 侧的完整 id）作为 `SearchInfo.Name`，Emby 识别会返回唯一一条 `[JAV321] DSVR-xxxx ...`，再按上面的 Apply 流程修复即可。
  - 某次用 provider id 搜索返回 0 条，属瞬时现象，隔 2.2 秒重试一次即返回 1 条；重试前先用 `/v1/movies/JAV321/<providerId>` 核对详情存在。
- **为什么这样做**：MetaTube 的服务端 provider 搜索与 Emby 插件聚合的返回不完全等价；番号模糊匹配可能被低置信候选占满，而 provider id 是精确键。更新服务端能修复像 JavBus 搜索被旧版本打断这类适配问题。
- **适用条件**：MetaTube 服务从 `v1.3.1-754f637` 更新到 `v1.4.1-d530c13`；Emby 插件 2025.1102.2200.0；服务端代理可用。更新后 FANZA 仍返回 `500 not-available-in-your-region`、MGS 仍 `403 Forbidden`，说明部分失败是地区/风控而非版本问题。
- **验证证据**：更新后根路径返回版本 `v1.4.1-d530c13`；更新后 JavBus 搜索对 10 条返回唯一精确结果并修复通过；另外 3 条按 JAV321 provider id 搜索命中并修复；剩余 39 条直接测 JAV321 均返回 `404 Not Found`。全库重拉确认只有这 3 条发生预期元数据变化，无其他 Name/ProviderIds/Path 变化。
- **交叉验证**：单 agent 多轮 HTTP 实测；更新动作由用户在 NAS 执行，2026-12-19 验证时只做版本/搜索接口与条目结果验证；无多 agent 审查产物。
- **关键步骤**：备份 `./config` → pull/up → 查 `/` 版本 → 直接测 `/v1/movies/search`（不指定 provider 与指定 provider 各一次）→ 再看 Emby 识别是否带回了精确结果 → 若无，改用 provider 专属 id 搜索 → 按精确匹配流程 Apply + 校验 + 全库 diff。
- **易错点**：更新前 `DUGA` 搜索为 `503 Service Unavailable`，更新后变为 `404 Not Found`，不要把这当成“已匹配”；`404` 只是没有该记录。`JAVFREE` 搜索短番号会报 `400 invalid keyword`，`Getchu` 报 `400 invalid id`，都不能直接套用普通番号搜索。

## ✅ 误改后的恢复：元数据回写 + 旧图片 tag 仍可访问（2026-12-18）

- **为何值得记**：批量操作出错时需要可验证的回退路径；2026-12-18 一次 UI 误改（见下方 ⛔）靠备份与原图恢复。
- **最终方案**：
  - 元数据回写：向 `/emby/Items/<id>` POST JSON，字段包含 `Name`、`Overview`、`ProviderIds`、`ProductionYear`、`PremiereDate`、`Genres`、`People`。恢复后必须重新 GET 校验每个字段；该环境曾出现恢复 `People` 的 POST 返回 `400` 但实际已生效，不能只看状态码。
  - 原图恢复：Emby 替换图片后，旧图片端点 `GET /emby/Items/<id>/Images/<Type>?tag=<旧tag>` 在该环境仍返回原图（实测 Primary 67882 字节 / Thumb 154681 字节，`200 image/jpeg`，MD5 与原图一致）；恢复后 GET 条目核对 `ImageTags` 并下载校验 MD5。
  - 本地 EmbyScope SQLite 缓存的只读副本可提供旧元数据全文、旧 `ImageTags` 与部分 `Primary` 缓存图字节（`cache` 的 `catalog` 与 `images` 表）；只读打开，不写回数据库。
- **为什么这样做**：Emby 的元数据更新是原地覆盖，没有内置撤销按钮；但备份字段与旧图缓存通常仍可访问，优先用已有字节恢复，避免再次向外部源发请求或重新识别。
- **适用条件**：仍能读取该 Emby 的旧 `tag` 图片、且应用前保存了条目备份。旧图是否被清理取决于 Emby 缓存策略，不能保证长期可用。
- **验证证据**：误改条目恢复后 GET 验证：Name、ProviderIds、ProductionYear、PremiereDate、Genres、Overview、People 与处理前快照一致，Primary/Thumb 图片字节 MD5 与恢复前取到的旧图一致；后续全库 diff 无该条目元数据差异。
- **交叉验证**：单 agent 单次实测 + 恢复后 GET 与全库复核；无多 agent 审查产物。
- **关键步骤**：从备份或本地缓存取原值 → POST `/emby/Items/<id>` 回写元数据 → GET 核对 → 用旧 tag URL 取原图并核对 MD5 → 确认全库 diff 中该条目未变。
- **易错点**：恢复时不要只提交部分字段就以为成功；Emby 可能对不完整的更新返回 400，必须靠 GET 核对实际结果。恢复图片时不要向图片接口直传原始二进制（见下）。

## ⛔ 用网页 hash 路由连续切换条目后点「识别」，结果应用到上一部条目（2026-12-18）

- **环境与交叉验证**：Emby 4.9.5.0 Web UI + Chrome 自动化；单 agent 实测。
- **现象原文**：地址栏已变更为目标 `#!/item?id=<新条目id>&serverId=<serverId>`，但页面仍显示上一部作品的标题和海报；点「识别」搜索并确认后，GET 目标条目发现元数据未变，而上一部条目的 `Name`/`ProviderIds` 被替换成了新作品的值。
- **稳定片段**：`#!/item?id=`、URL hash 变化但页面 `.itemName` 仍是旧标题、Apply 后实际变化的 ItemId 与目标不符。
- **错误原因**：Emby Web 的 SPA 在只改变 hash 的导航下没有重新拉取新条目上下文，识别弹窗仍绑定到旧条目。对话框不会提示“当前操作的是哪个 ItemId”。
- **为何不可再采用**：脚本无法仅凭 URL 判断页面内容是否已切换；一旦误提交，覆盖的是另一部作品的标题与海报，且没有报错，只在事后 API 校验或全库 diff 时才暴露。
- **替代方案**：批量场景直接走 `RemoteSearch/Apply` API，并显式传入目标 ItemId；若必须用网页，每条都做硬刷新/新开页面，提交前确认页面标题对应目标，提交后用 GET 指定 ItemId 复核。
- **判定时效**：基于 2026-12-18 的 Emby 4.9.5.0 Web 路由行为；升级后可能变化，但批量自动化仍以 API 为稳妥路径。

## ⛔ 向 Emby 条目图片接口直传原始二进制会 Base-64 校验失败（2026-12-18）

- **报错原文**：`The input is not a valid Base-64 string as it contains a non-base 64 character, more than two padding characters, or an illegal character among the padding characters.`
- **报错稳定片段**：`The input is not a valid Base-64 string`
- **错误原因**：Emby Web 前端先用 `FileReader` 读出 data URL，去掉 `data:` 前缀后把 Base64 文本作为请求体发送；接口按 Base64 解码。直接发送 JPEG 原始字节会被判为非法 Base64，返回 HTTP 500。
- **为何不可再采用**：直接传二进制必然失败，且不会改变图片状态。
- **替代方案**：按网页客户端实现发送 Base64 文本；或在原图可访问时直接用旧 tag 取回原图；修复完成后用 GET 核对 `ImageTags` 与图片字节。
- **判定时效**：Emby 4.9.5.0 实测；若接口改为接收二进制需重验。
