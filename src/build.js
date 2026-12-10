// 站点构建（docs/DESIGN.md §5、§6）
// site/ + data/races → _site；生成派生 JSON（derived/，字典包）与每周 Excel（excel/）
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { execSync } from "node:child_process";
import { buildXlsx } from "./lib/xlsx.js";
import { readGz } from "./lib/bundle.js";
import { assertRoundTrip, packRows, unpackRows } from "./lib/rows-codec.mjs";
import { normalizeHorseName } from "./lib/horse-name.mjs";
import { loadHomonym } from "./lib/homonym.js";
import { sireSireOf } from "./lib/siresire-lookup.mjs";
import { answerOf } from "./lib/horse-lookup.js";
import { abnormalMeta, ABNORMAL_FINISH_RE } from "./lib/abnormal-finish.js";
import { countryGroupOf, LEVELS, TRACK_CENTRAL, TRACK_LOCAL, klassToLevel, scopeOfVenue } from "./race-config.js";
import { shutubaUrlOf, resultUrlOf } from "./lib/nk-race-id.mjs";

// CLI 覆盖（fixture/测试用）：node src/build.js --data-dir <dir> --out-dir <dir>
const optVal = (k) => {
  const i = process.argv.indexOf(k);
  return i > 0 ? process.argv[i + 1] : null;
};
const DATA_DIR = path.resolve(optVal("--data-dir") ?? path.join("data", "races"));
const SITE_DIR = path.resolve("site");
const OUT_DIR = path.resolve(optVal("--out-dir") ?? "_site");
const RESULTS_DIR = path.resolve(optVal("--results-dir") ?? path.join("data", "results"));
const DERIVED = path.join(OUT_DIR, "derived");
const XL_DIR = path.join(OUT_DIR, "excel");

const WEEKDAY = ["日", "月", "火", "水", "木", "金", "土"];

function weekdayOf(date) {
  return WEEKDAY[new Date(date + "T00:00:00Z").getUTCDay()];
}

// 源标识：canonical race.card/v2 带 source id；JBIS 旧卡片（v1）的 source 字段是 URL → 视为 jbis
function sourceOf(doc) {
  const s = doc.source;
  return s && !String(s).includes("/") ? s : "jbis";
}

function isoWeek(date) {
  const d = new Date(date + "T00:00:00Z");
  const day = (d.getUTCDay() + 6) % 7;
  const thu = new Date(d);
  thu.setUTCDate(d.getUTCDate() - day + 3);
  const week = 1 + Math.round((thu - new Date(Date.UTC(thu.getUTCFullYear(), 0, 1))) / 604800000);
  return { key: `${thu.getUTCFullYear()}-W${String(week).padStart(2, "0")}` };
}

function readJson(file) {
  // 源文档支持 .json（旧）与 .json.gz（压缩落盘）
  return JSON.parse(file.endsWith(".gz") ? readGz(file) : fs.readFileSync(file, "utf8"));
}

// 场地口径：日本源按场馆名单 → JRA/NAR；海外源（racingpost / tjk …）→ 国家组码（GB/IRE/FR/USA/TUR…）
// 判据用 doc.scope 而不是 source id：新增海外源不必再回来改这一行
function scopeOfDoc(doc) {
  if (doc.scope === "overseas") return countryGroupOf(doc.country);
  return sourceOf(doc) === "racingpost" ? countryGroupOf(doc.country) : scopeOfVenue(doc.venue);
}

function listDates() {
  if (!fs.existsSync(DATA_DIR)) return [];
  return fs
    .readdirSync(DATA_DIR)
    .filter((n) => /^\d{4}-\d{2}-\d{2}$/.test(n))
    .sort();
}

const docFilesOf = (date) =>
  fs
    .readdirSync(path.join(DATA_DIR, date))
    .filter((f) => f.endsWith(".json") || f.endsWith(".json.gz"))
    .filter((f) => f !== "manifest.json")
    .sort();

// 结果层（docs/RESULTS.md §4.2）：data/results/{date}/{track}.json → 按 raceKey|马番 建索引
// 主 rows 直接合并着顺等字段（页面/Excel 共用），另导出 results-{date}.json 供外部只读消费。
function resultsOf(date) {
  const dir = path.join(RESULTS_DIR, date);
  if (!fs.existsSync(dir)) return null;
  const byKey = new Map();
  const races = [];
  // 人气派生用：raceKey → [{ key, odds }]。部分源站（San Isidro / 智利官方 API）只发单胜赔率、
  // 不直接给「人气」栏，而单胜人气本义就是「同场按单胜赔率由低到高排名」，故可无损派生。
  const oddsByRace = new Map();
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith(".json")).sort()) {
    const doc = readJson(path.join(dir, f));
    if (!doc?.races) continue;
    for (const race of doc.races) {
      races.push({
        raceKey: race.raceKey, nkRaceId: race.nkRaceId, no: race.no,
        heads: race.resultHeads ?? race.joined ?? 0, runners: race.runners?.length ?? 0,
      });
      for (const r of race.runners ?? []) {
        const ab = abnormalMeta(r.finish);
        byKey.set(`${race.raceKey}|${r.num}`, {
          finish: r.finish ?? null,
          // 异常态中文全称 / 说明 / 样式 / 判定依据 → 主表徽标与 hover 提示
          resultLabel: ab?.label ?? null,
          resultDesc: ab?.desc ?? null,
          resultAbClass: ab?.cls ?? null,
          resultReason: r.abnormalReason ?? (ab ? "源站着顺栏原值" : null),
          resultTime: r.time ?? null,
          resultMargin: r.margin ?? null,
          resultPop: r.pop ?? null,
          resultOdds: r.winOdds ?? null,
          resultLast3f: r.last3f ?? null,
          resultBody: r.bodyWeight ?? null,
          nkRaceId: race.nkRaceId ?? null,
          nkId: r.horse?.nkId ?? null,
        });
        if (r.pop == null && r.winOdds != null && Number.isFinite(+r.winOdds) && +r.winOdds > 0) {
          const k = `${race.raceKey}|${r.num}`;
          if (!oddsByRace.has(race.raceKey)) oddsByRace.set(race.raceKey, []);
          oddsByRace.get(race.raceKey).push({ key: k, odds: +r.winOdds });
        }
      }
    }
  }

  // 人气派生（宁缺勿错）：同一场次内按单胜赔率升序排名；并列赔率并列人气。
  // 只在赔率覆盖「本场结果行」≥ 80% 时启用 —— 覆盖不全时排名会整体前移，宁可留空。
  for (const [raceKey, list] of oddsByRace) {
    const raceRowCount = races.find((x) => x.raceKey === raceKey)?.runners ?? list.length;
    if (list.length < Math.max(2, Math.ceil(raceRowCount * 0.8))) continue;
    const sorted = [...list].sort((a, b) => a.odds - b.odds);
    let rank = 0;
    let prev = null;
    sorted.forEach((x, i) => {
      if (prev === null || x.odds !== prev) rank = i + 1;
      prev = x.odds;
      const hit = byKey.get(x.key);
      if (hit && hit.resultPop == null) hit.resultPop = rank;
    });
  }
  return { byKey, races };
}

// 单条出馬 → 扁平行（页面表格与 Excel 共用）
// 时区：canonical race.card/v2 带 startTimeTz/startTimeInstant；JBIS 旧卡片无该字段，
//       按 JST（+09:00）缺省补齐 —— 两口径（展示/场地）对 JBIS 一致。
// SL 赛道段（racecard URL 的第二段）：优先从采集时的真实 URL 里切
// （.../racecards/{date}/{course}/racecard/...），与源站口径完全一致；
// 兜底 doc.track——但部分源存的是课程代码（NMK/STH/CAR 大写三字码），不能直接用；
// 都取不到才退回 `x`（末段假 slug 实测可用，赛道段不行）。
function slCourseOf(doc) {
  const m = String(doc.sourceUrl ?? "").match(/\/racecards\/\d{4}-\d{2}-\d{2}\/([^/]+)\/racecard\//);
  if (m) return m[1];
  const t = String(doc.track ?? "");
  return /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(t) ? t : "x";
}

function rowOf(doc, race, r) {
  const [y, m, d] = doc.date.split("-");
  const country = doc.country ?? (doc.scope === "central" || doc.scope === "local" ? "JPN" : null);
  const instant =
    race.startTimeInstant ??
    (race.startTime && /^\d{1,2}:\d{2}$/.test(race.startTime) ? `${doc.date}T${race.startTime}:00+09:00` : null);
  return {
    date: doc.date,
    weekday: weekdayOf(doc.date),
    scope: scopeOfDoc(doc),
    level: klassToLevel(race.klass),
    source: sourceOf(doc),
    country,
    track: doc.track,
    venue: doc.venue,
    raceNo: race.no,
    startTime: race.startTime,
    startTimeTz: race.startTimeTz ?? "Asia/Tokyo",
    startTimeInstant: instant,
    raceName: race.name,
    klass: race.klass,
    klassGroup: race.klassGroup,
    grade: race.gradeTag,
    surface: race.surface,
    distance: race.distance,
    heads: race.heads,
    // 枠番只在日本赛马存在（JRA/NAR）；海外源的「mandil/马牌号」是马号不是枠，
    // 一律输出 null —— 否则前端会把 1~8 号牌当枠色上色，读成假分组。
    frame: country === "JPN" ? r.frame : null,
    num: r.num,
    horseId: r.horse?.id ?? null,
    horseName: r.horse?.name ?? null,
    horseNameEn: r.horse?.nameEn ?? null,
    horseCountry: r.horse?.country ?? null,
    sex: r.sex,
    age: r.age,
    color: r.color,
    // 彩衣：站点根相对路径（data/silks/{ownerId}.gif，采集时按马主落盘）；null = 无登记/未覆盖
    silk: r.silk?.url ?? null,
    jockey: r.jockey?.name ?? null,
    weight: r.weight,
    trainer: r.trainer?.name ?? null,
    belongs: r.belongs,
    owner: r.owner?.name ?? null,
    breeder: r.breeder?.name ?? null,
    sire: nameWithCountry(r.sire),
    sireSire: nameWithCountry(sireSireOf(r)),
    dam: r.dam?.name ?? null,
    bms: nameWithCountry(r.bms),
    raceKey: race.raceKey,
    // netkeiba 比赛页跳转用：卡片采集期锚定（docs/DESIGN.md §11.1），老卡片由结果包补
    nkRaceId: race.nkRaceId ?? null,
    // 比赛页链接：RP = Sporting Life racecard（raceKey 即 race id；末段 slug 可任意，实测 `x` 可用）。
    //   **赛道段必须真实 slug**（doc.track，如 happy-valley / woodbine）——写成 `x` 会兜回当日
    //   racecards 列表而不跳到具体场次；与 sl-result.mjs 的 /results/{date}/{slug}/{id}/x 同一口径。
    // TJK = 当日城市节目页 + 场次锚点（#raceId）；
    // JBIS = 比赛详情页（raceKey 即 URL 路径 20261101/108/01，比日历页直达）——
    //   **仅在日本场次还没有 netkeiba race_id 时作兜底**：有 id 的会在下面「结果合并后」统一改成 netkeiba 页；
    // RA = Form/Acceptances 页 <a name="RaceN"> 锚点；NZ = Meeting-Overview <li id="raceN"> 锚点
    raceUrl:
      sourceOf(doc) === "racingpost" && /^\d+$/.test(String(race.raceKey))
        ? `https://www.sportinglife.com/racing/racecards/${doc.date}/${slCourseOf(doc)}/racecard/${race.raceKey}/x`
        : sourceOf(doc) === "tjk" && doc.sourceUrl && /^\d+$/.test(String(race.raceKey))
          ? `${doc.sourceUrl}#${race.raceKey}`
          : String(race.raceKey ?? "").match(/^\d{8}\/\w+\/\d{2}$/)
            ? `https://www.jbis.or.jp/race/${race.raceKey}/`
            : doc.sourceUrl
              ? doc.sourceUrl +
                (sourceOf(doc) === "racingaustralia"
                  ? `#Race${race.no}`
                  : sourceOf(doc) === "loveracing"
                    ? `#race${race.no}`
                    : "")
              : null,
    // 注：兜底用 doc.sourceUrl（各源官方节目页绝对 URL）——不能用 doc.source（那是源 id
    // 字符串 "jbis"/"laplata"…，会被前端当相对路径拼成本站链接，点击变成站内 404）。
    // 前走（embed「前走」列：比赛名 · 人气 · 着顺）：比赛名/着顺来自出馬表的前 3 走，
    //   人气出馬表没有 → 由 collect-recent-pop 从馬頁競走成績补，按 raceKey 对齐后才采信
    ...lastRunOf(r),
    // 前走预渲染为文本（UI 已不用逐场对象；字典包里字符串远小于对象数组，且仅 Excel 消费）
    recent1: recentText(r.recent?.[0]) || null,
    recent2: recentText(r.recent?.[1]) || null,
    recent3: recentText(r.recent?.[2]) || null,
    dateLabel: `${m}-${d}`,
  };
}

// 血统名字：源里 if 带产地（TJK 的父/母父写成「SUPER SAVER (USA)」，结构上拆成 name + country）
// → 展示口径拼回「名 (国码)」，与 JBIS 表的写法一致；名字本身已带括注时不重复拼。
function nameWithCountry(x) {
  if (!x?.name) return null;
  if (!x.country || /\([A-Z]{2,3}\)$/.test(x.name)) return x.name;
  return `${x.name} (${x.country})`;
}

function lastRunOf(r) {
  const la = r.recent?.[0];
  if (!la) return {};                       // 新馬未出走 → 四个字段全不出现（UI 显示「新馬」）
  const id = r.horse?.id;
  const hit = id ? POP_CACHE.horses?.[id] : null;
  const runs = hit?.runs ?? (hit?.last ? [hit.last] : []);        // last = 旧版单场缓存，兼容
  const run = la.raceKey ? runs.find((x) => x.raceKey === la.raceKey) : null;
  const okPop = run ? run.pop : null;
  if (okPop != null) popHit++;
  else popMiss++;
  return {
    lastRace: la.raceName ?? null,
    lastRank: normLastRank(la.rank),
    lastRaceKey: la.raceKey ?? null,
    lastPop: okPop,
  };
}

// 着順归一：出馬表写作「9着」；除外/中止/取消等保留单字；「**」等占位当无值
function normLastRank(v) {
  const t = String(v ?? "").trim();
  if (!t) return null;
  const m = t.match(/^(\d+)\s*着$/);
  if (m) return m[1];
  if (/^\d+$/.test(t)) return t;
  if (ABNORMAL_FINISH_RE.test(t)) return t;
  return null;
}

function recentText(x) {
  if (!x) return "";
  const course = x.surface ? `${x.surface}${x.distance ?? ""}${x.going ?? ""}` : "";
  const t = [x.time, x.margin != null ? `（${x.margin}）` : ""].join("");
  return [x.date, x.venue, x.raceName, course, t, x.rank].filter(Boolean).join(" ");
}

// ---------- 复制静态资源 ----------
fs.rmSync(OUT_DIR, { recursive: true, force: true });
fs.cpSync(SITE_DIR, OUT_DIR, { recursive: true });
// 字典包编解码模块复制进站点（app.js 以 type=module import；单一出处见 src/lib/rows-codec.mjs）
fs.copyFileSync(path.resolve("src", "lib", "rows-codec.mjs"), path.join(OUT_DIR, "codec.mjs"));
// 马名规范化模块同样复制进站点（app.js 下拉合并/搜索用）
fs.copyFileSync(path.resolve("src", "lib", "horse-name.mjs"), path.join(OUT_DIR, "horse-name.mjs"));
// 原始快照随站点发布（血统缓存除外）
if (fs.existsSync(DATA_DIR)) {
  fs.cpSync(DATA_DIR, path.join(OUT_DIR, "data", "races"), { recursive: true });
}
// 彩衣图（data/silks/，马主去重的小 GIF）随站点发布，行数据里存根相对路径
const SILKS_SRC = path.resolve("data", "silks");
if (fs.existsSync(SILKS_SRC)) {
  fs.cpSync(SILKS_SRC, path.join(OUT_DIR, "data", "silks"), { recursive: true });
}

// embed 组件内容哈希 → embed/manifest.json（docs/DESIGN.md §10「缓存与版本戳」）
//   宿主运行时先读这个小文件，再拼 ?v=<sha1 前 10 位> 插 script：
//   内容不变 → URL 不变 → 浏览器/CDN 缓存命中；改一行 → 哈希变 → 立即取新文件。
//   与宿主站自身的 vite autoVersionPlugin 同一约定（sha1 前 10 位），
//   页面源码不写 ?v=、也禁止手改哈希（手写版本串必然忘记 bump → 线上永远是旧版）。
const EMBED_JS = path.join(OUT_DIR, "embed", "entries-table.js");
if (fs.existsSync(EMBED_JS)) {
  const buf = fs.readFileSync(EMBED_JS);
  const hash = crypto.createHash("sha1").update(buf).digest("hex").slice(0, 10);
  const version = (buf.toString("utf8").match(/var VERSION = "([^"]+)"/) || [])[1] ?? null;
  fs.writeFileSync(
    path.join(OUT_DIR, "embed", "manifest.json"),
    JSON.stringify(
      { file: "entries-table.js", hash, version, bytes: buf.length, builtAt: new Date().toISOString() },
      null,
      2,
    ) + "\n",
  );
  console.log(`[embed] entries-table.js v${version} sha1:${hash} ${buf.length}B → embed/manifest.json`);
}

// 前走人气缓存（src/collect-recent-pop.js 从 JBIS 馬頁競走成績抓；按种马圈定，非全量）
//   命中条件 = 缓存里那条 raceKey 与本行 recent[0].raceKey 一致（马又跑了一场 → 自动判为未命中，不串数据）
const POP_CACHE = (() => {
  try {
    return JSON.parse(fs.readFileSync(path.resolve("data", "recent-pop.json"), "utf8"));
  } catch {
    return { horses: {} };
  }
})();
let popHit = 0, popMiss = 0;

fs.mkdirSync(DERIVED, { recursive: true });

const index = {
  schema: "jbis.race.index/v1",
  generatedAt: new Date().toISOString(),
  dates: [],
  weeks: [],
  venues: [],
  levels: [],
  resultDates: [],
  tracks: { central: TRACK_CENTRAL, local: TRACK_LOCAL },
};
const venueMap = new Map();
const klassMap = new Map();
const weekMap = new Map();

// ---------- 马名别名（canonical 合并） ----------
// canonical = JBIS id（有则）否则归一化名自身；展示名 = 当前行内出现最多的原始写法（原形保留）。
// 数据源：data/pedigree/name-lookup.json（RP 名→JBIS id）+ jbis-sire/jbis-horse 缓存
// （rec.name 出馬表表记 / rec.nameEn 官方英文名 / 各血统引用 {id,name}）。
// 同名异马冲突（同名老马 vs 现役种公马）按优先级解决：
//   3 = jbis-sire.json 键（出馬表里当过「父」= 现役种公马） > 2 = lookup 命中「種」标签 > 1 = 其它；
// 同分先到先得并记日志。
// 注意：本表的「名字→id」只表示**归属**（这个写法最可能指哪匹），不是身份。优先级解决不了的
// 跨语种同名（Silver State(USA) ≠ シルバーステート(JPN)）交给 data/pedigree/homonym.json 裁决，
// 读行时用 pedCanonOf() 把海外那一匹分叉出去（intl: 前缀），见 docs/DESIGN.md §12。
const homonym = loadHomonym();

function buildAliasDict(nameCounts) {
  const claims = new Map(); // 归一化名 → [{canon, prio, src}]
  let conflicts = 0;
  const conflictNotes = [];
  const readJson = (p) => {
    try {
      return JSON.parse(fs.readFileSync(p, "utf8"));
    } catch {
      return null;
    }
  };

  const pedDir = path.resolve("data", "pedigree");
  const lookup = readJson(path.join(pedDir, "name-lookup.json")) ?? {};
  const jbisSire = readJson(path.join(pedDir, "jbis-sire.json")) ?? {};
  const jbisHorse = readJson(path.join(pedDir, "jbis-horse.json")) ?? {};
  const activeSires = new Set(Object.keys(jbisSire)); // 出馬表里当过「父」的 id = 现役种公马
  const prioOf = (canon, base) => (activeSires.has(canon) ? 3 : base);
  const addClaim = (raw, canon, prio, src) => {
    const k = normalizeHorseName(raw);
    if (!k || !canon) return;
    if (!claims.has(k)) claims.set(k, []);
    const arr = claims.get(k);
    if (arr.some((c) => c.canon === canon)) return;
    arr.push({ canon, prio, src });
  };

  for (const rec of Object.values(lookup)) {
    const a = answerOf(rec); // v2：日系语境的答案（旧字段已不再镜像）
    if (!a?.id) continue;
    const base = a.stallion ? 2 : 1;
    if (rec.name) addClaim(rec.name, a.id, prioOf(a.id, base), "lookup");
    if (a.name) addClaim(a.name, a.id, prioOf(a.id, base), "lookup");
    if (a.sire?.name && a.sire?.id) addClaim(a.sire.name, a.sire.id, prioOf(a.sire.id, 1), "lookup.sire");
  }
  for (const rec of Object.values(jbisSire)) {
    if (rec.name && rec.id) addClaim(rec.name, rec.id, 3, "sire");
    if (rec.nameEn && rec.id) addClaim(rec.nameEn, rec.id, 3, "sire.nameEn");
    if (rec.sire?.name && rec.sire?.id) addClaim(rec.sire.name, rec.sire.id, prioOf(rec.sire.id, 1), "sire.sire");
  }
  for (const rec of Object.values(jbisHorse)) {
    if (rec.name && rec.id) addClaim(rec.name, rec.id, prioOf(rec.id, 1), "horse");
    if (rec.nameEn && rec.id) addClaim(rec.nameEn, rec.id, prioOf(rec.id, 1), "horse.nameEn");
    for (const k of ["sire", "sireSire", "sireDam", "dam", "damSire", "damDam"]) {
      if (rec[k]?.name && rec[k]?.id) addClaim(rec[k].name, rec[k].id, prioOf(rec[k].id, 1), `horse.${k}`);
    }
  }

  const alias = new Map(); // 归一化名 → canonical
  for (const [k, arr] of claims) {
    arr.sort((a, b) => b.prio - a.prio); // 稳定排序：同分保持先到先得
    alias.set(k, arr[0].canon);
    const losers = arr.filter((c) => c.canon !== arr[0].canon);
    if (losers.length) {
      conflicts++;
      conflictNotes.push(
        `${k}: ${arr[0].canon}(${arr[0].src}) 胜 ${losers.map((l) => `${l.canon}(${l.src})`).join(", ")}`
      );
    }
  }

  // 行内写法计数：展示名依据 + 未入库名字的 canonical 兜底（同名异写至少归一化合并）
  const forms = new Map(); // canonical → Map(原始写法 → 行数)
  for (const [raw, n] of nameCounts) {
    const k = normalizeHorseName(raw);
    const canon = alias.get(k) ?? k;
    if (!alias.has(k)) alias.set(k, canon);
    const fm = forms.get(canon) ?? new Map();
    fm.set(raw, (fm.get(raw) ?? 0) + n);
    forms.set(canon, fm);
  }
  const display = {};
  for (const [canon, fm] of forms) {
    display[canon] = [...fm.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], "ja"))[0][0];
  }
  if (conflictNotes.length) console.log(`[alias] 同名异马冲突 ${conflicts} 处（现役种公马优先）:\n  ${conflictNotes.join("\n  ")}`);
  // 同名异马：海外那一匹的 canonical 带 intl: 前缀（见 pedCanonOf），展示名用裁决表里的写法，
  // 前端 displayOf 就不用处理「intl:silverstate」这种内部键
  for (const e of homonym.entries()) {
    if (e.intl?.label) display[`intl:${e.key}`] = e.intl.label;
  }
  return {
    schema: "horse.aliases/v2",
    generatedAt: new Date().toISOString(),
    alias: Object.fromEntries([...alias].sort()),
    display,
    homonym: homonym.toJSON(),
  };
}

const nameCounts = new Map();
const countPedNames = (rows) => {
  for (const r of rows)
    for (const k of ["sire", "sireSire", "bms"]) {
      const v = r[k];
      if (v) nameCounts.set(v, (nameCounts.get(v) ?? 0) + 1);
    }
};

for (const date of listDates()) {
  const files = docFilesOf(date);

  const rows = [];
  const tracks = [];
  for (const f of files) {
    const doc = readJson(path.join(DATA_DIR, date, f));
    tracks.push({
      source: sourceOf(doc),
      country: doc.country ?? null,
      track: doc.track,
      venue: doc.venue,
      scope: scopeOfDoc(doc),
      races: doc.races.filter((r) => r.runners?.length).length,
      runners: doc.races.reduce((n, r) => n + (r.runners?.length ?? 0), 0),
      pending: doc.races.filter((r) => r.status === "pending").length,
    });
    for (const race of doc.races) for (const r of race.runners ?? []) rows.push(rowOf(doc, race, r));
    venueMap.set(`${sourceOf(doc)}:${doc.track}`, {
      source: sourceOf(doc),
      country: doc.country ?? null,
      track: doc.track,
      venue: doc.venue,
      scope: scopeOfDoc(doc),
    });
  }
  if (!rows.length) continue;

  const results = resultsOf(date);
  if (results) {
    for (const r of rows) {
      if (!r.raceKey || r.num == null) continue;
      const hit = results.byKey.get(`${r.raceKey}|${r.num}`);
      if (hit) Object.assign(r, hit);
    }    fs.writeFileSync(
      path.join(DERIVED, `results-${date}.json`),
      JSON.stringify({ schema: "jbis.race.result.bundle/v1", date, total: results.byKey.size, races: results.races })
    );
    index.resultDates.push(date);
    console.log(`[results] ${date} 着顺 ${results.byKey.size} 行 / ${results.races.length} 场 → derived/results-${date}.json`);
  }

  // 比赛名点击落地到 netkeiba：有 race_id 的日本场次一律改指 netkeiba
  //   已出结果 → 结果页（着顺 / 时计 / 返还）；未开赛 → 出馬表页（枠順 / 赔率 / 取消）
  // 海外源（RP/TJK/RA…）不动；没有 race_id 的老场次保留上一段算出的 JBIS 兜底。
  for (const r of rows) {
    if (!r.nkRaceId) continue;
    r.raceUrl = r.finish != null ? resultUrlOf(r.nkRaceId) : shutubaUrlOf(r.nkRaceId);
  }

  for (const r of rows) klassMap.set(r.level, (klassMap.get(r.level) ?? 0) + 1);
  countPedNames(rows);

  rows.sort(
    (a, b) =>
      a.scope.localeCompare(b.scope) ||
      a.track.localeCompare(b.track) ||
      a.raceNo - b.raceNo ||
      (a.num ?? 99) - (b.num ?? 99)
  );

  const label = `${date.slice(5, 7)}-${date.slice(8, 10)}`;
  const bundle = packRows(rows);
  assertRoundTrip(rows, bundle);   // 打包↔解包同构断言，漂移即 build 失败
  fs.writeFileSync(
    path.join(DERIVED, `${date}.json`),
    JSON.stringify({ schema: "jbis.race.rows.bundle/v1", date, weekday: weekdayOf(date), label, tracks, total: rows.length, ...bundle })
  );

  index.dates.push({
    date,
    weekday: weekdayOf(date),
    label,
    races: tracks.reduce((n, t) => n + t.races, 0),
    runners: rows.length,
    tracks,
  });

  const wk = isoWeek(date).key;
  if (!weekMap.has(wk)) weekMap.set(wk, { key: wk, dates: [] });
  weekMap.get(wk).dates.push(date);
}

index.venues = [...venueMap.values()].sort((a, b) => a.track.localeCompare(b.track));
index.sources = [...new Set(index.venues.map((v) => v.source))].sort();
index.levels = LEVELS.map((level) => ({ level, count: klassMap.get(level) ?? 0 }));

// ---------- 马名别名字典落盘（前端下拉/分组合并 + Excel 透视共用） ----------
const aliasDict = buildAliasDict(nameCounts);
const canonOf = (raw) => aliasDict.alias[normalizeHorseName(raw)] ?? normalizeHorseName(raw);
const displayOf = (canon) => aliasDict.display[canon] ?? canon;
// 同名异马的行走分叉：海外行（非 JRA/NAR）的父/母父/祖父命中裁决表时，canonical 加 intl: 前缀，
// 与日本那匹彻底分开（否则「父=シルバーステート」会把美国 Silver State 的子嗣一起捞出来）
const PED_KEYS = new Set(["sire", "sireSire", "bms"]);
const isJpScope = (s) => s === "JRA" || s === "NAR";
const pedCanonOf = (r, raw) => {
  if (!raw) return raw;
  const c = canonOf(raw);
  return homonym.blockedForIntl(raw) && !isJpScope(r.scope) ? `intl:${normalizeHorseName(raw)}` : c;
};
fs.writeFileSync(path.join(DERIVED, "horse-aliases.json"), JSON.stringify(aliasDict));
console.log(
  `[alias] ${Object.keys(aliasDict.alias).length} 别名 / ${Object.keys(aliasDict.display).length} canonical / ` +
    `${Object.keys(aliasDict.homonym).length} 处同名异马裁决 → derived/horse-aliases.json`
);

// ---------- 每周 Excel ----------
const COLS = [
  "日期", "曜日", "区分", "竞马场", "R", "当地时间", "比赛", "比赛条件", "分组",
  "赛道", "距离", "头数", "枠番", "马号", "着顺", "最终人气", "马名", "性龄", "毛色",
  "骑手", "负重", "练马师", "所属", "马主", "生产牧场",
  "父", "祖父", "母", "母父",
  "1前走", "2前走", "3前走",
  "源", "当地时间(基准时刻)",
];
const WIDTHS = [
  11, 5, 6, 6, 4, 6, 22, 8, 6,
  5, 7, 6, 5, 5, 10, 8, 18, 6, 6,
  10, 6, 10, 6, 14, 14,
  14, 14, 14, 14,
  46, 46, 46,
  10, 20,
];

const scopeLabel = (s) => (s === "JRA" ? "JRA" : s === "NAR" ? "NAR" : s || "海外");
const instantOffset = (iso) => (iso ? iso.slice(-6) : ""); // "+01:00"

function pivot(rows, key, label) {
  const m = new Map();
  const ped = PED_KEYS.has(key);
  for (const r of rows) {
    const raw = r[key];
    if (!raw) continue;
    // 同一匹马的不同写法（JBIS 片假名/国码表记 vs RP 英文名）合并统计；同名异马不合并
    const k = ped ? pedCanonOf(r, raw) : canonOf(raw);
    const e = m.get(k) ?? { name: displayOf(k), runners: 0, races: new Set(), jra: 0, nar: 0, overseas: 0 };
    e.runners++;
    e.races.add(`${r.date}/${r.track}/${r.raceNo}`);
    if (r.scope === "JRA") e.jra++;
    else if (r.scope === "NAR") e.nar++;
    else e.overseas++;
    m.set(k, e);
  }
  return {
    name: label,
    rows: [
      ["名称", "出走头数", "比赛数", "JRA", "NAR", "海外"],
      ...[...m.values()]
        .sort((a, b) => b.runners - a.runners || a.name.localeCompare(b.name))
        .map((e) => [e.name, e.runners, e.races.size, e.jra, e.nar, e.overseas]),
    ],
    widths: [26, 10, 10, 8, 8, 8],
  };
}

fs.mkdirSync(XL_DIR, { recursive: true });
const weeks = [];

for (const w of [...weekMap.values()].sort((a, b) => a.key.localeCompare(b.key))) {
  const rows = w.dates.flatMap((d) => {
    const j = readJson(path.join(DERIVED, `${d}.json`));
    return j.v === 1 ? unpackRows(j) : j.rows;   // v1 = 字典包；否则旧版明文 rows
  });
  if (!rows.length) continue;

  const body = rows.map((r) => [
    r.date, r.weekday, scopeLabel(r.scope), r.venue, r.raceNo, r.startTime,
    r.raceName, r.klass, r.klassGroup, r.surface, r.distance, r.heads, r.frame, r.num,
    r.resultLabel ?? r.finish ?? "", r.resultPop ?? "", r.horseName, `${r.sex ?? ""}${r.age ?? ""}`, r.color,
    r.jockey, r.weight, r.trainer, r.belongs, r.owner, r.breeder,
    r.sire, r.sireSire, r.dam, r.bms,
    r.recent1, r.recent2, r.recent3,
    r.source, r.startTime ? `${r.startTime} ${r.startTimeTz}${instantOffset(r.startTimeInstant) ? " " + instantOffset(r.startTimeInstant) : ""}` : "",
  ]);

  const buf = buildXlsx([
    { name: "出走馬", rows: [COLS, ...body], widths: WIDTHS },
    pivot(rows, "sire", "父集計"),
    pivot(rows, "sireSire", "父父集計"),
    pivot(rows, "bms", "母父集計"),
  ]);
  const file = `races-${w.key}.xlsx`;
  fs.writeFileSync(path.join(XL_DIR, file), buf);
  weeks.push({ key: w.key, dates: w.dates, file, runners: rows.length });
  console.log(`[xlsx] ${file} dates=${w.dates.join(",")} rows=${rows.length}`);
}

index.weeks = weeks;
fs.writeFileSync(path.join(DERIVED, "index.json"), JSON.stringify(index));
// GitHub Pages 项目站：禁用 Jekyll 处理（防下划线/特殊文件被吞），且全站均为相对路径，任意 base path 可用
fs.writeFileSync(path.join(OUT_DIR, ".nojekyll"), "");
// 部署版本指纹（2026-11-23 定稿，配 site/yj-version.js 探测模块）：任何更新都走 push main →
// 部署，v 必变；浏览器侧比对 version.json 感知新版 → 清缓存 + 刷新。git 不可用 → 时间戳兜底。
fs.writeFileSync(path.join(OUT_DIR, "version.json"), JSON.stringify({
  v: (() => {
    try { return execSync("git rev-parse --short HEAD").toString().trim(); }
    catch { return "dev-" + Date.now(); }
  })(),
  ts: Date.now(),
}));
console.log(`[build] dates=${index.dates.length} rows=${index.dates.reduce((n, d) => n + d.runners, 0)} -> ${OUT_DIR}`);
if (popHit || popMiss) console.log(`[recent-pop] 前走人气命中 ${popHit} 行 / 未命中 ${popMiss} 行（缓存 ${Object.keys(POP_CACHE.horses ?? {}).length} 匹）`);
