// 历史卡片补 netkeiba race_id 锚定（docs/探索-netkeiba出馬表.md §7 方案 A 的存量修复）
//
// 用途：把「已入库但没有 nkRaceId」的 JBIS 卡片补上 id，让 collect-results 能直接读卡片字段。
//   地方：纯计算，0 请求。
//   中央：1 请求/日（race_list_sub），按 jyo:R 对号入座。
// 只写 nkRaceId / nkAnchor 两个字段，走 writeDocSafe（字段级不降级），不动任何马匹数据。
//
//   node src/backfill-nk-anchor.js --dates 2026-11-21,2026-11-22,2026-11-28
//   node src/backfill-nk-anchor.js --until 2026-11-28        # 该日及以前全部
//   node src/backfill-nk-anchor.js --days 3 --dry            # 近 3 天，只打印不写盘
import fs from "node:fs";
import path from "node:path";
import { readGz } from "./lib/bundle.js";
import { writeDocSafe } from "./lib/write-safe.js";
import { attachNkRaceIds } from "./lib/nk-anchor.js";

const DATA_DIR = path.resolve("data", "races");

const argv = process.argv.slice(2);
const val = (k, d = null) => {
  const i = argv.indexOf(k);
  return i >= 0 ? argv[i + 1] : d;
};
const DRY = argv.includes("--dry");
const DATES = (val("--dates") ?? "").split(",").map((s) => s.trim()).filter(Boolean);
const UNTIL = val("--until");
const DAYS = val("--days") ? Number(val("--days")) : null;
const TRACKS = (val("--tracks") ?? "").split(",").map((s) => s.trim()).filter(Boolean);
const DELAY = Number(val("--delay", "700")); // 相邻日期之间的礼貌间隔（中央每天 1 请求）
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function allDates() {
  return fs
    .readdirSync(DATA_DIR)
    .filter((n) => /^\d{4}-\d{2}-\d{2}$/.test(n))
    .sort();
}

let dates = DATES.length ? DATES : allDates();
if (UNTIL) dates = dates.filter((d) => d <= UNTIL);
if (DAYS != null) dates = dates.slice(-DAYS);

const stats = { files: 0, changed: 0, ids: 0, missing: 0, requests: 0, skipped: 0 };

for (const date of dates) {
  const dir = path.join(DATA_DIR, date);
  if (!fs.existsSync(dir)) continue;
  let centralHit = false;
  const cards = fs
    .readdirSync(dir)
    .filter((f) => /^\d{3}\.json(\.gz)?$/.test(f))
    .map((f) => f.replace(/\.json(\.gz)?$/, ""))
    .filter((t) => !TRACKS.length || TRACKS.includes(t))
    .sort();

  for (const track of cards) {
    const file = path.join(dir, `${track}.json.gz`);
    const legacy = path.join(dir, `${track}.json`);
    const src = fs.existsSync(file) ? file : fs.existsSync(legacy) ? legacy : null;
    if (!src) continue;
    let doc;
    try {
      doc = JSON.parse(src.endsWith(".gz") ? readGz(src) : fs.readFileSync(src, "utf8"));
    } catch {
      console.log(`[skip] ${date}/${track} 读取失败`);
      stats.skipped++;
      continue;
    }
    stats.files++;

    const before = JSON.stringify((doc.races ?? []).map((r) => r.nkRaceId ?? null));
    await attachNkRaceIds(doc, { log: (m) => console.log(m) });
    if (doc.nkAnchor?.via === "list") centralHit = true;
    const after = JSON.stringify((doc.races ?? []).map((r) => r.nkRaceId ?? null));
    const anchored = (doc.races ?? []).filter((r) => r.nkRaceId).length;
    stats.ids += anchored;
    stats.missing += (doc.races ?? []).length - anchored;

    if (before === after) {
      console.log(`[same] ${date} ${track} ${doc.venue ?? ""}: 已有 ${anchored} 个锚定 id`);
      stats.skipped++;
      continue;
    }
    stats.changed++;
    if (DRY) {
      console.log(`[dry]  ${date} ${track} ${doc.venue ?? ""}: 将写入 ${anchored} 个锚定 id`);
      continue;
    }
    writeDocSafe(file, doc, { label: `${date}/${track} ${doc.venue ?? ""} nk-anchor` });
    if (fs.existsSync(legacy)) fs.unlinkSync(legacy);
    console.log(`[ok]   ${date} ${track} ${doc.venue ?? ""}: 写入 ${anchored}/${(doc.races ?? []).length} 个锚定 id`);
  }
  if (centralHit && DELAY) await sleep(DELAY);
}

console.log(
  `\n锚定补写：文件 ${stats.files} / 变更 ${stats.changed} / 已锚定 ${stats.ids} / 缺 ${stats.missing} / 跳过 ${stats.skipped}${DRY ? "（dry，未写盘）" : ""}`
);
