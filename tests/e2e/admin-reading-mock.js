// A signed-in admin (two-step done) with a fake database, for the free-reading screens. Every call is recorded in
// window.__calls. Options: books (the reading list), answers (rpc name -> data), catalog (rows any table returns).
const ADMIN = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";

const BOOKS = [
  { editionId: "11111111-1111-4111-8111-111111111111", title: "سىناق ئەسەر بىر", author: "ئاپتور", cover: null, status: "published", audience: "public", published: true, intent: false, permissionConfirmed: true, totalReaders: 0, locked: false, version: { id: "aaaaaaaa-1111-4111-8111-111111111111", status: "prepared", verified: true, isPublished: true, pageCount: 10 } },
  { editionId: "22222222-2222-4222-8222-222222222222", title: "سىناق ئەسەر ئىككى", author: "", cover: null, status: "published", audience: "preview", published: true, intent: false, permissionConfirmed: true, totalReaders: 0, locked: false, version: { id: "aaaaaaaa-2222-4222-8222-222222222222", status: "prepared", verified: true, isPublished: true, pageCount: 12 } }
];

async function installAdmin(page, options) {
  const o = options || {};
  await page.addInitScript(({ adminId, books, answers, catalog }) => {
    const now = Math.floor(Date.now() / 1000);
    const user = { id: adminId, email: "test@example.com" };
    window.__calls = [];
    window.__reading = { books, answers, catalog };
    try { localStorage.setItem("kutadgu-admin-idle-v1", JSON.stringify({ lastActivity: Date.now(), locked: false })); } catch (e) {}
    const session = { access_token: "a", refresh_token: "r", expires_at: now + 3600, user };
    function chain(result) {
      const q = {};
      ["select", "eq", "in", "or", "order", "range", "is", "limit", "gte", "lte", "neq", "not", "ilike", "abortSignal", "update", "insert", "delete"].forEach((m) => { q[m] = () => q; });
      q.maybeSingle = async () => result;
      q.single = async () => result;
      q.then = (resolve, reject) => Promise.resolve(result).then(resolve, reject);
      return q;
    }
    function client() {
      return {
        auth: {
          initialize: async () => {},
          getSession: async () => ({ data: { session }, error: null }),
          getUser: async () => ({ data: { user }, error: null }),
          refreshSession: async () => ({ data: { session, user }, error: null }),
          onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
          signOut: async () => ({ error: null }),
          signInWithPassword: async () => ({ error: null }),
          mfa: {
            async listFactors() { return { data: { all: [], totp: [] }, error: null }; },
            async getAuthenticatorAssuranceLevel() { return { data: { currentLevel: "aal2", nextLevel: "aal2" }, error: null }; }
          }
        },
        from(table) {
          if (table === "admin_users") return chain({ data: { user_id: adminId }, error: null });
          return chain({ data: window.__reading.catalog || [], error: null, count: (window.__reading.catalog || []).length });
        },
        async rpc(name, args) {
          window.__calls.push({ name, args });
          const refused = (window.__reading.errors || {})[name];
          if (refused) return { data: null, error: refused };
          // linking changes the list the next read gives, as the database would
          const change = (more) => { window.__reading.books = window.__reading.books.map((p) => p.editionId === args.p_edition_id ? Object.assign({}, p, more) : p); };
          if (name === "reading_admin_hide") change({ status: "hidden", published: false });
          if (name === "reading_admin_show") change({ status: "published", published: true });
          if (name === "reading_admin_lock") change({ locked: args.p_locked });
          if (name === "reading_admin_link_book") window.__reading.books = window.__reading.books.map((p) => p.editionId === args.p_edition_id ? Object.assign({}, p, { bookId: args.p_book_id }) : p);
          if (Object.prototype.hasOwnProperty.call(window.__reading.answers, name)) return { data: window.__reading.answers[name], error: null };
          if (name === "reading_admin_books") return { data: window.__reading.books, error: null };
          if (name === "reading_admin_reserved_books") return { data: window.__reading.books.map((p) => ({ editionId: p.editionId, editionKey: p.editionKey, bookId: p.bookId || null })), error: null };
          if (name === "reading_admin_progress") return { data: window.__reading.books.find((p) => p.editionId === args.p_edition_id) || null, error: null };
          if (name === "reading_admin_notice") return { data: { active: false, body: "" }, error: null };
          return { data: null, error: null };
        },
        storage: { from(bucket) { return { upload: async () => ({ error: null }), getPublicUrl(path) { return { data: { publicUrl: bucket === "reading-post-images" ? "/sample-book-cover.png?post=" + path : "" } }; } }; } }
      };
    }
    let value;
    Object.defineProperty(window, "supabase", {
      configurable: true, enumerable: true,
      get() { return value; },
      set(v) { if (v && typeof v.createClient === "function") v.createClient = () => client(); value = v; }
    });
  }, { adminId: ADMIN, books: o.books || BOOKS, answers: o.answers || {}, catalog: o.catalog || [] });
}

module.exports = { installAdmin, BOOKS };
