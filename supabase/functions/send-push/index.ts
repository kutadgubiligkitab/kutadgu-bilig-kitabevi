// Called every minute by the database (private.reading_push_tick), only when something is queued.
// Deploy with verify_jwt off: the x-push-secret header is checked against the database instead.
import { createClient } from "npm:@supabase/supabase-js@2";

import { handlePush } from "./core.js";

function serviceKey(): string {
  const keys = Deno.env.get("SUPABASE_SECRET_KEYS");
  if (keys) {
    try {
      const first = JSON.parse(keys).default;
      if (first) return first;
    } catch {
      // fall through to the older variable
    }
  }
  return Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
}

Deno.serve(async (req: Request) => {
  const db = createClient(Deno.env.get("SUPABASE_URL")!, serviceKey(), { auth: { persistSession: false } });
  try {
    const result = await handlePush({
      method: req.method,
      secret: req.headers.get("x-push-secret"),
      rpc: async (name: string, args: Record<string, unknown>) => {
        const { data, error } = await db.rpc(name, args);
        if (error) throw new Error(`${name}: ${error.code ?? "error"}`);
        return data;
      },
      fetchFn: fetch,
      removeFiles: async (names: string[]) => {
        const { error } = await db.storage.from("reading-avatars").remove(names);
        if (error) throw new Error("storage remove");
      },
      removePostFiles: async (names: string[]) => {
        const { error } = await db.storage.from("reading-post-images").remove(names);
        if (error) throw new Error("storage remove");
      },
      movePostFile: async (from: string, to: string) => {
        const { error } = await db.storage.from("reading-post-images").move(from, to);
        if (error) throw new Error("storage move");
      },
      log: (event: unknown) => console.log(JSON.stringify(event)),
    });
    return Response.json(result.body, { status: result.status });
  } catch (error) {
    console.error(JSON.stringify({ fn: "send-push", error: error instanceof Error ? error.message : "unknown" }));
    return Response.json({ ok: false }, { status: 500 });
  }
});
