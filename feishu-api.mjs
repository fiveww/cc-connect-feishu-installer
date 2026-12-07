// Tiny Feishu (Lark) API helper for the progress reporter. Reads app credentials from
// ~/.cc-connect/config.toml. Never prints the secret.
//   node feishu-api.mjs send   <open_id|chat_id> <text>            -> {message_id}
//   node feishu-api.mjs recall <message_id>
//   node feishu-api.mjs patch  <message_id> <text>                  (card text update)
//   node feishu-api.mjs test   <open_id>                            send + recall round-trip
import fs from "node:fs";
import path from "node:path";

const cfgPath = path.join(process.env.USERPROFILE, ".cc-connect", "config.toml");
const cfg = fs.readFileSync(cfgPath, "utf8");
const appId = cfg.match(/^app_id\s*=\s*"([^"]+)"/m)?.[1];
const appSecret = cfg.match(/^app_secret\s*=\s*"([^"]+)"/m)?.[1];
if (!appId || !appSecret) { console.error("app_id/app_secret not found in config.toml"); process.exit(2); }
const BASE = "https://open.feishu.cn/open-apis";

let tokenCache = { token: null, exp: 0 };
async function tenantToken() {
  if (tokenCache.token && Date.now() < tokenCache.exp - 60_000) return tokenCache.token;
  const r = await fetch(`${BASE}/auth/v3/tenant_access_token/internal`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ app_id: appId, app_secret: appSecret }) });
  const j = await r.json();
  if (j.code !== 0) throw new Error(`token error ${j.code}: ${j.msg}`);
  tokenCache = { token: j.tenant_access_token, exp: Date.now() + j.expire * 1000 };
  return tokenCache.token;
}
async function call(method, p, body) {
  const token = await tenantToken();
  const r = await fetch(`${BASE}${p}`, { method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json; charset=utf-8" }, body: body ? JSON.stringify(body) : undefined });
  return r.json();
}
export function card(title, lines) {
  return {
    config: { wide_screen_mode: true, update_multi: true },
    header: { title: { tag: "plain_text", content: title }, template: "wathet" },
    elements: [{ tag: "div", text: { tag: "lark_md", content: lines.join("\n") } }],
  };
}
// Compact card: no header block, one narrow text element, short lines. Much less vertical space.
export function compact(lines) {
  return {
    config: { wide_screen_mode: false, update_multi: true },
    elements: [{ tag: "div", text: { tag: "lark_md", content: lines.filter(Boolean).join("\n") } }],
  };
}
const recvType = (id) => (id.startsWith("ou_") ? "open_id" : id.startsWith("oc_") ? "chat_id" : "email");
export async function sendText(to, text) {
  const j = await call("POST", `/im/v1/messages?receive_id_type=${recvType(to)}`, { receive_id: to, msg_type: "text", content: JSON.stringify({ text }) });
  if (j.code !== 0) throw new Error(`send ${j.code}: ${j.msg}`);
  return j.data.message_id;
}
export async function sendCard(to, cardObj) {
  const j = await call("POST", `/im/v1/messages?receive_id_type=${recvType(to)}`, { receive_id: to, msg_type: "interactive", content: JSON.stringify(cardObj) });
  if (j.code !== 0) throw new Error(`send ${j.code}: ${j.msg}`);
  return j.data.message_id;
}
export async function patchCard(messageId, cardObj) {
  const j = await call("PATCH", `/im/v1/messages/${messageId}`, { content: JSON.stringify(cardObj) });
  if (j.code !== 0) throw new Error(`patch ${j.code}: ${j.msg}`);
  return true;
}
export async function recall(messageId) {
  const j = await call("DELETE", `/im/v1/messages/${messageId}`);
  if (j.code !== 0) throw new Error(`recall ${j.code}: ${j.msg}`);
  return true;
}
// Pin a message to the top of its chat (works in P2P chats too). Verified 2026-12-02: code=0.
export async function pin(messageId, chatId) {
  const j = await call("POST", `/im/v1/pins`, { message_id: messageId, chat_id: chatId });
  if (j.code !== 0) throw new Error(`pin ${j.code}: ${j.msg}`);
  return true;
}
export async function sendCardGetChat(to, cardObj) {
  const token = await tenantToken();
  const r = await fetch(`${BASE}/im/v1/messages?receive_id_type=${recvType(to)}`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json; charset=utf-8" }, body: JSON.stringify({ receive_id: to, msg_type: "interactive", content: JSON.stringify(cardObj) }) });
  const j = await r.json();
  if (j.code !== 0) throw new Error(`send ${j.code}: ${j.msg}`);
  return { messageId: j.data.message_id, chatId: j.data.chat_id };
}

if (process.argv[1] && import.meta.url.endsWith(path.basename(process.argv[1]))) {
  const [cmd, a, b] = process.argv.slice(2);
  try {
    if (cmd === "send") console.log(await sendText(a, b));
    else if (cmd === "recall") console.log(await recall(a));
    else if (cmd === "patch") console.log(await patchCard(a, card("进度", [b])));
    else if (cmd === "test") {
      const id = await sendText(a, "进度汇报机制测试（这条会被撤回）");
      await new Promise((r) => setTimeout(r, 1500));
      await recall(id);
      console.log("send+recall OK, message_id=" + id);
    } else console.log("usage: send|recall|patch|test");
  } catch (e) { console.error("FAILED:", e.message); process.exit(1); }
}
