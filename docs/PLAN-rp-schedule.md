# RP 采集定时档重构方案（A/B/C/D）

> 立项日期：2026-11-29 · 触发事件：2026-11-28 英国卡整批缺失（Newcastle Fighting Fifth Hurdle 等 6 场 456 頭靠手工补采挽回）
> 前例：2026-11-23 英国卡整批缺失（至今未补）

---

## 1. 问题的真实形态

不是"某一场没抓到"，而是**采集档的启动时刻落到了数据窗口之外**。

### 1.1 数据窗口由 SL 的英国时区决定

实测（2026-11-29 02:00，UK 18:00）：

| 探测 | 结果 |
|---|---|
| `/racing/racecards/2026-11-29` | 307 → `/racing/racecards` |
| `/racing/racecards/2026-11-27` | 307 → `/racing/racecards` |
| `/racing/racecards?date=2026-11-29` | 200，但 22 场会议集合与无参版本**完全一致** |
| `pageProps` 键 | `meetings, nextTenRaces, premierRaces, hasError`（无日期入口） |

结论：**SL 没有"按日期取卡"的接口，只有"此刻这一份"**，且这一份在英国 00:00 翻页。

旁证：2026-11-24 的英国卡是在 `2026-11-24T01:29Z`（UK 01:29）才抓到的，而 11-23 的英国卡从那一刻起永久不可见。

### 1.2 漂移是系统性的，不是偶发

`update-rp.yml` cron 定 UTC 14:00，实测启动延迟（git 提交时间反推，13 个样本）：

```
7.8  8.1  8.5  8.7  8.8  8.8  9.1  9.4  9.6  9.8  9.9   小时
中位 8.8h，最坏 9.9h
```

即 14:00 档实际启动在 **22:48（典型）～23:54（最坏）**，距离英国午夜只剩 **0.1～1.2 小时**。
11-23 与 11-28 两次整批丢失，都发生在这个尾巴上。

### 1.3 现状的三道安全网都拦不住这一类失败

| 机制 | 位置 | 拦什么 | 拦不住什么 |
|---|---|---|---|
| `guardOverwrite()` | `src/lib/guard.js` | 空壳 / 腰斩 / 部分采集覆盖完整档 | 本次压根没产出该会议 |
| `writeDocSafe()` | `src/lib/write-safe.js` | 字段级"无值覆盖有值" | 同上 |
| 幂等 `fingerprint()` | `src/collect-sources.js:54` | 重复采集重复写盘 | 同上 |

**缺少的是"今天该采的没采到"这件事本身的报警。**

---

## 2. 目标与非目标

**目标**
1. 任一英国比赛日，**至少有一次采集落在当天的英国白天内**（哪怕 GitHub 漂移 10 小时）。
2. 同一天可重复执行，且重复执行**只做增量**、**不产生空提交与空部署**。
3. 当天数据的变化（退赛、换骑师、负重、going、Timeform 星级）能在后两档被刷新。
4. 丢了也能**当轮发现**（告警），而不是几天后靠肉眼看出来。

**非目标**
- 不追求"比 SL 更早拿到卡片"（不可能，SL 是唯一抓取层）。
- 不改 `raceInstant()` 的跨午夜语义（见 §7 遗留问题，单独立项）。
- 不动 JBIS / TJK / 南美各源（它们各有独立档，不受本方案影响）。

---

## 3. 方案 A —— 把首轮提前（根因修复）

**做法**：`update-rp.yml` 的 cron 由 `0 14 * * *` 改为 `0 5 * * *`。

**为什么是 05:00**
- 英国 11 月末为 UTC+0，05:00Z = UK 05:00。
- 加最坏漂移 9.9h → UK 14:54，**仍在当天**，余量 9 小时。
- 卡片在**前一晚**就已发布（实测：11-27 晚抓到的美国卡含次日整卡；英国卡同样提前发布），05:00 抓不会拿到空壳。
- 对比：14:00 档余量仅 0.1～1.2 小时。

**改动面**：1 行（cron）+ 1 行注释。

**风险**：无。最坏情况是 UK 05:00 抓到的非 runner 名单还不是最终版 —— 由 B 的第二、三档补齐。

**验收**：连续 3 天，`manifest.json` 中当天 GB 会议数与 SL 索引会议数一致。

---

## 4. 方案 B —— 一天三档 + 分区抓取 + 分档并发

### 4.1 档位设计

| 档 | cron (UTC) | 名义 UK 时刻 | 典型实际（+8.8h） | `--countries` | 目的 |
|---|---|---|---|---|---|
| `rp-1` | `0 5 * * *` | 05:00 | 13:48 | `GB,IRE` | **兜底**：确保当天必有一次 |
| `rp-2` | `0 9 * * *` | 09:00 | 17:48 | `GB,IRE,FR` | 非 runner 名单落地后的校正 |
| `rp-3` | `0 12 * * *` | 12:00 | 20:48 | `all` | 全景快照（含美国早场、UAE/SAF 等） |

请求成本（实测日志 `data/logs/requests-20261129.jsonl`）：

| 场景 | 请求数 | 耗时 |
|---|---|---|
| 冷跑 GB+IRE（6 会议 / 45 场 / 456 頭） | 519（彩衣 456 + 血统 202 + 场次页 53 + 索引） | 17 分 20 秒 |
| **暖缓存重跑同一天** | **46**（1 索引 + 45 场次页） | **约 1.5–2 分钟** |

彩衣按 `silk_filename` 缓存、血统按 `horseId` 缓存，命中即返回、不发请求也不 sleep。
三档合计的"场次页"请求 ≈ 45（档1）+ 77（档2，多 4 场法国会）+ 150（档3 全量）≈ 272 次，
对 SL 仍是每小时不足 20 次的量级；墙钟时间摊在三档里，单档最慢约 4 分钟。

### 4.2 三个必须处理的工程细节

**(a) 并发组会吃掉第三档。** 现有 `concurrency: group: pages, cancel-in-progress: false` 让所有采集档共享一个组，GitHub 每组只保留 1 个 pending —— 三档撞在一起时第三个直接丢弃，且不报错。

改法：collect 与 deploy 拆成两个 job。

```yaml
jobs:
  collect:
    concurrency:
      group: rp-${{ github.event.schedule || 'manual' }}   # 每档独立组，互不吞并
      cancel-in-progress: false
    # ... collect / backfill / guard / build / commit ...
    outputs:
      changed: ${{ steps.commit.outputs.changed }}

  deploy:
    needs: collect
    if: needs.collect.outputs.changed == 'true'            # 无变更不部署（配合方案 D）
    environment:
      name: github-pages
    concurrency:
      group: pages                                          # 部署仍然串行
      cancel-in-progress: false
```

注意 `deploy.yml` 的既有教训：**同一个 run 内不允许第二个 job 声明 `github-pages` environment**（会调度失败）。拆成"一个 collect job + 一个 deploy job"只有 deploy job 声明，符合约束；`_site` 通过 `upload-artifact` / `download-artifact` 传递。

**(b) 档位与国家的对应关系。** 用 `github.event.schedule` 分派，避免维护三份 workflow：

```yaml
- id: params
  run: |
    case "${{ github.event.schedule }}" in
      "0 5 * * *")  echo "countries=GB,IRE"     >> $GITHUB_OUTPUT ;;
      "0 9 * * *")  echo "countries=GB,IRE,FR"  >> $GITHUB_OUTPUT ;;
      *)            echo "countries=all"        >> $GITHUB_OUTPUT ;;
    esac
```

**(c) 窗口守卫（新增，B 的核心价值）。** 没有这一条，方案只是"多试几次"，丢档仍然要事后肉眼发现。

在 `src/collect-sources.js` 收尾处比较"产出文档的 date"与"运行时的英国日期"：

```js
const ukToday = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/London" }).format(new Date());
const stale = units.filter((u) => u.date < ukToday).map((u) => u.date);
if (stale.length) console.log(`::warning::本轮产出日期 ${[...new Set(stale)].join(",")} 早于英国当天 ${ukToday} —— 已跨过英国午夜，前一日的卡可能永久丢失`);
```

同时在 CI 的 `Gate on diagnostics` 里把"当天 GB 会议数 < SL 索引会议数"升格为 `::warning::`（不 FAIL，避免夜间正常额度耗尽时误红）。

### 4.3 改动面

| 文件 | 改动 |
|---|---|
| `.github/workflows/update-rp.yml` | cron 三档、job 拆分、`github.event.schedule` 分派、部署 gating |
| `src/collect-sources.js` | 窗口守卫（约 5 行） |
| `src/sources/racingpost.js` | `collect()` 返回 `meetingsSeen` 计数，供覆盖率比对（约 3 行） |

---

## 5. 方案 C —— 把指纹扩成"真增量"

**现状缺陷**：`fingerprint()` 只比 `[场次 no, heads, 马ID:番号]`。

- 退赛：`heads` 会降 → 能触发重写 ✅
- **换骑师 / 负重变化 / going 变化 / Timeform 星级发布 → 不触发**，文档永远停在首档快照 ❌

三档跑下来，你的数据只在"有人退赛"时才会更新。

**改法**：指纹升维到"这张卡的内容身份"。

```js
function fingerprint(doc) {
  const card = [doc.going, doc.surfaceRaw];
  const races = (doc.races ?? []).map((r) => [
    r.no, r.heads, r.startTime, r.raceStage, r.status,
    (r.runners ?? []).map((x) => [
      x.num, x.horse?.id, x.jockey?.name, x.weightRaw,
      x.rp?.status, x.rp?.timeformStars, x.rp?.rating123,
    ]),
  ]);
  return JSON.stringify([card, races]);
}
```

配套：
- 移到 `src/lib/fingerprint.mjs` 并导出（现在是 `collect-sources.js` 内部函数，无法单测）。
- 新增 `test/fingerprint.test.mjs`：覆盖"退赛 / 换骑师 / 星级发布 / 仅 capturedAt 变化"四种用例，确保第 4 种仍判为 same。

**风险**：重写次数上升 → 提交变密。缓解：`writeDocSafe` 的字段级合并保证不会降级；方案 D 保证"没有实质变化就不提交"。

---

## 6. 方案 D —— 没有实质变化就不动 git、不部署

**现状**：即使全部 `[same]`，`manifest.dates[date][key].capturedAt` 仍写 `now`，必然产生一次提交 + 一次 Pages 部署。三档 → 每天 3 次空部署。

**改法**：

1. `collect-sources.js` 收尾：`if (written === 0) { console.log("[noop] 本轮无变更，manifest 未改写"); }` —— 跳过 `manifest.updatedAt` 与整份写盘。
2. workflow 的 `Commit data changes` 步输出 `changed`：

```yaml
- id: commit
  run: |
    git add data/races/ data/pedigree/ data/silks/
    if git diff --cached --quiet; then
      echo "changed=false" >> $GITHUB_OUTPUT
    else
      git commit -m "data: auto collect rp $(date -u +%Y-%m-%dT%H:%MZ)"
      git pull --rebase origin main
      git push origin "HEAD:$GITHUB_REF_NAME"
      echo "changed=true" >> $GITHUB_OUTPUT
    fi
```

3. `deploy` job 以 `changed == 'true'` 为前置条件（见 §4.2a）。

**收益**：典型一天从 3 次提交 / 3 次部署降到 1–2 次；Actions 额度与 Pages 构建都省。

**风险**：`manifest.json` 的 `capturedAt` 语义从"最后一次运行"变为"最后一次有变更的采集"。这更准确，但需同步更新 `docs/DESIGN.md` 里的字段说明。

---

## 7. 实施顺序与组合

四者是叠加关系，不是四选一：

```
A（cron 提前） ── 独立生效，5 分钟可上，先把今晚的坑堵住
  └─ B（三档 + 守卫） ── 依赖 A 的档位设计
       └─ C（扩指纹） ── 让 B 的后两档真正有用
            └─ D（去空提交） ── 让 B 的三档不产生噪音
```

建议分两个提交落地，便于单独回滚：

| 提交 | 内容 | 回滚难度 |
|---|---|---|
| `1` | A + B（含窗口守卫） | 低（配置为主） |
| `2` | C + D + 单测 | 低（纯逻辑，有单测） |

### 验收清单

- [ ] 连续 3 个比赛日，`manifest.json` 里 GB 会议数 = 当天 SL 索引会议数（脚本核对）
- [ ] 同一天第二次运行：请求 46 次左右、耗时 < 3 分钟、输出 `[same]` 或 `[noop]`
- [ ] 无变更的档：不产生 commit、不触发 Pages 部署
- [ ] 故意注入一次"换骑师"（改 SL 数据或单测）→ 文档被重写且只改该字段
- [ ] 窗口守卫：把系统时间模拟到 UK 00:30 跑一次 → 出现 `::warning::` 且不写脏数据
- [ ] `npm test` 全绿（现有 6 个测试文件 + 新增 fingerprint 测试）

---

## 8. 遗留问题（本方案不处理，建议单独立项）

**SL `race.date` 的语义与 `docs/DESIGN.md §8.2` 的声明不一致，二者必有一错。**

2026-11-29 02:00（UK 18:20）实测同一个 Del Mar 会议：

| 场次 | 英国钟面 | 当地钟面 | SL `race.date` |
|---|---|---|---|
| R1–R7 | 20:30–23:35 | 12:30–15:35（当地 11-28） | **11-28** |
| R8–R9 | 00:05–00:35 | 16:05–16:35（当地 11-28） | **11-29** |

同一场地、同一当地日期，SL 却给出两个标签 —— 这说明 `race.date` 是**英国日历日**，而 `DESIGN.md §8.2` 写的是"场地当地比赛日"。

若标签确为英国日，则 `raceInstant(dateLabel, time, courseTz)` 里"用场地时区反推、找 shift 0/1"的算法对跨午夜场次会**多推一天**：

- 现存证据：`data/races/2026-11-28/rp-99.json.gz`（Charles Town）`race.date=2026-11-28`，但 `startTimeInstant=2026-11-29T00:00Z`，`startTimeLocal=19:00`。
- 要么标签应读作"当地 11-28"（则 instant 正确、今日索引标签是 SL 行为变化），要么标签是英国日（则 instant 偏一天）。
- 二者必有一错，**影响所有英国午夜后开跑的北美场次**（Charles Town / Remington / Del Mar 后段 / Woodbine 后段）。

建议单开一次审计：取 3 个已知真实开跑时刻的美国场次（可用赛果页的官方时间）反推，确定标签语义后再决定是改 `raceInstant()` 还是改文档。**不要混进本方案的改动里**，否则排查时会分不清是调度改动引入的还是本来就有的。

---

## 附：本方案不采用的选项

| 选项 | 否决理由 |
|---|---|
| 按赛区各建一个 workflow（GB / IRE / FR / USA 各一份） | SL 一份索引包含所有国家，拆赛区只省 40% 请求，却要多维护 4 份 workflow；按**时刻**拆、用 `--countries` 控制范围即可 |
| 只用 `--force` 实现"每次全量覆盖" | 绕开 `guardOverwrite`，遇到源站抖动会把完整档洗成空壳（2026-10/11 已发生三例） |
| 外部定时器（cron-job.org）打 `workflow_dispatch` | 最可靠，但要引入 PAT 与第三方依赖；当前三档已能容忍单档丢失，暂不需要 |
| 三档全跑 `--countries all` | 后两档主要目的是校正 GB/IRE，全量跑徒增 3 倍请求（约 150 场次页/档） |
