// 采集幂等指纹（2026-11-29 扩维）
//
// ## 干什么
// 判断「本轮抓到的卡」与「已存的卡」是不是同一份内容；相同则跳过写盘（`[same]`），
// 不同才走 writeDocSafe 的字段级合并后落盘。所有源（racingpost / tjk / 南美等）共用。
//
// ## 为什么扩维（2026-11-29）
// 原实现只比 `[场次 no, heads, 马ID:番号]`：
//   - 退赛 → heads 下降 → 能触发重写 ✅
//   - **换骑师 / 负重变化 / going 变化 / Timeform 星级发布 → 全都不触发** ❌
// 后果：一天跑多档也刷不出变化，文档永远停在首档快照（配合 update-rp.yml 的三档设计时，
// 后两档等于白跑）。所以要把它升维到「这张卡的内容身份」。
//
// ## 口径
//   - 只比**内容**，绝不含 capturedAt / fetchedAt 之类时间戳，否则每次都判不同。
//   - 字段一律 `?? null` 归一：源站把 "" 与 null 互换时不该算变更。
//   - raceStage（DORMANT/OFF/WEIGHEDIN）与 rp.status（RUNNER/NONRUNNER）必须在内：
//     它们是"这张卡在当天走到的阶段"，正是多档采集要追的东西。
//
// 对应测试：test/fingerprint.test.mjs（含「仅 capturedAt 变化应判 same」的反例）。

/**
 * 文档级内容指纹。
 * @param {object} doc canonical race.card/v2
 * @returns {string} 可直接字符串比对的指纹
 */
export function fingerprint(doc) {
  const card = [doc?.going ?? null, doc?.surfaceRaw ?? null];
  const races = (doc?.races ?? []).map((r) => [
    r.no ?? null,
    r.heads ?? null,
    r.startTime ?? null,
    r.raceStage ?? null,
    r.status ?? null,
    (r.runners ?? []).map((x) => [
      x.num ?? null,
      x.horse?.id ?? null,
      x.jockey?.name ?? null,
      x.weightRaw ?? null,
      x.rp?.status ?? null,
      x.rp?.timeformStars ?? null,
      x.rp?.rating123 ?? null,
    ]),
  ]);
  return JSON.stringify([card, races]);
}
