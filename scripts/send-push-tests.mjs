// node scripts/send-push-tests.mjs — the notification sender with a fake database and a fake Expo.
import assert from "node:assert/strict";
import fs from "node:fs";

import { EXPO_RECEIPTS_URL, EXPO_SEND_URL, handlePush } from "../supabase/functions/send-push/core.js";

function world({ messages = [], ids, due = [], send, receipts = {}, orphans, postOrphans, moves, recheck }) {
  const calls = [];
  const posts = [];
  const rpc = async (name, args) => {
    calls.push([name, args]);
    if (name === "reading_sender_check") return args.p_secret === "right";
    if (name === "reading_sender_claim") return { ids: ids ?? [...new Set(messages.map((m) => m.outboxId))], messages };
    if (name === "reading_sender_receipts") return due;
    if (name === "reading_sender_recheck") {
      const asked = messages.filter((m) => args.p_ids.includes(m.outboxId) && args.p_tokens.includes(m.token))
        .map(({ outboxId, token }) => ({ outboxId, token }));
      return recheck ? recheck(asked) : asked;
    }
    if (name === "reading_sender_orphans") {
      if (orphans instanceof Error) throw orphans;
      return orphans ?? [];
    }
    if (name === "reading_sender_post_orphans") return postOrphans ?? [];
    if (name === "reading_sender_picture_moves") {
      if (moves instanceof Error) throw moves;
      return moves ?? [];
    }
    if (name === "reading_sender_picture_moved") return "done";
    return { result: "ok" };
  };
  const fetchFn = async (url, init) => {
    const body = JSON.parse(init.body);
    posts.push({ url, body });
    if (url === EXPO_SEND_URL) {
      const data = send ? send(body) : body.map((_, i) => ({ status: "ok", id: `t${i}` }));
      return data ? { ok: true, json: async () => ({ data }) } : { ok: false, json: async () => ({}) };
    }
    assert.equal(url, EXPO_RECEIPTS_URL);
    return { ok: true, json: async () => ({ data: receipts }) };
  };
  return { calls, posts, run: (extra = {}) => handlePush({ method: "POST", secret: "right", rpc, fetchFn, ...extra }) };
}
const msg = (outboxId, token) => ({ outboxId, token, title: "T", body: "B", data: { type: "reply" } });
const args = (w, name) => w.calls.find((c) => c[0] === name)?.[1];

let w = world({ messages: [msg(1, "a")] });
assert.equal((await w.run({ secret: "wrong" })).status, 401);
assert.equal((await w.run({ secret: null })).status, 401);
assert.equal((await w.run({ method: "GET" })).status, 405);
assert.equal(w.posts.length, 0, "nothing leaves without the secret");

w = world({ messages: [msg(1, "a"), msg(1, "b"), msg(2, "c")],
  send: () => [{ status: "ok", id: "t1" }, { status: "error", details: { error: "DeviceNotRegistered" } }, { status: "ok", id: "t3" }] });
assert.equal((await w.run()).status, 200);
assert.deepEqual(w.posts[0].body[0], { to: "a", title: "T", body: "B", data: { type: "reply" }, sound: "default" });
assert.deepEqual(args(w, "reading_sender_finish"), { p_ids: [1, 2], p_tickets: [{ ticketId: "t1", token: "a" }, { ticketId: "t3", token: "c" }], p_bad_tokens: ["b"], p_failed: [] });

// Expo unreachable: the message goes back to the queue
w = world({ messages: [msg(7, "a")], send: () => null });
await w.run();
assert.deepEqual(args(w, "reading_sender_finish").p_failed, [7]);

// more than 100 phones go in parts; a message that reached any phone is not repeated
const many = Array.from({ length: 150 }, (_, i) => msg(1, `p${i}`));
let part = 0;
w = world({ messages: many, send: (body) => (part++ === 0 ? body.map((_, i) => ({ status: "ok", id: `x${i}` })) : null) });
await w.run();
assert.deepEqual(w.posts.map((p) => p.body.length), [100, 50]);
assert.deepEqual(args(w, "reading_sender_finish").p_failed, []);

// a message nobody has a phone for is closed, not left waiting
w = world({ messages: [], ids: [9] });
await w.run();
assert.deepEqual(args(w, "reading_sender_finish"), { p_ids: [9], p_tickets: [], p_bad_tokens: [], p_failed: [] });
assert.equal(w.posts.length, 0);

// receipts remove phones Apple no longer knows
w = world({ due: [{ ticketId: "t1", token: "a" }, { ticketId: "t2", token: "b" }, { ticketId: "t3", token: "c" }],
  receipts: { t1: { status: "ok" }, t2: { status: "error", details: { error: "DeviceNotRegistered" } } } });
await w.run();
assert.deepEqual(args(w, "reading_sender_receipts_done"), { p_ticket_ids: ["t1", "t2"], p_bad_tokens: ["b"] });
assert.equal(args(w, "reading_sender_finish"), undefined);

// unused photo files are removed; if that fails, the send still succeeds
const removed = [];
w = world({ messages: [msg(1, "a")], orphans: ["k/one.jpg"] });
let answer = await w.run({ removeFiles: async (names) => removed.push(...names) });
assert.deepEqual([answer.status, answer.body.removed, removed], [200, 1, ["k/one.jpg"]]);
w = world({ messages: [msg(1, "a")], orphans: new Error("missing") });
answer = await w.run({ removeFiles: async () => assert.fail("nothing to remove") });
assert.deepEqual([answer.status, answer.body.sent.accepted, answer.body.removed], [200, 1, 0]);

// post pictures that no post shows are removed from their own folder
const gone = { avatars: [], posts: [] };
w = world({ orphans: ["k/a.jpg"], postOrphans: ["p/1.jpg", "p/2.jpg"] });
const cleaned = await w.run({ removeFiles: async (n) => gone.avatars.push(...n), removePostFiles: async (n) => gone.posts.push(...n) });
assert.deepEqual([cleaned.body.removed, gone], [3, { avatars: ["k/a.jpg"], posts: ["p/1.jpg", "p/2.jpg"] }]);
// a failure there stops nothing
w = world({ postOrphans: ["p/1.jpg"] });
assert.equal((await w.run({ removePostFiles: async () => { throw new Error("down"); } })).status, 200);

// who may still get a message is asked again before every batch: what is no longer allowed is not sent
w = world({ messages: [msg(1, "a"), msg(1, "b"), msg(2, "c")], recheck: (asked) => asked.filter((m) => m.token !== "b" && m.outboxId !== 2) });
await w.run();
assert.deepEqual(w.posts[0].body.map((m) => m.to), ["a"]);
assert.deepEqual(args(w, "reading_sender_finish").p_failed, []);
const batches = Array.from({ length: 250 }, (_, i) => msg(i + 1, `token-${i}`));
w = world({ messages: batches });
await w.run();
assert.equal(w.calls.filter((c) => c[0] === "reading_sender_recheck").length, 3);
// each time only about the phones of that batch
assert.deepEqual(w.calls.filter((c) => c[0] === "reading_sender_recheck").map((c) => c[1].p_tokens.length), [100, 100, 50]);
assert.deepEqual(w.calls.map((c) => c[0]).filter((n) => n === "reading_sender_recheck" || n === "reading_sender_claim").length, 4);
// nothing left to send: Expo is not called
w = world({ messages: [msg(1, "a")], recheck: () => [] });
await w.run();
assert.equal(w.posts.length, 0);
// the check cannot be asked: nothing is sent, and the message is tried again
for (const broken of [() => { throw new Error("reading_sender_recheck: 57014"); }, () => ({ result: "ok" })]) {
  w = world({ messages: [msg(1, "a")], recheck: broken });
  await w.run();
  assert.equal(w.posts.length, 0);
  assert.deepEqual(args(w, "reading_sender_finish").p_failed, [1]);
}
// a database without the check yet sends as before
w = world({ messages: [msg(1, "a")], recheck: () => { throw new Error("reading_sender_recheck: PGRST202"); } });
await w.run();
assert.deepEqual(w.posts[0].body.map((m) => m.to), ["a"]);

// a hidden post's picture is moved, then the database is told; this happens before files are removed
const oneMove = [{ from: "p/old.jpg", to: "p/new.jpg" }];
const done = [];
w = world({ moves: oneMove, postOrphans: ["p/gone.jpg"] });
const moveRun = await w.run({ movePostFile: async (from, to) => done.push([from, to]), removePostFiles: async (n) => done.push(n) });
assert.deepEqual(done, [["p/old.jpg", "p/new.jpg"], ["p/gone.jpg"]]);
assert.deepEqual(args(w, "reading_sender_picture_moved"), { p_from: "p/old.jpg" });
assert.equal(moveRun.body.moved, 1);
// a move that fails is still checked by the database, and stops nothing else
w = world({ messages: [msg(1, "a")], moves: oneMove });
const failedMove = await w.run({ movePostFile: async () => { throw new Error("storage move"); } });
assert.equal(failedMove.status, 200);
assert.deepEqual(args(w, "reading_sender_picture_moved"), { p_from: "p/old.jpg" });
assert.equal(w.posts.length, 1);
// a database without the moves yet: everything else goes on
w = world({ messages: [msg(1, "a")], moves: new Error("reading_sender_picture_moves: PGRST202") });
assert.equal((await w.run({ movePostFile: async () => assert.fail("nothing to move") })).status, 200);
assert.equal(w.posts.length, 1);
assert.match(fs.readFileSync(new URL("../supabase/functions/send-push/index.ts", import.meta.url), "utf8"),
  /from\("reading-post-images"\)\.move\(from, to\)/);

// the function folder is never served by the website
assert.match(fs.readFileSync(new URL("../.assetsignore", import.meta.url), "utf8"), /^supabase$/m);
console.log("send-push: PASS");
