// netkeiba 出馬表可达性探测（一次性探索脚本，不落 data/）
// 目标：验证「JBIS 已知 日期+场地+R → netkeiba race_id → 出馬表」在 JRA / NAR 是否成立，
//       并统计 头数 / 马名 / 发走时刻 与本地 JBIS 卡片的一致率。
//
//   node src/probe-nk-shutuba.js                       # 默认跑本地已有卡片里最近 3 天
//   node src/probe-nk-shutuba.js --dates 2026-11-29 --tracks 105,211 --limit 3
//   node src/probe-nk-shutuba.js --days 4 --per-track 2 --json .workbuddy/probe/report.json
//
// 出站：NODE_USE_ENV_PROXY=1（或 RC_NK_PROXY）走系统代理；netkeiba 需要浏览器 UA。
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fetchNkHtml } from "./lib/fetch.js";
import { raceIdOf, shutubaUrlOf, isLocalRaceId, centralJyo } from "./lib/nk-race-id.mjs";
import { NK_JYO, VENUES } from "./race-config.js";
import { parseNkShutubaCard, nkCardNameKey as normName } from "./lib/parse-nk-shutuba-card.js";

const argv = process.argv.slice(2);
const arg = (name, dflt) => {
  const i = argv.indexOf("--" + name);
  return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[i + 1] : dflt;
};
const has = (name) => argv.includes("--" + name);

const RACES_DIR = path.join(process.cwd(), "data", "races");
const DAYS = Number(arg("days", 3));
const LIMIT = Number(arg("per-track", arg("limit", 0))); // 0 = 全场次
const DELAY = Number(arg("delay", 900));
const JSON_OUT = arg("json", null);
const ONLY_DATES = (arg("dates", "") || "").split(",").filter(Boolean);
const ONLY_TRACKS = (arg("tracks", "") || "").split(",").filter(Boolean);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- 读本地 JBIS 卡片 ----------
function localDays() {
  if (ONLY_DATES.length) return ONLY_DATES;
  return fs
    .readdirSync(RACES_DIR)
    .filter((f) => /^\d{4}-\d{2}-\d{2}$/.test(f))
    .sort()
    .slice(-DAYS);
}
function readCard(date, track) {
  const p = path.join(RACES_DIR, date, `${track}.json.gz`);
  if (!fs.existsSync(p)) return null;
  return JSON.parse(zlib.gunzipSync(fs.readFileSync(p)));
}

// ---------- 中央：日级列表 → race_id ----------
async function centralIdMap(date) {
  const url = `https://race.netkeiba.com/top/race_list_sub.html?kaisai_date=${date.replace(/-/g, "")}`;
  const map = new Map();
  try {
    const html = await fetchNkHtml(url, { retries: 2 });
    for (const m of html.matchAll(/race_id=(\d{12})/g)) {
      map.set(`${m[1].slice(4, 6)}:${Number(m[1].slice(10, 12))}`, m[1]);
    }
  } catch (e) {
    console.log(`  [list] ${date} 枚举失败: ${e.message}`);
  }
  return map;
}

// ---------- 主流程 ----------
async function main() {
const rows = [];
const summary = new Map(); // scope → 计数

for (const date of localDays()) {
  const files = fs
    .readdirSync(path.join(RACES_DIR, date))
    .filter((f) => /^\d{3}\.json\.gz$/.test(f))
    .map((f) => f.slice(0, 3))
    .filter((t) => !ONLY_TRACKS.length || ONLY_TRACKS.includes(t));
  if (!files.length) continue;

  let listMap = null;
  for (const track of files) {
    const card = readCard(date, track);
    if (!card) continue;
    const scope = card.scope;
    const venue = card.venue ?? VENUES[track]?.[0] ?? track;
    let races = card.races ?? [];
    if (LIMIT) races = races.filter((r) => r.no === 1 || r.no === LIMIT).slice(0, 2);

    if (scope === "central" && (!listMap || listMap.date !== date)) {
      listMap = await centralIdMap(date);
      listMap.date = date;
      console.log(`[${date}] 中央枚举口 ${listMap.size} 个 race_id`);
    }

    for (const race of races) {
      const jyoKey = scope === "local" ? NK_JYO[track] : centralJyo(track);
      const id =
        (scope === "central" ? listMap?.get(`${jyoKey}:${race.no}`) : null) ??
        raceIdOf(date, track, race.no);
      const url = id ? shutubaUrlOf(id) : "";

      const row = {
        date,
        track,
        venue,
        scope,
        no: race.no,
        jbisHeads: race.heads ?? race.runners?.length ?? null,
        jbisStart: race.startTime ?? null,
        jbisName: race.name ?? null,
        id: id ?? null,
        url,
        state: "noid",
      };

      if (id) {
        try {
          const html = await fetchNkHtml(url, { retries: 1 });
          await sleep(DELAY);
          const nk = parseNkShutubaCard(html);
          const nkNames = new Set(nk.runners.map((r) => normName(r.name)).filter(Boolean));
          const jbNames = (race.runners ?? []).map((r) => normName(r.horse?.name ?? ""));
          const hit = jbNames.filter((n) => nkNames.has(n)).length;
          const jbOnly = jbNames.filter((n) => !nkNames.has(n));
          const nkOnly = [...nkNames].filter((n) => !jbNames.includes(n));
          Object.assign(row, {
            nkId: nk.title.includes(venue) ? id : id,
            nkTitle: nk.title,
            nkRaceName: nk.raceName,
            nkKaisai: `${nk.kaisai ?? ""}${nk.venue ?? ""}${nk.dayNo ?? ""}`,
            nkStart: nk.startTime,
            nkSurface: nk.surface,
            nkDistance: nk.distance,
            nkHeads: nk.heads,
            nkRunners: nk.runners.length,
            nameHit: hit,
            nameTotal: jbNames.length,
            nameRate: jbNames.length ? +(hit / jbNames.length).toFixed(2) : null,
            jbisOnly: jbOnly,
            nkOnly,
            venueOk: nk.title.includes(venue),
            startOk: nk.startTime && row.jbisStart ? nk.startTime === row.jbisStart : null,
            distOk: nk.distance === race.distance && (nk.surface === "ダ" ? race.surface === "ダート" || race.surface === "ダ" : nk.surface === race.surface),
            oddsLive: nk.runners.filter((r) => r.odds != null).length,
            ninkiLive: nk.runners.filter((r) => r.ninki != null).length,
            bwLive: nk.runners.filter((r) => r.bodyWeight != null).length,
            cancelRows: nk.runners.filter((r) => r.cancel).map((r) => r.name),
          });
          const warns = [];
          if (row.startOk === false) warns.push(`发走 ${row.jbisStart}≠${row.nkStart}`);
          if (row.distOk === false) warns.push(`条件 ${race.surface}${race.distance}≠${nk.surface}${nk.distance}`);
          if (row.nkRunners !== row.jbisHeads) warns.push(`头数 ${row.jbisHeads}→${row.nkRunners}`);
          row.warns = warns;
          row.state = !row.venueOk
            ? "wrong-venue"
            : row.nkRunners === 0
              ? "empty"
              : (row.nameRate ?? 1) >= 0.9
                ? "ok"
                : "mismatch";
        } catch (e) {
          row.state = e.message === "HTTP 404" ? "404" : "error:" + e.message;
        }
      }

      rows.push(row);
      for (const k of [row.scope, "all"]) {
        const c = summary.get(k) ?? { races: 0, ok: 0, mismatch: 0, other: 0, nameHit: 0, nameTotal: 0 };
        c.races++;
        if (row.state === "ok") c.ok++;
        else if (row.state === "mismatch") c.mismatch++;
        else c.other++;
        c.nameHit += row.nameHit ?? 0;
        c.nameTotal += row.nameTotal ?? 0;
        summary.set(k, c);
      }
      const flag = row.state === "ok" ? "  " : "!!";
      console.log(
        `${flag} ${date} ${venue}${race.no}R ${String(id ?? "-").padEnd(12)} ${row.state.padEnd(10)} ` +
          `头 ${row.jbisHeads}/${row.nkHeads ?? "-"} 名中 ${row.nameHit ?? "-"}/${row.nameTotal ?? "-"} ` +
          `发走 ${row.jbisStart ?? "-"}/${row.nkStart ?? "-"} 赔率${row.oddsLive ?? 0} 体重${row.bwLive ?? 0} 人气${row.ninkiLive ?? 0}` +
          (row.cancelRows?.length ? ` 取消${row.cancelRows.length}` : "") +
          (row.warns?.length ? ` ⚠${row.warns.join(";")}` : "")
      );
    }
  }
}

// ---------- 汇总 ----------
console.log("\n==== 汇总 ====");
for (const [k, c] of summary) {
  console.log(
    `${k.padEnd(8)} 场次 ${String(c.races).padStart(4)}  可走 ${String(c.ok).padStart(4)} (${((c.ok / c.races) * 100).toFixed(1)}%)  ` +
      `疑似错配 ${c.mismatch}  其他 ${c.other}  马名命中 ${c.nameHit}/${c.nameTotal} (${((c.nameHit / (c.nameTotal || 1)) * 100).toFixed(1)}%)`
  );
}
const bad = rows.filter((r) => r.state !== "ok");
if (bad.length) {
  console.log("\n非 ok 明细：");
  for (const r of bad)
    console.log(
      `  ${r.date} ${r.venue}${r.no}R ${r.id ?? "-"} ${r.state} ${r.nkTitle ?? ""}` +
        (r.jbisOnly?.length ? `\n     JBIS 有/netkeiba 无: ${r.jbisOnly.join(",")}` : "") +
        (r.nkOnly?.length ? `\n     netkeiba 有/JBIS 无: ${r.nkOnly.join(",")}` : "")
    );
}

if (JSON_OUT) {
  fs.mkdirSync(path.dirname(JSON_OUT), { recursive: true });
  fs.writeFileSync(JSON_OUT, JSON.stringify({ generatedAt: new Date().toISOString(), rows, summary: Object.fromEntries(summary) }, null, 1));
  console.log(`\n写入 ${JSON_OUT}`);
}
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
