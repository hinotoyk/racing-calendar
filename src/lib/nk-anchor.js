// netkeiba race_id 锚定：把「JBIS 卡片」与「netkeiba 赛事」用同一个 id 串起来（docs/探索-netkeiba出馬表.md §7 方案 A）
//
// 为什么需要：结果层原先靠 JBIS 当日页页眉「N回 ○○ M日」构造中央 race_id，
// 但该文本**只在赛后**才渲染（赛前/当日页眉只有场地名），加上 db.netkeiba.com 的日级枚举口
// 常被 WAF 拦（403），赛前锚定就整段失效 —— 2026-11-21/22、11-28 三天 JRA 结果整批缺失即此因。
//
// 本模块只用两条稳定路径：
//   地方 NAR：raceIdOf() 纯计算，0 请求
//   中央 JRA：race.netkeiba.com/top/race_list_sub.html?kaisai_date= 一次给当天全部 id（1 请求/日）
// 失败一律降级为「不写 id」，不抛错、不影响卡片采集。
import { fetchNkHtml } from "./fetch.js";
import {
  raceIdOf, centralJyo, expectedListKey, raceListSubUrl, raceListUrl, parseRaceList, listKeyOfRaceId,
} from "./nk-race-id.mjs";

const listCache = new Map(); // date → Map<"jyo:R", race_id>

/**
 * 某日中央 race_id 全量映射（1 请求/日，进程内缓存）。
 * 主口是 race.* 的 race_list_sub（本机可达、当天即全），db.* 的 /race/list/ 作回退（部分网络可达）。
 * @returns {Promise<Map<string,string>>} key = `jyo:R`，如 "05:1"
 */
export async function centralIdMap(date, { log = null } = {}) {
  if (listCache.has(date)) return listCache.get(date);
  const map = new Map();
  for (const url of [raceListSubUrl(date), raceListUrl(date)]) {
    try {
      const html = await fetchNkHtml(url, { retries: 1 });
      for (const id of parseRaceList(html ?? "")) map.set(listKeyOfRaceId(id), id);
      if (map.size) break;
    } catch (e) {
      log?.(`  [nk-list] ${date} ${url.includes("race_list_sub") ? "race_list_sub" : "db/list"} 失败: ${e.message}`);
    }
  }
  listCache.set(date, map);
  return map;
}

/**
 * 给一张 JBIS 卡片补 nkRaceId（就地修改并返回）。
 * 已有的 nkRaceId 保留（只在能算出新值时才覆盖，避免把已锚定好的 id 洗掉）。
 * @param {object} doc jbis.race.card/v1 文档
 * @returns {Promise<object>} 同一份 doc
 */
export async function attachNkRaceIds(doc, { log = null } = {}) {
  const date = doc?.date;
  const track = String(doc?.track ?? "");
  if (!date || !track || !Array.isArray(doc.races)) return doc;

  const scope = doc.scope ?? (Number(track) < 200 ? "central" : "local");
  let map = null;
  if (scope === "central" && centralJyo(track)) {
    map = await centralIdMap(date, { log });
  }

  let filled = 0;
  let kept = 0;
  let missing = 0;
  for (const race of doc.races) {
    const byList = map ? map.get(expectedListKey(track, race.no)) : null;
    const id = byList ?? raceIdOf(date, track, race.no);
    if (id) {
      if (race.nkRaceId === id) kept++;
      else {
        race.nkRaceId = id;
        filled++;
      }
    } else if (race.nkRaceId) {
      kept++;
    } else {
      race.nkRaceId = null;
      missing++;
    }
  }

  doc.nkAnchor = {
    scope,
    via: scope === "central" ? (map?.size ? "list" : "none") : "built",
    ids: doc.races.filter((r) => r.nkRaceId).length,
    missing,
    at: new Date().toISOString(),
  };
  if (log && (filled || missing)) {
    const tag = doc.nkAnchor.via === "list" ? "list" : doc.nkAnchor.via === "built" ? "built" : "none";
    log(`[nk]   ${date} ${track} ${doc.venue ?? ""}: 锚定 ${doc.nkAnchor.ids}/${doc.races.length}（${tag}）${missing ? ` 缺 ${missing}` : ""}`);
  }
  return doc;
}

/** 仅供测试/诊断：清空进程内列表缓存 */
export function _clearNkListCache() {
  listCache.clear();
}
