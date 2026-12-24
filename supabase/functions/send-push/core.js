// Sends the queued notifications through the Expo push service. No Deno or Supabase imports, so node can test it.
export const EXPO_SEND_URL = "https://exp.host/--/api/v2/push/send";
export const EXPO_RECEIPTS_URL = "https://exp.host/--/api/v2/push/getReceipts";
const CHUNK = 100;
const TIMEOUT_MS = 10_000;

const chunks = (list, size) => {
  const out = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
};

async function postJson(fetchFn, url, body) {
  try {
    const res = await fetchFn(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

async function sendQueued({ rpc, fetchFn }) {
  const claim = await rpc("reading_sender_claim", {});
  const ids = claim?.ids ?? [];
  if (!ids.length) return { claimed: 0, accepted: 0, failed: 0 };
  const tickets = [];
  const badTokens = new Set();
  const tried = new Set();
  const delivered = new Set();
  let refused = 0;
  for (const part of chunks(claim.messages ?? [], CHUNK)) {
    const answer = await postJson(fetchFn, EXPO_SEND_URL,
      part.map((m) => ({ to: m.token, title: m.title, body: m.body, data: m.data, sound: "default" })));
    const results = Array.isArray(answer?.data) ? answer.data : null;
    part.forEach((message, i) => {
      tried.add(message.outboxId);
      if (!results) return;
      delivered.add(message.outboxId);
      const r = results[i];
      if (r?.status === "ok" && r.id) tickets.push({ ticketId: r.id, token: message.token });
      else {
        refused += 1;
        if (r?.details?.error === "DeviceNotRegistered") badTokens.add(message.token);
      }
    });
  }
  // A message is tried again only when none of its phones could be reached, so nobody gets it twice.
  const failed = [...tried].filter((id) => !delivered.has(id));
  await rpc("reading_sender_finish", { p_ids: ids, p_tickets: tickets, p_bad_tokens: [...badTokens], p_failed: failed });
  return { claimed: ids.length, accepted: tickets.length, refused, failed: failed.length };
}

async function checkReceipts({ rpc, fetchFn }) {
  const due = (await rpc("reading_sender_receipts", {})) ?? [];
  if (!due.length) return { checked: 0 };
  const tokenOf = new Map(due.map((t) => [t.ticketId, t.token]));
  const done = [];
  const badTokens = new Set();
  const errors = {};
  for (const part of chunks([...tokenOf.keys()], 300)) {
    const answer = await postJson(fetchFn, EXPO_RECEIPTS_URL, { ids: part });
    for (const [id, receipt] of Object.entries(answer?.data ?? {})) {
      if (!tokenOf.has(id)) continue;
      done.push(id);
      const error = receipt?.status === "error" ? receipt?.details?.error ?? "unknown" : null;
      if (error) errors[error] = (errors[error] ?? 0) + 1;
      if (error === "DeviceNotRegistered") badTokens.add(tokenOf.get(id));
    }
  }
  await rpc("reading_sender_receipts_done", { p_ticket_ids: done, p_bad_tokens: [...badTokens] });
  return { checked: done.length, errors };
}

// Picture files nothing points at any more: member photos (replaced, removed, or of a deleted account) and post pictures
// (never posted, or the post is gone). A failure here never stops a send.
async function removeOrphans({ rpc, removeFiles, log }, listName = "reading_sender_orphans") {
  if (!removeFiles) return 0;
  try {
    const names = (await rpc(listName, {})) ?? [];
    if (names.length) await removeFiles(names);
    return names.length;
  } catch (error) {
    log({ fn: "send-push", cleanup: error instanceof Error ? error.message : "failed" });
    return 0;
  }
}

/** `secret` is the x-push-secret header. Only the database knows it, so only its own minute job can start a send. */
export async function handlePush({ method, secret, rpc, fetchFn, removeFiles, removePostFiles, log = () => {} }) {
  if (method !== "POST") return { status: 405, body: { ok: false } };
  if (!secret || (await rpc("reading_sender_check", { p_secret: secret })) !== true) return { status: 401, body: { ok: false } };
  const sent = await sendQueued({ rpc, fetchFn });
  const receipts = await checkReceipts({ rpc, fetchFn });
  const removed = await removeOrphans({ rpc, removeFiles, log })
    + await removeOrphans({ rpc, removeFiles: removePostFiles, log }, "reading_sender_post_orphans");
  if (sent.failed || sent.refused || Object.keys(receipts.errors ?? {}).length) log({ fn: "send-push", sent, receipts });
  return { status: 200, body: { ok: true, sent, receipts, removed } };
}
