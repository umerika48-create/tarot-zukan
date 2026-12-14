// 「ラジオ」の回ごとの「配信予定日」と「予約済み」用API（旧「配信日」は廃止）。
// 画面（各回の上部）から入力でき、Claudeに頼んでここへ記録することもできる。
// データはCloudflare KV (binding: TAROT_KV) に、キー "radio-schedule" のJSONで
//   { "m00": { "date": "2026-10-28", "reserved": true, "rerecord": false, "rerecordDate": "2026-11-17", "updatedAt": "ISO日時" }, ... } の形で保存する。
//   date は未定なら空文字。rerecord は「再収録が必要」のチェック、rerecordDate は「最新更新日」（チェックした日をJSTで自動記録。チェックを外すと消える）。date・reserved・rerecord がすべて空の回は、エントリごと消す。
// 台本・カバー画像とは別キー（それらの保存や更新番号に影響しない）。
//
//   GET  /api/radio-schedule                                → { schedule: {...} }
//   POST /api/radio-schedule {cardId, date?, reserved?, rerecord?, rerecordDone?, noRepost?} → 指定した項目だけ更新（省略した項目はそのまま）
//        date: "YYYY-MM-DD"（空文字 "" で予定日を消す）／ reserved: true / false／ rerecord: true / false（画面の名前は「撮り直し」）／ rerecordDone: true / false（「再収録完了」。rerecord とは同時に true にならず、片方をtrueにするともう片方はfalseになる）／ noRepost: true / false（「再投稿不要」＝撮り直し・再配信しなくてよい印）
//
// 旧「配信日」(KV "radio-published")の記録は、このキーが無い最初の読み込み時に
// 「配信予定日＝その日付、予約済み＝true」として一度だけ移す（旧キーはそのまま残す）。

const KEY = "radio-schedule";
const OLD_KEY = "radio-published";
const JSON_HEADERS = { "Content-Type": "application/json; charset=utf-8" };
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function json(obj, status) {
  return new Response(JSON.stringify(obj), { status: status || 200, headers: { ...JSON_HEADERS, "Cache-Control": "no-store" } });
}
function parse(raw) {
  let data = {};
  try { data = raw ? JSON.parse(raw) : {}; } catch (e) {}
  return data && typeof data === "object" && !Array.isArray(data) ? data : {};
}
async function load(env) {
  const raw = await env.TAROT_KV.get(KEY);
  if (raw != null) return parse(raw);
  // 初回のみ：旧「配信日」から移す
  const old = parse(await env.TAROT_KV.get(OLD_KEY));
  const data = {};
  for (const id of Object.keys(old)) {
    const d = old[id] && old[id].date;
    if (ID_RE.test(id) && DATE_RE.test(String(d || ""))) data[id] = { date: d, reserved: true, updatedAt: new Date().toISOString() };
  }
  await env.TAROT_KV.put(KEY, JSON.stringify(data));
  return data;
}
function validDate(s) {
  if (!DATE_RE.test(s)) return false;
  const d = new Date(s + "T00:00:00Z");
  return !isNaN(d) && d.toISOString().slice(0, 10) === s;
}

export async function onRequestGet(context) {
  try {
    return json({ schedule: await load(context.env) });
  } catch (err) {
    return json({ schedule: {} });
  }
}

export async function onRequestPost(context) {
  const { request, env } = context;
  try {
    const body = await request.json();
    const cardId = String((body && body.cardId) || "");
    if (!ID_RE.test(cardId)) return json({ ok: false, error: "invalid cardId" }, 400);
    const data = await load(env);
    const cur = data[cardId] || { date: "", reserved: false, rerecord: false, noRepost: false };
    let date = cur.date || "";
    let reserved = !!cur.reserved;
    let rerecord = !!cur.rerecord;
    let rerecordDone = !!cur.rerecordDone;
    let rerecordDate = cur.rerecordDate || "";
    let noRepost = !!cur.noRepost;
    if (body.date !== undefined) {
      const d = body.date == null ? "" : String(body.date);
      if (d !== "" && !validDate(d)) return json({ ok: false, error: "invalid date (YYYY-MM-DD)" }, 400);
      date = d;
    }
    if (body.reserved !== undefined) reserved = body.reserved === true;
    const today = () => new Date(Date.now() + 9 * 3600 * 1000).toISOString().slice(0, 10); // チェックした日（JST）
    if (body.rerecord !== undefined) {
      const now = body.rerecord === true;
      if (now && !rerecord) { rerecordDate = today(); rerecordDone = false; } // 「撮り直し」と「再収録完了」は同時に付かない
      if (!now && !rerecordDone) rerecordDate = "";
      rerecord = now;
    }
    if (body.rerecordDone !== undefined) {
      const now = body.rerecordDone === true;
      if (now && !rerecordDone) { rerecordDate = today(); rerecord = false; }
      if (!now && !rerecord) rerecordDate = "";
      rerecordDone = now;
    }
    if (body.noRepost !== undefined) noRepost = body.noRepost === true;
    if (!date && !reserved && !rerecord && !rerecordDone && !noRepost) delete data[cardId];
    else data[cardId] = { date, reserved, rerecord, rerecordDone, rerecordDate: (rerecord || rerecordDone) ? rerecordDate : "", noRepost, updatedAt: new Date().toISOString() };
    await env.TAROT_KV.put(KEY, JSON.stringify(data));
    return json({ ok: true, schedule: data });
  } catch (err) {
    return json({ ok: false, error: String(err) }, 500);
  }
}
