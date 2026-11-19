# 入库提示与分阶段同步的时序

**结论速览：**片库缓存可早于全库任务完成而更新。读取提示页时，在证据来源仍有同步任务的情况下，保留原来确认未收录的基线，留给成功回调判断入库变化。
**适用条件：**Node 22.22.2 / SQLite。适用于 `Service` 分阶段保存快照、提示列表读取也会更新基线的实现，依据 0.1.25 版本及本地回归。

## ✅ 在成功回调前保留待确认的入库变化（2026-11-08，2026-11-19 复验）

- **为何值得记**：测试只在同步结束后读结果，会漏掉同步中途打开页面导致的静默漏报。用户提早查看一次就能触发这个时序。
- **最终方案**：修复提交 `a29fd11` 在 [ArrivalService.observe](../../src/arrivals.js) 中加入以下判断。普通读取遇到同一指纹的「未收录 → 已收录」变化，且提供收录证据的来源有任务进行中，跳过这次基线写入。

```js
const pendingSource = this.store.servers().some(row => this.viewing.service.jobs.has(row.id) && item.proof.some(key => key.startsWith(`${row.id}:`)))
if (!change && pendingSource && before?.state === 'missing' && item.state === 'available' && before.fingerprint === item.fingerprint) continue
```

- **为什么这样做**：`catalog` 先写入，`Views` 等后续接口仍可能等待。成功回调带来来源与快照类型，并核对同一指纹、有效期和证据时间推进。成功回调中提示与基线在同一事务写入。任务结束清理后的普通观察可以更新基线，失败恢复不会单凭缓存变化生成提示。
- **适用条件**：需要由快照成功回调确认变化，且 `Service.jobs` 覆盖从片库写入到回调的时间窗口。验证运行于 Apple Silicon macOS 26.6.2、fnm Node 22.22.2，使用隔离 SQLite 和模拟客户端。
- **关键步骤**：建立已确认未收录的基线，启动全库同步并阻塞 `/Views`，待片库保存后连续请求两次提示页，确认中途为零，释放同步后确认恰好一条。复验命令如下。

```sh
eval "$(fnm env --shell zsh)"
fnm use
node --test --test-name-pattern='全库同步中读取提示页' test/viewing.test.js
```

- **验证证据**：[回归用例](../../test/viewing.test.js) 在 0.1.25 全量 168 项测试中通过。本轮执行得到 `ok 1 - 全库同步中读取提示页不吞掉尚未完成提交的入库变化`，在临时副本替换为修复前的 `arrivals.js` 后得到下方断言失败。原交付范围见 [macOS 验收记录](../macOS验收记录.md#0125日常观影2026-11-07-至-2026-11-08)。
- **易错点**：等待条件应当接到实际的同步阶段，例如阻塞 `/Views`。固定延时无法证明读取发生在片库保存之后、成功回调之前。保留基线也应限定在证据来源和相同指纹，避免无关任务阻塞正常更新。
- **交叉验证**：单 agent，原全量测试加本轮旧版失败／修复版通过对照。真实片库入库的长期运行效果暂未核实。

## ⛔ 普通读取抢先替换未收录基线，成功回调漏报（2026-11-19 复现）

- **环境与交叉验证**：Node 22.22.2 / SQLite，本轮单 agent 复验。临时副本使用 `a29fd11^` 的 `src/arrivals.js` 和当前回归用例。
- **报错原文**：来自 Node 测试运行器，临时路径已脱敏。

```text
not ok 1 - 全库同步中读取提示页不吞掉尚未完成提交的入库变化
  failureType: 'testCodeFailure'
  error: |-
    Expected values to be strictly equal:

    0 !== 1

  code: 'ERR_ASSERTION'
  name: 'AssertionError'
  expected: 1
  actual: 0
  operator: 'strictEqual'
  stack: |-
    TestContext.<anonymous> (file://<TEMP_DIR>/test/viewing.test.js:582:10)
```

- **稳定片段**：`全库同步中读取提示页不吞掉尚未完成提交的入库变化`、`ERR_ASSERTION`、`0 !== 1`。
- **错误原因**：中途读取已经看见新片库，把基线写成「已收录」。读取本身不能生成提示，等成功回调到来时，前后两次观察都成了「已收录」，缺失原来那次状态变化。
- **为何不可再采用**：只限制「谁能写提示」仍允许普通读取消耗变化。没有抛出业务异常，页面看起来只是没有新提示。
- **替代方案**：按上方条目保留这条基线，成功回调核验后再更新。
- **判定时效**：适用于分阶段写入且读取会推进基线的旧实现。同步若改为一次性发布快照，仍应保留这个回归用例来验证由谁消费状态变化。
