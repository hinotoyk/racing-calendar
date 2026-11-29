# netkeiba 出馬表（出走表）可行性探索 · JRA + NAR

> 探索日期 2026-11-29 · 样本：本地 `data/races/` 已入库的 JBIS 卡片（11-06 ~ 12-02，15 个场地）
> 复现：`NODE_USE_ENV_PROXY=1 npm run probe:nk-shutuba -- --dates 2026-12-01 --tracks 211 --per-track 0`
> 结论一句话：**URL/race_id 全都能从 JBIS 已有的「日期 + 场地 + R」推出来，JRA 与 NAR 都验证通；但 netkeiba 出馬表本身缺「父 / 母父 / 前走」，所以它是"可锚定"，不是"可替代"。**

> **落地状态（2026-11-29 同日实施）**：方案 A 已进主链路 —— `src/lib/nk-anchor.js`（出馬表期写 `nkRaceId`）、`src/backfill-nk-anchor.js`（存量补锚定）、`collect-results.js` 改读卡片 id、`listMapOf` 主口换 `race_list_sub`；顺带修掉 `parse-nk-result.js` 把表尾「レコード」行当马匹的 bug（无馬番一律丢弃）。已回填 **11-21 / 11-22 / 11-28 共 72 场中央结果**（原估"144 场"是把 6 个场地日错按 12 场/日 ×2 算了；地方那两个场地日当天并不缺）+ 当日 45 场已完赛场次。详见 §10。

---

## 1. 结论速览

| 问题 | 答案 |
| --- | --- |
| 地方（NAR）能不能 0 请求推出 netkeiba 出馬表？ | **能**。`YYYY + jyo(2) + MMDD + RR`，14 个场地实测全命中（含帯広ばんえい jyo=65） |
| 中央（JRA）能不能 0 请求推出？ | **不能**。race_id 含「開催回・日目」，需 1 请求/日 的日级列表口 `race_list_sub.html?kaisai_date=` |
| 现有「JBIS 页眉解析回/日」还能不能用于赛前？ | **不能**。JBIS 只在**赛后**才在 `<title>` 渲染「N回 ○○ M日」，赛前/当日页眉只有场地名（实测 11-23 有、11-29/11-30/12-05 无） |
| netkeiba 出馬表字段够不够替换 JBIS？ | **不够**。缺 父 / 母父 / 前走 / 血统 / 马主 / 生产者；多出 馬体重、予想/単勝オッズ、人気 |
| 推荐做法 | **JBIS 仍作卡片主源，采集时把 `nkRaceId` 写进卡片**（地方 0 请求、中央 1 请求/日），让结果/赔率/体重全部按同一 id 对齐 |

---

## 2. race_id 结构（netkeiba 12 位）

```
地方 NAR：YYYY + jyo(2) + MM + DD + RR      例 202636120101 = 2026-12-01 水沢 1R
中央 JRA：YYYY + jyo(2) + 回(2) + 日(2) + RR 例 202605050801 = 5回東京8日 1R = 2026-11-29 東京1R
```

- 场地码映射已在 `src/race-config.js::NK_JYO`（JBIS 210/211/…→ 35/36/…、246→65），`src/lib/nk-race-id.mjs` 已实现构造与分流（`nar.netkeiba.com` / `race.netkeiba.com`）。
- 中央场地码 = JBIS 码 − 100（`centralJyo()`），已验证 105 東京→05、108 京都→08、106 中山→06、107 中京→07。

---

## 3. 三个 id 来源的实测对比

| 来源 | 请求成本 | 何时可用 | 实测 |
| --- | --- | --- | --- |
| ① 地方直接构造 `raceIdOf()` | **0** | 任意时刻（页面未发布时返回 200 空壳，title 无赛事名） | 14 场地 × 多日期 100% 命中 |
| ② JBIS 页眉「回/日」`kaisaiDayOf()` | 1/场地日 | **仅赛后**（当日/未来日期页眉不含回·日） | 11-23 有「5回 東京 6日」；11-29、11-30、12-05、12-06 都没有 |
| ③ 中央日级列表 `race.netkeiba.com/top/race_list_sub.html?kaisai_date=YYYYMMDD` | **1/日** | 开售前后起（D-2 内），历史日期长期可查 | 11-29 返回 24 个 id（東京 12 + 京都 12）；11-22/11-28 现在各 24 个；12-05（D+6）为空 |

> 列表口只列中央，不列地方；地方走 ①，两者互补，正好覆盖全部日本场次。
> `db.netkeiba.com/race/list/{date}/` 在本机被 403（WAF），不要用它做枚举口。

---

## 4. 覆盖实测（2026-11-06 ~ 12-02）

| 口径 | 场次 | 可走（venue+头数+马名一致） | 马名命中 |
| --- | --- | --- | --- |
| 抽样（每场地 1R+2R） | 64 | **64（100%）** | 676/676（100%） |
| NAR 整日（12-01 水沢/大井/金沢） | 36 | **36（100%）** | 390/390（100%） |
| JRA 整日（11-29 東京） | 12 | 12（100%，JC 见 §6.3） | 170/176（96.6%） |

已验证场地（15 个 + 帯広手工验证 = 全部现役）：

- 中央：東京 105、京都 108
- 地方：門別 236、盛岡 210、水沢 211、浦和 218、船橋 219、大井 220、川崎 221、金沢 222、笠松 223、名古屋 224、園田 227、高知 231、佐賀 232、帯広 246（ばんえい，jyo 65，页面结构与平地不同但解析器通吃）

未覆盖：姫路 226、福山 228（2026 年无開催）。

发走时刻 62/64 与 JBIS 完全一致，2 场差 1~6 分钟（netkeiba 显示实际发走，JBIS 显示预定），**不可用作 id 校验的硬条件**。

---

## 5. 字段对照：JBIS 卡片 vs netkeiba 出馬表

| 站点列（截图） | JBIS | netkeiba 出馬表 | 说明 |
| --- | --- | --- | --- |
| 场次 / 比赛名 / 赛道 / 距离 | ✔ | ✔ | netkeiba `RaceData01/02`，距离写法「ダ1600m」 |
| 发走时间 | ✔ | ✔ | 两者偶有 ±1~6 分差 |
| 馬番 / 枠 | ✔ | ✔ | 两边同号，可直接按馬番对齐 |
| 馬名 | ✔ | ✔ | 外国馬例外，见 §6.3 |
| 性齢 / 斤量 / 騎手 / 厩舎 | ✔ | ✔ | 厩舎含所属（美浦/栗東/岩手…） |
| **父 / 母父** | ✔ | ✘ | **netkeiba 出馬表页没有血统**，要 db 马页 1 请求/匹 |
| **前走** | ✔（含着顺/时计/马体重） | ✘ | 出馬表页无前走 |
| 馬主 / 生産者 / セリ価格 | ✔ | ✘（马主页有） | 现流程已从 netkeiba 马页补彩衣，可顺带 |
| 彩衣 | ✘（靠 netkeiba 马主图补） | ✘（出馬表只有枠色） | 现状已是「JBIS 卡片 + nk 彩衣」混合 |
| **馬体重** | ✘ | ✔ 仅开赛日 | 赛前抓不到 |
| **オッズ / 人気** | ✘ | ✔ 分区 | NAR = 予想オッズ（发布即有）；JRA = 単勝，开售后才有，赛后页面会清空 |
| 取消 / 除外 | ✔ | ✔（`tr.HorseList Cancel`） | 头数口径一致 |

> 判读：站点核心卖点是「按 父 / 父父 / 母父 筛选分组」，这三列只有 JBIS 一次性给全 —— 全量换源等于把 1 请求/场地日 变成 ~1 请求/匹（≈700/日），不划算。

---

## 6. 解析踩坑（已在新解析器里处理）

### 6.1 取消行不是普通行
`<tr class="HorseList Cancel">`，马名 `<a title="">`（title 为空，名字在链接文本里）。
按 `<tr class="HorseList">` 精确切会把它并进上一匹马，导致「头数对、马名少 1」。→ 用 `<tr class="HorseList` 前缀切，名字取 `title || 文本`。

### 6.2 页面下部还有别的表
JRA 页有 `table_dummy_*` 占位行和「予想オッズ」表，都带 `tr.HorseList`，会多出 2~6 行假数据。
→ 先截 `table`：JRA `<table class="Shutuba_Table … ShutubaTable">`、NAR `<table class="RaceTable01 ShutubaTable">`，再切行。

### 6.3 外国馬：JBIS 罗马字 vs netkeiba 片假名
11-29 東京12R ジャパンC：JBIS `Ombudsman / Calandagan / MinnieHauk / Teao / Goliath / EthicalDiamond`，netkeiba `オンブズマン / カランダガン / …`，马名匹配 12/18。
→ **关联必须先按馬番，再按马名做二次校验**（结果层 `collect-results.js` 已是这个顺序，出馬表层若换源也要照做）。

### 6.4 页面时窗
- NAR：D+3 起可抓（11-29 抓 12-02 ✓、抓 12-03 ✘）；与 JBIS「地方 ≈ 前日」基本同步。
- JRA：列表口在 D-2 内才有 id；更早返回空壳（200，无赛事名）。
- 未发布时构造出的 URL 返回 **200 + 空页**（不是 404）→ 判空要看 title 是否含场地名 / 行数是否为 0，不能只看状态码。

---

## 7. 三套方案

### 方案 A（推荐）· JBIS 卡片 + netkeiba 锚定
采集 JBIS 卡片时同步解析 `nkRaceId` 写进卡片顶层（`schema` 不变，加字段）：

```json
{ "date":"2026-11-29", "track":"105", "scope":"central",
  "nkRaceId":"202605050801", "nkIdVia":"list",   // list | built
  "nkIds":[{"no":1,"id":"202605050801"}, …] }
```

- 中央：每天 1 请求 `race_list_sub`（11-29 一次拿 24 个 id），按 `jyo:R` 对号入座；取不到就留空，下轮补。
- 地方：`raceIdOf()` 直接构，**0 请求**。
- 落点：`src/collect-races.js` 写卡片处（`capturedAt` 附近）；解析/构造复用 `src/lib/nk-race-id.mjs`。
- 收益：
  1. 结果层不再依赖 JBIS 页眉与枚举时机（见 §8 的真实故障），`collect-results.js` 直接读 `nkRaceId`；
  2. 同一 id 贯穿「出馬表 → 结果 → 赔率」，赛后无需重新锚定；
  3. 想加赔率/馬体重时，只在开售后按 id 补抓，不影响主链路。
- 成本：中央 +1 请求/日（≈ 0.3% 的现有出站量）。

### 方案 B · netkeiba 全量当日本主源
技术可行（本文已验证），但要接受：
- 父/母父/前走 三列丢失，或每匹马再抓 db 页（1 请求/匹，且 EUC-JP + WAF 风险）；
- 请求量 12 场/场地日 × 场地数 ≈ 10 倍；
- 外国馬名字还要额外映射表。
→ 除非产品决定砍掉血统筛选，否则不建议。

### 方案 C · A + 按需赔率层
在 A 之上加 `collect-nk-odds.js`：开售前后按 `nkRaceId` 抓出馬表，只取 `odds/ninki/bodyWeight` 落 `data/odds/{date}/{track}.json`，构建时按 `raceKey|馬番` 合并。属于增量，可后置。

---

## 8. 顺带发现：JRA 结果 11-22 / 11-28 两天缺失（真实故障）

- 现象：`data/races/2026-11-22|11-28/105,108` 卡片齐全（各 12 场），但 `data/results/` 下同两天**没有 105/108**（只有地方 211/231/232）。
- 根因链：
  1. `collect-results.js::kaisaiDayOf()` 读 JBIS 页眉 `(\d+)回\s*\S+?\s*(\d+)日` —— 该文本**只在赛后渲染**，赛前/当日为空 → `kd=null`；
  2. 中央 `raceIdOf()` 无 回/日 返回 `null` → 走枚举口；
  3. 枚举口（`db.netkeiba.com/race/list/`）当天较晚才列中央，且本机 403 → 拿不到 → `noid` 跳过；
  4. 结果任务只回看 2 天，错过就永久丢失。
- 验证：现在用列表口查 11-22 / 11-28 各能拿到 24 个 race_id（如 11-28 東京1R = `202605050701`），结果页 `All_Result_Table` 正常 → **数据源没问题，是 id 解析路径的问题**。
- 修复：按方案 A 把 `nkRaceId` 落到卡片即可根治；历史缺失用「补锚定 → 回填结果」两步补（见 §10）。

---

## 9. 复现与产物

```bash
# 单场
NODE_USE_ENV_PROXY=1 npm run probe:nk-shutuba -- --dates 2026-12-01 --tracks 211 --per-track 0
# 跨场地抽样（64 场，约 70 秒）
NODE_USE_ENV_PROXY=1 npm run probe:nk-shutuba -- \
  --dates 2026-11-29,2026-11-30,2026-12-01,2026-12-02,2026-11-27,2026-11-12,2026-11-13,2026-11-10,2026-11-06 \
  --per-track 2 --json .workbuddy/probe/report-final.json
```

- 探测脚本：`src/probe-nk-shutuba.js`（不写 `data/`，只读本地卡片 + 打 netkeiba）
- 解析器（可复用）：`src/lib/parse-nk-shutuba-card.js` —— 一页解析出 `title/raceName/startTime/kaisai/venue/dayNo/surface/distance/heads/runners[]`，runners 含 `waku,num,nkId,name,sexAge,carried,jockey,belongs,trainer,bodyWeight,bodyDelta,odds,ninki,cancel`
- 报告：`.workbuddy/probe/report-final.json`、`full-jra.json`、`full-nar.json`

出站口径：netkeiba 需浏览器 UA（`src/lib/fetch.js::BROWSER_UA`），本机需 `NODE_USE_ENV_PROXY=1`（或 `RC_NK_PROXY`）；探测脚本默认 900ms 间隔。

---

## 10. 落地记录（2026-11-29）

| 改动 | 文件 | 说明 |
| --- | --- | --- |
| 出馬表期锚定 | `src/lib/nk-anchor.js`（新） | `attachNkRaceIds(doc)`：地方 0 请求、中央 1 请求/日；写 `races[].nkRaceId` + `nkAnchor{scope,via,ids,missing,at}`；枚举失败只留 null，不抛错 |
| 接进采集主链路 | `src/collect-races.js` | 落盘前调用（`--no-nk-anchor` 可关）；`fp()` 加入 `nkRaceId`，老卡片首次补 id 会触发一次重写 |
| 结果层改读卡片 | `src/collect-results.js` | `anchorOf()` 优先级 `卡片 → 枚举口 → 构造`；有锚定时连 JBIS 页眉请求都省掉；`listMapOf()` 主口换成 `race_list_sub`（`db.*` 403 不再白等） |
| 存量补锚定 | `src/backfill-nk-anchor.js`（新） | `npm run backfill:nk-anchor -- --dates\|--until\|--days`，只写两个锚定字段 |
| 结果解析护栏 | `src/lib/parse-nk-result.js` | `All_Result_Table` 表尾「レコード/ラップ」行无馬番却像名次 → 一律丢弃（11-22 東京12R 曾被判 partial 丢库） |
| 结果落盘不再截断 | `src/collect-results.js` | 写盘前并入已有 `raceKey`：`--limit`/部分失败/中途重跑不再把整份结果文件覆写成少数几场（实测 `--limit 2` 曾把 12 场写成 2 场） |
| 出馬表解析器 | `src/lib/parse-nk-shutuba-card.js`（新） | JRA/NAR/ばんえい 三套页面整页解析，`cancel` 标记取消行 |
| 测试 | `test/nk-anchor.test.mjs`（新，已接入 `npm test`） | 双模板解析、取消行、附表污染过滤、race_id 构造、锚定幂等与"空值不覆盖" |

实测结果：

- 补锚定：**19 张卡片 / 221 个 id**（3 个中央场地日各 1 请求，地方 0 请求）。
- 回填结果：`11-21`（福島/京都 24 场）、`11-22`（東京/京都 24 场）、`11-28`（東京/京都 24 场）= **72 场 / 1003 头**，全部 `via=card`，`noid=0`；另补当日 `11-29` 已完赛 **45 场**（未完赛场次由定时档继续补齐）。
- 唯一失败场次：11-22 東京12R 判 `partial（名次缺号 3）` —— 根因是表尾多一行「1,406.8m」被当马匹；修掉护栏后重跑 12/12 通过。
- `npm test` 全绿（新增第 8 个测试文件）；`verify-results.js` 对上述日期 0 报警。
