import { classify, parseDuration } from "./classify.mjs";

const cases = [
  ["【歌ってみた】ヴァンパイア / covered by 某VTuber", "", "cover"],
  ["Idol / YOASOBI (Cover)", "", "cover"],
  ["【オリジナル曲】星降る夜に / 某VTuber", "", "original"],
  ["【MV】新しい朝 / 某VTuber", "作詞：A 作曲：B", "original"],
  ["【MV】KING / 某VTuber", "本家様：https://...", "cover"],
  ["【歌枠】リクエスト歌うよ！ #karaoke", "", null],
  ["【雑談】今日の話", "", null],
  ["ORIGINAL SONG \"Starlight\" Official MV", "", "original"],
  ["밤양갱 커버 / 某VTuber", "", "cover"],
  ["【切り抜き】歌ってみたの裏話", "", null],
  ["XFD 1st Album クロスフェード", "", null],
  ["APEX ランク配信", "", null],
  ["Shorts 歌ってみた #shorts", "", null],
];

let fail = 0;
for (const [title, desc, want] of cases) {
  const got = classify(title, desc);
  const ok = got === want;
  if (!ok) fail++;
  console.log(ok ? "✅" : "❌", JSON.stringify(title), "→", got, ok ? "" : `(應為 ${want})`);
}
const durOk = parseDuration("PT3M45S") === 225 && parseDuration("PT1H2M") === 3720;
console.log(durOk ? "✅" : "❌", "parseDuration");
if (fail || !durOk) process.exit(1);
console.log("全部通過");
