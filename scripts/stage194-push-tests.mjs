// The real sender (core.js) against the real database functions, with a fake Expo. Run by
// scripts/stage194-isolated-postgres.sh, which sets STAGE194_DB to its throwaway database. Never the live project.
// Each case queues a notification, changes something after the sender took it from the line and before it is sent,
// and checks both what reaches Expo and what the reader's bell shows.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";

import { EXPO_SEND_URL, handlePush } from "../supabase/functions/send-push/core.js";

const DB = process.env.STAGE194_DB;
assert.match(DB ?? "", /^kutadgu_stage194_/, "only a throwaway test database");

const sql = (text) => execFileSync("sudo", ["-u", "postgres", "psql", "-d", DB, "-v", "ON_ERROR_STOP=1", "-q", "-tA", "-c", text], { encoding: "utf8" }).trim();
const lit = (value) => `'${String(value).replaceAll("'", "''")}'`;
const list = (values, type) => `ARRAY[${values.map(lit).join(",")}]::${type}[]`;

async function send(change) {
  const posted = [];
  const rpc = async (name, args) => {
    if (name === "reading_sender_check") return true;
    if (name === "reading_sender_claim") {
      const claim = JSON.parse(sql("SET ROLE service_role; SELECT public.reading_sender_claim()"));
      if (change) sql(change);
      return claim;
    }
    if (name === "reading_sender_recheck") return JSON.parse(sql(`SET ROLE service_role; SELECT public.reading_sender_recheck(${list(args.p_ids, "bigint")}, ${list(args.p_tokens, "text")})`));
    if (name === "reading_sender_finish") {
      sql(`SET ROLE service_role; SELECT public.reading_sender_finish(${list(args.p_ids, "bigint")}, ${lit(JSON.stringify(args.p_tickets))}::jsonb, ${list(args.p_bad_tokens, "text")}, ${list(args.p_failed, "bigint")})`);
    }
    return [];
  };
  const fetchFn = async (url, init) => {
    assert.equal(url, EXPO_SEND_URL);
    const body = JSON.parse(init.body);
    posted.push(...body);
    return { ok: true, json: async () => ({ data: body.map((_, i) => ({ status: "ok", id: `ticket-${Math.random()}-${i}` })) }) };
  };
  await handlePush({ method: "POST", secret: "x", rpc, fetchFn });
  return posted;
}

// reader 3 and the writer 2 follow each other; reader 3 has one phone
const reset = () => sql(`DELETE FROM public.push_outbox; DELETE FROM public.reading_notices; DELETE FROM public.reading_note_announced;
  DELETE FROM public.reading_note_fanout; DELETE FROM public.reading_note_creations; DELETE FROM public.reading_notes; DELETE FROM public.reading_blocks;
  DELETE FROM public.reading_follows; DELETE FROM public.push_settings;
  SELECT t.follow(2, 3), t.follow(3, 2), t.token(3);
  UPDATE public.reading_forum_features SET mode = 'all' WHERE feature = 'notes';`);
const note = (visibility) => sql(`SELECT t.note(2, 'dg-open', 'p0001', ${lit(visibility)}); SELECT private.reading_note_tick()`);
const bell = () => Number(sql("SELECT t.bell_notes(3)").split("\n").pop());
const toReader = (posted) => posted.filter((m) => m.to === "ExponentPushToken[t-3]").length;

const changes = {
  "the switch goes back to the shop only": "UPDATE public.reading_forum_features SET mode = 'admin' WHERE feature = 'notes'",
  "the switch is turned off": "UPDATE public.reading_forum_features SET mode = 'off' WHERE feature = 'notes'",
  "the reader unfollows the writer": "SELECT t.unfollow(3, 2)",
  "the writer unfollows the reader": "SELECT t.unfollow(2, 3)",
  "the writer blocks the reader": "INSERT INTO public.reading_blocks (blocker_id, blocked_user_id, blocked_name) VALUES (t.uid(2), t.uid(3), 'x')",
  "the reader blocks the writer": "INSERT INTO public.reading_blocks (blocker_id, blocked_user_id, blocked_name) VALUES (t.uid(3), t.uid(2), 'x')",
  "the writer makes the note private": "UPDATE public.reading_notes SET visibility = 'me'",
  "the book becomes a children's book": "UPDATE public.reading_editions SET is_kids = true WHERE edition_key = 'dg-open'",
};
const undoBook = () => sql("UPDATE public.reading_editions SET is_kids = false WHERE edition_key = 'dg-open'");

reset(); note("mutual");
assert.equal(bell(), 1, "control: in the bell");
assert.equal(toReader(await send()), 1, "control: sent");

for (const [name, change] of Object.entries(changes)) {
  reset(); note("mutual");
  assert.equal(toReader(await send(change)), 0, `${name}: not sent`);
  assert.equal(bell(), 0, `${name}: not in the bell`);
  undoBook();
}
// a note for everyone stays readable after the writer unfollows, so it is still sent; after the reader unfollows it is not
reset(); note("all");
assert.equal(toReader(await send("SELECT t.unfollow(2, 3)")), 1, "for everyone, writer unfollows: still sent");
assert.equal(bell(), 1);
reset(); note("all");
assert.equal(toReader(await send("SELECT t.unfollow(3, 2)")), 0, "for everyone, reader unfollows: not sent");
assert.equal(bell(), 0);

// opting out: no push; the notification already in the bell stays, and no new one is made
reset(); note("mutual");
assert.equal(toReader(await send("INSERT INTO public.push_settings (user_id, note) VALUES (t.uid(3), false)")), 0, "opted out: not sent");
assert.equal(bell(), 1);
sql("DELETE FROM public.reading_notices; DELETE FROM public.reading_note_announced; SELECT t.note(2, 'dg-open', 'p0002', 'all'); SELECT private.reading_note_tick()");
assert.equal(bell(), 0, "opted out: nothing new in the bell");
assert.equal(toReader(await send()), 0);

// the other notifications that depend on following
const queue = (kind, actor, key) => sql(`INSERT INTO public.push_outbox (kind, user_id, actor_id, title, body, data, dedupe_key)
  VALUES (${lit(kind)}, t.uid(3), t.uid(${actor}), 'x', 'x', '{}'::jsonb, ${lit(key)})`);
reset(); queue("follow_post", 2, "fp-1");
assert.equal(toReader(await send()), 1, "control: a followed reader's post");
reset(); queue("follow_post", 2, "fp-2");
assert.equal(toReader(await send("SELECT t.unfollow(3, 2)")), 0, "unfollowed: their post is not sent");
reset(); queue("follow", 2, "f-1");
assert.equal(toReader(await send()), 1, "control: a new follower");
reset(); queue("follow", 2, "f-2");
assert.equal(toReader(await send("SELECT t.unfollow(2, 3)")), 0, "they stopped following: not sent");
reset(); queue("reply", 2, "r-1");
assert.equal(toReader(await send("INSERT INTO public.reading_blocks (blocker_id, blocked_user_id, blocked_name) VALUES (t.uid(3), t.uid(2), 'x')")), 0, "blocked: a reply is not sent");

// a new book of a followed author
sql(`INSERT INTO public.catalog_identities (id, display_name, name_key) VALUES (t.uid(8000), 'Author T', public.catalog_identity_key('Author T')) ON CONFLICT DO NOTHING;
  UPDATE public.reading_editions SET author = 'Author T' WHERE edition_key = 'dg-open'`);
const authorBook = (key) => sql(`INSERT INTO public.reading_author_follows (user_id, author_id) VALUES (t.uid(3), t.uid(8000)) ON CONFLICT DO NOTHING;
  INSERT INTO public.push_outbox (kind, user_id, title, body, data, dedupe_key) VALUES ('author_book', t.uid(3), 'x', 'x', '{"editionId":"dg-open"}', ${lit(key)})`);
reset(); authorBook("ab-1");
assert.equal(toReader(await send()), 1, "control: a followed author's book");
reset(); authorBook("ab-2");
assert.equal(toReader(await send("DELETE FROM public.reading_author_follows")), 0, "author unfollowed: not sent");

console.log("stage194 sender against the database: PASS");
