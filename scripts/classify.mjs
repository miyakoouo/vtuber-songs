// 判斷一部影片是不是「翻唱」或「原創曲」。
// 回傳 "cover" | "original" | null（不是歌）

const EXCLUDE = /(歌枠|うたわく|歌回|karaoke|カラオケ|singing\s*stream|노래방|노래 방송|切り抜き|切抜|#shorts|雑談|ASMR|配信|告知|teaser|ティザー|trailer|トレーラー|XFD|クロスフェード|試聴|preview|reaction|リアクション|踊ってみた|dance\s*cover|ダンス|弾いてみた|叩いてみた|instrumental|off\s*vocal|inst\b|メイキング|making|behind\s*the\s*scenes)/i;

const COVER = /(歌ってみた|うたってみた|唄ってみた|cover(ed)?\b|カバー|翻唱|커버|불러\s*보았다|불러\s*봤다|불러봤어요)/i;

const ORIGINAL = /(オリジナル曲|オリジナルソング|オリジナルMV|original\s*(song|mv|music)|1st\s*(single|song)|新曲|오리지널|自作曲|原創曲|original\s*track)/i;

const MV = /(【\s*MV\s*】|\[\s*MV\s*\]|\(\s*MV\s*\)|\bMV\b|music\s*video|ミュージックビデオ|뮤직\s*비디오|뮤비)/i;

const DESC_COVER_HINT = /(原曲|本家|original\s*(song)?\s*[:：]|オリジナル\s*[:：]|music\s*&\s*lyrics\s*[:：]|원곡)/i;

export function classify(title = "", description = "") {
  const t = title.normalize("NFKC");
  const d = (description || "").normalize("NFKC");
  if (EXCLUDE.test(t)) return null;
  if (COVER.test(t)) return "cover";
  if (ORIGINAL.test(t)) return "original";
  if (MV.test(t)) return DESC_COVER_HINT.test(d) ? "cover" : "original";
  return null;
}

// ISO 8601 時長（PT3M45S）轉秒數
export function parseDuration(iso = "") {
  const m = iso.match(/P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/);
  if (!m) return 0;
  const [, d, h, mi, s] = m.map((x) => Number(x || 0));
  return d * 86400 + h * 3600 + mi * 60 + s;
}

// 長度合理的歌曲：60 秒～15 分鐘
export const isSongLength = (sec) => sec >= 60 && sec <= 900;
