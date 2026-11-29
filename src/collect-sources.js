// 多源采集入口（docs/DESIGN.md §8）
//   node src/collect-sources.js --source racingpost [--countries GB,IRE|all] [--tracks Carlisle]
//                               [--limit N] [--no-pedigree] [--no-silk] [--dates 2026-10-22,...] [--force]
// 落盘：data/races/{date}/{源前缀}-{trackId}.json.gz（gzip 压缩）+ manifest.dates[date][sourceKey]
import fs from "node:fs";
import path from "node:path";
import { readGz } from "./lib/bundle.js";
import { guardOverwrite } from "./lib/guard.js";
import { writeDocSafe } from "./lib/write-safe.js";
import { fingerprint } from "./lib/fingerprint.mjs";
import { getSource } from "./sources/registry.js";

const argv = process.argv.slice(2);
const argOf = (k) => (argv.includes(k) ? argv[argv.indexOf(k) + 1] : null);
const SOURCE = argOf("--source") ?? "racingpost";
const COUNTRIES_RAW = argOf("--countries")?.split(",").map((s) => s.trim()).filter(Boolean) ?? ["GB", "IRE"];
// "all" 语义：整串传给适配器（racingpost.js 按字符串 "all" 判定全国家）
const COUNTRIES = COUNTRIES_RAW.includes("all") ? "all" : COUNTRIES_RAW;
const TRACKS = argOf("--tracks")?.split(",").map((s) => s.trim()).filter(Boolean) ?? null;
const LIMIT = parseInt(argOf("--limit") ?? "0", 10);
const PEDIGREE = !argv.includes("--no-pedigree");
const SILK = !argv.includes("--no-silk"); // 彩衣图下载（TJK 一城市几十上百张马主图，先关掉可省请求）
const FORCE = argv.includes("--force");
const DATES = argOf("--dates")?.split(",").map((s) => s.trim()).filter(Boolean) ?? null;

const DATA_DIR = path.resolve("data", "races");
const manifestFile = path.join(DATA_DIR, "manifest.json");

function readJson(file) {
  try {
    return JSON.parse(file.endsWith(".gz") ? readGz(file) : fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

// 文档读取：优先压缩版（.json.gz），兼容旧明文（.json）
function readDoc(base) {
  const gz = `${base}.gz`;
  if (fs.existsSync(gz)) return readJson(gz);
  if (fs.existsSync(base)) return readJson(base);
  return null;
}

function summarize(doc) {
  const runners = doc.races.reduce((n, r) => n + (r.runners?.length ?? 0), 0);
  const decoded = doc.races.filter((r) => r.status === "entries").length;
  return { races: doc.races.length, decoded, runners };
}

// 幂等指纹见 src/lib/fingerprint.mjs（2026-11-29 扩维：骑手/负重/going/raceStage/星级都进指纹，
// 原实现只比 [场次, 头数, 马ID:番号]，导致一天多档也刷不出变化）

const src = await getSource(SOURCE);
console.log(`== source: ${src.id} (${src.label ?? ""})`);

const units = await src.collect({
  countries: COUNTRIES,
  tracks: TRACKS,
  dates: DATES,           // --dates 同时下推给适配器：不传则适配器按自身默认（如 tjk 抓今天+明天）
  limit: LIMIT,
  pedigree: PEDIGREE,
  silk: SILK,
  fs,
  path,
});

const manifest = readJson(manifestFile) ?? { schema: "jbis.race.manifest/v1", updatedAt: null, dates: {} };
let written = 0;
let skipped = 0;

// ---------- 窗口守卫（2026-11-29）----------
// SL 的 racecards 索引只有「英国当天」一份快照，并在英国 00:00 翻页（任意其他日期 URL 一律
// 307 回 /racecards，?date= 被忽略）。一旦调度漂过午夜，前一日的英国卡就永久抓不到 ——
// 11-23 与 11-28 两次整批丢失都是这个形态，而且当时没有任何报警。
// 这里把「产出日期早于英国当天」显式报出来（GitHub Actions 会把 ::warning:: 收进摘要）。
// 反向不报：产出日期晚于英国当天属正常（美加夜场按 SL 标签落到次日目录）。
if (units.length) {
  const ukToday = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/London" }).format(new Date());
  const stale = [...new Set(units.map((u) => u.date).filter((d) => d < ukToday))];
  if (stale.length) {
    console.log(
      `::warning::本轮产出日期 ${stale.join(",")} 早于英国当天 ${ukToday} —— 已跨过英国午夜，前一日的卡可能已永久丢失`
    );
  }
}

for (const { date, file, doc } of units) {
  if (DATES && !DATES.includes(date)) continue;
  const base = path.join(DATA_DIR, date, file);          // .../rp-{trackId}.json
  const file2 = `${base}.gz`;                            // 压缩落盘
  const existing = readDoc(base);
  // 采集失败会产出空壳/腰斩文档，不允许覆盖已完整的旧文档（见 lib/guard.js）
  const guard = guardOverwrite(existing, doc, { partial: LIMIT > 0 || !!TRACKS, force: FORCE });
  const keepExisting = guard.keep;
  const identical = !FORCE && existing && fingerprint(existing) === fingerprint(doc);
  const same = identical || keepExisting;

  const key = doc.sourceKey;
  manifest.dates[date] = manifest.dates[date] || {};
  let writtenDoc = doc;
  if (same) {
    skipped++;
    if (keepExisting) {
      console.log(
        `[keep] ${date} ${file} ${doc.venue}: 本次 ${guard.fresh} 頭 < 已存 ${guard.existed} 頭（${guard.reason}），保留已存文档`
      );
    } else {
      console.log(`[same] ${date} ${file} ${doc.venue}: ${summarize(doc).runners} 頭`);
    }
  } else {
    fs.mkdirSync(path.dirname(file2), { recursive: true });
    // 字段级「不降级」写盘：本次拿不到的字段（枠番/血统/彩衣/年龄…）一律保留已存值
    const res = writeDocSafe(base, doc, { label: `${date}/${file} ${doc.venue}` });
    writtenDoc = res.doc;
    if (fs.existsSync(base)) fs.unlinkSync(base);        // 旧明文迁移
    written++;
    const s = summarize(writtenDoc);
    console.log(`[ok]   ${date} ${file} ${doc.venue}(${doc.country}): ${s.races} R / ${s.decoded} R 出表 / ${s.runners} 頭`);
  }
  // manifest 记录必须反映「实际落盘的内容」：保留旧文档时按 existing 写，否则按合并后写
  const saved = same ? existing ?? doc : writtenDoc;
  manifest.dates[date][key] = {
    source: doc.source,
    venue: doc.venue,
    country: doc.country,
    scope: doc.scope,
    timeZone: doc.timeZone,
    localTimeZone: doc.localTimeZone,
    ...summarize(saved),
    status: saved.races.some((r) => (r.runners?.length ?? 0) > 0) ? "ok" : "pending",
    // capturedAt 只在「本轮真的重写了这份文档」时刷新：内容未变（same）就沿用已存值，
    // 否则一天多档会把 manifest 刷成「每次都不一样」→ 产生空提交与空部署（2026-11-29）
    capturedAt: same ? existing?.capturedAt ?? new Date().toISOString() : new Date().toISOString(),
  };
}

// 没有任何文档被改写 → manifest 不落盘：避免「内容没变但 updatedAt 变了」驱动的空提交/空部署。
// 注意这条收尾行必须照常打印（CI 用 grep '^manifest -> ' 判定采集是否正常收尾）。
if (written === 0) {
  console.log(`manifest -> 未改写（written=0 skipped=${skipped}，本轮无实质变更）`);
} else {
  manifest.updatedAt = new Date().toISOString();
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(manifestFile, JSON.stringify(manifest, null, 2));
  console.log(`manifest -> ${manifestFile}（written=${written} skipped=${skipped}）`);
}
