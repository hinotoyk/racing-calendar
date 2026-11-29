// netkeiba 出馬表解析 / race_id 锚定（离线，不联网）
//   - JRA 模板：性齢 td.Barei、赔率/人气 span#odds-/#ninki-
//   - NAR 模板：性齢 span.Age、赔率 td.Popular.Txt_R（无 id）
//   - 取消行 <tr class="HorseList Cancel">：必须保留（否则"头数对、马名少 1"）
//   - 页面下部的予想オッズ表 / table_dummy 占位行：必须排除（否则头数虚高）
//   - race_id 构造：地方 0 请求可用，中央缺「回/日」时为 null
import assert from "node:assert/strict";
import { parseNkShutubaCard } from "../src/lib/parse-nk-shutuba-card.js";
import { attachNkRaceIds } from "../src/lib/nk-anchor.js";
import { raceIdOf, shutubaUrlOf, isLocalRaceId } from "../src/lib/nk-race-id.mjs";

// ---------- 1) JRA 模板 + 取消行 + 附表污染 ----------
const jraRow = (num, name, { cancel = false, nkId = "2024100001" } = {}) => `
<tr class="HorseList${cancel ? " Cancel" : ""}">
<td class="Waku${Math.ceil(num / 8)} Txt_C"><span>${Math.ceil(num / 8)}</span></td>
<td class="Umaban${num} Txt_C">${num}</td>
<td class="CheckMark"></td>
<td class="HorseInfo"><div><div><span class="HorseName"><a href="https://db.netkeiba.com/horse/${nkId}" target="_blank" title="${name}">${name}</a></span></div></div></td>
<td class="Barei Txt_C">牡4</td>
<td class="Txt_C">57.0</td>
<td class="Jockey"><a href="https://db.netkeiba.com/jockey/result/recent/01170/" title="横山武">横山武</a></td>
<td class="Trainer"><span class="Label1">美浦</span><a href="https://db.netkeiba.com/trainer/result/recent/01208/" title="柄崎">柄崎</a></td>
<td class="Weight">468<small>(+2)</small></td>
<td class="Txt_R Popular"><span id="odds-1_0${num}">---.-</span></td>
<td class="Popular Popular_Ninki Txt_C"><span id="ninki-1_0${num}">**</span></td>
</tr>`;

const jraHtml = `<html><head><title>２歳未勝利 出馬表 | 2026年11月8日 東京1R レース情報(JRA) - netkeiba</title></head><body>
<div class="RaceName">２歳未勝利</div>
<div class="RaceData01">09:55発走 /<span> ダ1600m</span> 左 / <span class="Item04"> 良</span></div>
<div class="RaceData02"><span>5回</span><span>東京</span><span>2日目</span><span>11頭</span></div>
<table class="Shutuba_Table RaceTable01 ShutubaTable">
${jraRow(1, "パワープレイ")}
${jraRow(2, "フユメグ", { cancel: true })}
</table>
<table class="Shutuba_Table RaceTable01 PredictRap_Table NoCheckData"><tr class="HorseList" role="row">
<td class="Num Waku1 Sticky"><div>1</div></td><td class="Horse_Info Horse_Link"><a href="https://db.netkeiba.com/horse/2024102970">ロジグローリー</a></td>
<td class="Txt_R">35.7</td><td class="Txt_R">38.5</td></tr>
<tr class="HorseList"><td><img src="dummy_01.png"></td><td><img src="dummy_02.png"></td></tr>
</table></body></html>`;

const jra = parseNkShutubaCard(jraHtml);
assert.equal(jra.venue, "東京");
assert.equal(jra.kaisai, "5回");
assert.equal(jra.dayNo, "2日目");
assert.equal(jra.startTime, "09:55");
assert.equal(jra.distance, 1600);
assert.equal(jra.runners.length, 2, "只应解析出馬表本表，排除预想表/占位行");
assert.equal(jra.runners[0].name, "パワープレイ");
assert.equal(jra.runners[0].carried, 57);
assert.equal(jra.runners[0].jockey, "横山武");
assert.equal(jra.runners[0].belongs, "美浦");
assert.equal(jra.runners[0].bodyWeight, 468);
assert.equal(jra.runners[0].bodyDelta, 2);
assert.equal(jra.runners[1].cancel, true, "取消行必须保留并打标");

// ---------- 2) NAR 模板（予想オッズ无 id、性齢在 span.Age） ----------
const narHtml = `<html><head><title>C2四組 出馬表 | 2026年12月1日 水沢1R 地方競馬レース情報 - netkeiba</title></head><body>
<div class="RaceName">C2四組</div>
<div class="RaceData01"> 11:45発走 /<span> ダ1400m</span> (右)</div>
<div class="RaceData02"><span>8回</span><span>水沢</span><span>3日目</span><span>12頭</span></div>
<table class="RaceTable01 ShutubaTable">
<tr class="HorseList" id="tr_1">
<td class="Waku1">1</td><td class="Umaban1">1</td><td class="CheckMark"></td>
<td class="HorseInfo"><div><div><span class="HorseName"><a href="https://db.netkeiba.com/horse/2022104329" target="_blank" title="ラブマニック" id="umalink_2022104329">ラブマニック</a></span></div></div></td>
<td><span class="Age">牝4</span></td>
<td class="Txt_C">54.0</td>
<td class="Jockey"><span class="Jockey"><a href="https://db.netkeiba.com/jockey/result/recent/05552" title="鈴木祐">鈴木祐</a></span></td>
<td class="Trainer"><span class="LabelGray">岩手</span><a href="https://db.netkeiba.com/trainer/result/recent/a02a4" title="関本浩司">関本浩司</a></td>
<td class="Weight">
<td class="Popular Txt_R">56.1</span><br /></td>
<td class="Popular Txt_C "><span>10</span></td>
</tr>
</table></body></html>`;

const nar = parseNkShutubaCard(narHtml);
assert.equal(nar.venue, "水沢");
assert.equal(nar.startTime, "11:45");
assert.equal(nar.runners.length, 1);
assert.equal(nar.runners[0].sexAge, "牝4");
assert.equal(nar.runners[0].carried, 54);
assert.equal(nar.runners[0].belongs, "岩手");
assert.equal(nar.runners[0].odds, 56.1, "NAR 予想オッズ没 id 也要取到");
assert.equal(nar.runners[0].ninki, 10);

// ---------- 3) race_id 构造 ----------
assert.equal(raceIdOf("2026-12-01", "211", 1), "202636120101", "地方：日期+场地+R 直接构");
assert.equal(raceIdOf("2026-11-29", "211", 12), "202636112912");
assert.equal(raceIdOf("2026-11-29", "105", 1), null, "中央缺回/日时不可构");
assert.equal(raceIdOf("2026-11-29", "105", 1, { kaisai: 5, day: 8 }), "202605050801");
assert.ok(isLocalRaceId("202636120101"));
assert.match(shutubaUrlOf("202636120101"), /^https:\/\/nar\.netkeiba\.com\//);
assert.match(shutubaUrlOf("202605050801"), /^https:\/\/race\.netkeiba\.com\//);

// ---------- 4) 锚定：地方 0 请求就地写 id；重复执行幂等 ----------
const localDoc = {
  schema: "jbis.race.card/v1",
  date: "2026-12-01",
  track: "211",
  venue: "水沢",
  scope: "local",
  races: [
    { no: 1, raceKey: "20261201/211/01", runners: [] },
    { no: 2, raceKey: "20261201/211/02", runners: [] },
  ],
};
await attachNkRaceIds(localDoc);
assert.equal(localDoc.nkAnchor.via, "built");
assert.equal(localDoc.nkAnchor.ids, 2);
assert.equal(localDoc.races[0].nkRaceId, "202636120101");
assert.equal(localDoc.races[1].nkRaceId, "202636120102");
await attachNkRaceIds(localDoc); // 幂等
assert.deepEqual(localDoc.races.map((r) => r.nkRaceId), ["202636120101", "202636120102"]);

// 中央：拿不到列表时不写 null 覆盖已有锚定值
const centralDoc = {
  date: "2026-11-29", track: "105", venue: "東京", scope: "central",
  races: [{ no: 1, nkRaceId: "202605050801" }],
};
const realFetch = globalThis.fetch;
globalThis.fetch = async () => ({ ok: false, status: 503, arrayBuffer: async () => Buffer.from("") });
try {
  await attachNkRaceIds(centralDoc, { log: () => {} });
} finally {
  globalThis.fetch = realFetch;
}
assert.equal(centralDoc.races[0].nkRaceId, "202605050801", "枚举失败时保留已有锚定 id");

console.log("nk-anchor.test.mjs ✔ 出馬表解析 + race_id 构造 + 锚定幂等");
