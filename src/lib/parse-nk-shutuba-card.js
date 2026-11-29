// netkeiba 出馬表（JRA race.* / NAR nar.*）整页解析：赛事元信息 + 逐马行
// 模板差异（2026-11 实测）：
//   JRA：<td class="Waku1"> / <td class="Umaban1"> / 性齢 <td class="Barei">牡2</td>
//        赔率 <span id="odds-1_01"> 人气 <span id="ninki-1_01">（开售前为 ---.- / **）
//   NAR：<td class="Waku1"> / <td class="Umaban1"> / 性齢 <span class="Age">牝4</span>
//        赔率 <td class="Popular Txt_R">56.1（予想オッズ，无 id） 人气 <td class="Popular Txt_C"><span>10</span>
//   两侧 馬体重 均只在开赛日公布；厩舍所属（美浦/栗東/岩手…）在 Trainer 的 Label span 里。

const stripTags = (s) =>
  String(s ?? "")
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/\s+/g, " ")
    .trim();

// 马名归一：全角→半角、去空白、去尾部国名括注；与 JBIS 侧同名规则对齐
export const nkCardNameKey = (s) =>
  String(s ?? "")
    .replace(/\s+/g, "")
    .replace(/[Ａ-Ｚａ-ｚ０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
    .replace(/[（(][^)）]*[)）]$/u, "");

export function parseNkShutubaCard(html) {
  const s = String(html ?? "");
  const title = stripTags((s.match(/<title>([\s\S]*?)<\/title>/) ?? [, ""])[1]);
  const raceName = stripTags((s.match(/<div class="RaceName">([\s\S]*?)<\/div>/) ?? [, ""])[1]);
  const data01 = (s.match(/<div class="RaceData01">([\s\S]*?)<\/div>/) ?? [, ""])[1];
  const data02 = (s.match(/<div class="RaceData02">([\s\S]*?)<\/div>/) ?? [, ""])[1];
  const d1 = stripTags(data01);
  const startTime = (d1.match(/(\d{1,2}:\d{2})\s*発走/) ?? [])[1] ?? null;
  const distM = d1.match(/(芝|ダ|障)\s*(\d{3,4})\s*m/);
  const spans = [...data02.matchAll(/<span>([^<]*)<\/span>/g)].map((m) => stripTags(m[1]));
  const headM = stripTags(data02).match(/(\d+)\s*頭/);

  const runners = [];
  // 只取「出馬表」那张表：页面下部还有 予想オッズ 表 / 开发占位行，都带 tr.HorseList
  // JRA = <table class="Shutuba_Table RaceTable01 ShutubaTable">，NAR = <table class="RaceTable01 ShutubaTable">
  const tTag = s.search(/<table class="[^"]*ShutubaTable/);
  const table = tTag >= 0 ? s.slice(tTag, s.indexOf("</table>", tTag)) : s;
  // 取消/除外行是 <tr class="HorseList Cancel">，不能按 "HorseList" 精确切
  const chunks = table.split(/<tr class="HorseList/).slice(1);
  for (const raw of chunks) {
    const row = raw.slice(0, raw.indexOf("</tr>") + 5);
    // 切分时已吃掉 `<tr class="HorseList`，取消行的 " Cancel" 残留在 raw 开头
    const cancelTag = /^\s*Cancel\b/.test(raw);
    const waku = (row.match(/class="Waku(\d)/) ?? [])[1] ?? null;
    const num = (row.match(/class="Umaban(\d+)/) ?? [])[1] ?? null;
    const h = row.match(/class="HorseName"><a href="https:\/\/db\.netkeiba\.com\/horse\/(\d+)"([^>]*)>([^<]*)</);
    const attrs = h ? h[2] : "";
    const name = h ? (attrs.match(/title="([^"]+)"/) ?? [])[1] || h[3].trim() || null : null;
    if (!num && !name) continue;
    const sexAge =
      (row.match(/class="Barei[^"]*"[^>]*>([^<]*)</) ?? [])[1]?.trim() ||
      (row.match(/class="Age">([^<]*)</) ?? [])[1]?.trim() ||
      null;
    // 斤量：td.Txt_C 内，允许 ☆▲△◇★ 减量记号前缀
    const wm = row.match(/<td class="Txt_C">\s*(?:<[^>]+>)*\s*([☆▲△◇★]?\s*\d{2}(?:\.\d)?)/);
    const jockey = (row.match(/class="Jockey"[\s\S]*?title="([^"]*)"/) ?? [])[1] ?? null;
    const trSeg = (row.match(/class="Trainer">([\s\S]*?)<\/td>/) ?? [, ""])[1];
    const belongs = stripTags((trSeg.match(/<span class="[^"]*">([^<]*)<\/span>/) ?? [, ""])[1]) || null;
    const trainer = (trSeg.match(/title="([^"]*)"/) ?? [])[1] ?? null;
    const bw = row.match(/class="Weight">\s*(\d{3})\s*(?:<small>\(([+-]?\d+)\)<\/small>)?/);
    const oddsRaw =
      (row.match(/id="odds-\d+_\d+"[^>]*>([^<]*)</) ?? [])[1]?.trim() ??
      (row.match(/class="Popular Txt_R"[^>]*>\s*([\d.]+)/) ?? [])[1] ??
      null;
    const ninkiRaw =
      (row.match(/id="ninki-\d+_\d+">([^<]*)</) ?? [])[1]?.trim() ??
      (row.match(/class="Popular Txt_C[^"]*"[^>]*>\s*<span>(\d+)<\/span>/) ?? [])[1] ??
      null;

    runners.push({
      waku: waku ? Number(waku) : null,
      num: num ? Number(num) : null,
      nkId: h ? h[1] : null,
      name,
      cancel: cancelTag || /class="Cancel_Txt">\s*(取消|除外)/.test(row),
      sexAge,
      carried: wm ? Number(wm[1].replace(/[^\d.]/g, "")) : null,
      jockey,
      belongs,
      trainer,
      bodyWeight: bw ? Number(bw[1]) : null,
      bodyDelta: bw && bw[2] != null ? Number(bw[2]) : null,
      odds: oddsRaw && /\d/.test(oddsRaw) ? Number(oddsRaw) : null,
      ninki: ninkiRaw && /\d/.test(ninkiRaw) ? Number(ninkiRaw) : null,
    });
  }

  return {
    title,
    raceName,
    startTime,
    kaisai: spans[0] ?? null,
    venue: spans[1] ?? null,
    dayNo: spans[2] ?? null,
    surface: distM ? distM[1] : null,
    distance: distM ? Number(distM[2]) : null,
    heads: headM ? Number(headM[1]) : runners.length,
    runners,
  };
}
