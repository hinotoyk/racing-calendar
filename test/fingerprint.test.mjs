// fingerprint 回归测试（2026-11-29 扩维）
//
// 守护的两个不变量：
//   ① 只有时间戳/元数据变化 → 必须判 same（否则一天多档会刷成空提交、空部署）
//   ② 卡片内容变化（换骑师 / 负重 / going / raceStage / Timeform 星级 / 退赛）→ 必须判 different
//      （原实现只比 [场次, 头数, 马ID:番号]，②里的绝大多数都漏判）
import assert from "node:assert/strict";
import { fingerprint } from "../src/lib/fingerprint.mjs";

let n = 0;
const ok = (name) => {
  console.log(`  ✓ ${name}`);
  n++;
};

const runner = (o = {}) => ({
  num: 1,
  horse: { id: "rp:100", name: "Alexei" },
  jockey: { id: "rp:9", name: "Jonjo O'Neill Jr." },
  weightRaw: "11-10",
  rp: { status: "RUNNER", timeformStars: 5, rating123: 120 },
  ...o,
});

const doc = (o = {}) => ({
  schema: "race.card/v2",
  source: "racingpost",
  date: "2026-11-28",
  venue: "Newcastle",
  going: "Soft",
  surfaceRaw: "Turf",
  capturedAt: "2026-11-28T17:56:40.717Z",
  races: [
    {
      no: 5,
      startTime: "14:00",
      heads: 6,
      raceStage: "WEIGHEDIN",
      status: "entries",
      runners: [runner()],
    },
  ],
  ...o,
});

const fp = (d) => fingerprint(d);

// 1. capturedAt / 其它元数据变化 → same
{
  const a = doc();
  const b = { ...doc(), capturedAt: "2026-11-29T12:00:00.000Z", sourceKey: "rp:278", fetchLayer: "sportinglife.com" };
  assert.equal(fp(a), fp(b));
  ok("仅 capturedAt / 元数据变化 → 判 same（不产生空提交）");
}

// 2. 换骑师 → different
{
  const b = doc();
  b.races[0].runners[0] = runner({ jockey: { id: "rp:9", name: "B S Hughes" } });
  assert.notEqual(fp(doc()), fp(b));
  ok("换骑师 → 判 different");
}

// 3. 负重变化 → different
{
  const b = doc();
  b.races[0].runners[0] = runner({ weightRaw: "11-07" });
  assert.notEqual(fp(doc()), fp(b));
  ok("负重变化（11-10 → 11-07）→ 判 different");
}

// 4. Timeform 星级从无到有（赛前发布）→ different
{
  const b = doc();
  b.races[0].runners[0] = runner({ rp: { status: "RUNNER", timeformStars: null, rating123: null } });
  const c = doc();
  assert.notEqual(fp(b), fp(c));
  ok("Timeform 星级 / rating 发布（null → 有值）→ 判 different");
}

// 5. 退赛：状态翻 NONRUNNER 且 heads 下降 → different
{
  const b = doc();
  b.races[0].heads = 5;
  b.races[0].runners[0] = runner({ rp: { status: "NONRUNNER", timeformStars: 5, rating123: 120 } });
  assert.notEqual(fp(doc()), fp(b));
  ok("退赛（RUNNER → NONRUNNER，heads 6→5）→ 判 different");
}

// 6. raceStage 推进 DORMANT → OFF → WEIGHEDIN → different
{
  const d = doc();
  d.races[0].raceStage = "DORMANT";
  const o = doc();
  o.races[0].raceStage = "OFF";
  assert.notEqual(fp(d), fp(o));
  assert.notEqual(fp(o), fp(doc()));
  ok("raceStage 推进（DORMANT → OFF → WEIGHEDIN）→ 判 different");
}

// 7. going 变化 → different
{
  assert.notEqual(fp(doc()), fp({ ...doc(), going: "Good" }));
  ok("going 变化（Soft → Good）→ 判 different");
}

// 8. 马匹整匹增删（非退赛，而是卡片换了马）→ different
{
  const b = doc();
  b.races[0].runners.push(runner({ num: 6, horse: { id: "rp:200", name: "Golden Ace" } }));
  assert.notEqual(fp(doc()), fp(b));
  ok("新增马匹 → 判 different");
}

// 9. 归一化：缺失字段（undefined）与 null 等价 → 不误判变更
//    注："" 属于源站真实空值，与 null 不等价（见下面第二轮断言），这是有意的口径。
{
  const a = doc();
  a.races[0].runners[0].jockey = { id: "rp:9", name: null };
  const b = doc();
  b.races[0].runners[0].jockey = { id: "rp:9" }; // name 整个缺失
  assert.equal(fp(a), fp(b));

  const c = doc();
  c.races[0].runners[0].jockey = { id: "rp:9", name: "" };
  assert.notEqual(fp(a), fp(c));
  ok("空值归一：undefined ≡ null；\"\" 视为真实值（不折叠）");
}

// 10. 空文档 / 字段缺失不炸
{
  assert.equal(fp({}), fp({ races: [] }));
  assert.equal(fp(null), fp({}));
  ok("空文档 / null 不抛异常");
}

console.log(`\nfingerprint: ${n} 组用例全部通过`);
