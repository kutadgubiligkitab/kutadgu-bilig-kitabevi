// Static checks of the two reading workflows: triggers, secret handling, idle check, concurrency, least privilege.
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const root = path.join(__dirname, "..");
const read = (f) => fs.readFileSync(path.join(root, ".github/workflows", f), "utf8");
let failed = 0;
const test = (name, fn) => { try { fn(); console.log("PASS " + name); } catch (e) { failed++; console.log("FAIL " + name + " " + e.message); } };

const prep = read("reading-prepare.yml");
const ret = read("reading-retention.yml");
const topKeys = (src) => [...src.matchAll(/^([a-z_-]+):/gm)].map((m) => m[1]);

test("triggers: prepare = schedule + manual only; retention = manual only (never scheduled, never on push/PR)", () => {
  const on = (src) => src.match(/^on:\n((?:  .*\n|\n)+?)(?=\S)/m)[1];
  assert.match(on(prep), /schedule:/); assert.match(on(prep), /workflow_dispatch/);
  assert.doesNotMatch(on(prep), /pull_request|push|workflow_run/);
  assert.doesNotMatch(on(ret), /schedule:|pull_request|push|workflow_run/); assert.match(on(ret), /workflow_dispatch/);
  assert.ok(!topKeys(prep).includes("pull_request"));
});
test("secrets only ever appear in env: blocks, never inside a run: script or a with: input", () => {
  for (const src of [prep, ret]) {
    const lines = src.split("\n");
    let inRun = false, runIndent = 0;
    lines.forEach((line, i) => {
      const run = line.match(/^(\s*)run:\s*(\|?)/);
      if (run) { inRun = true; runIndent = run[1].length; if (!run[2]) { assert.doesNotMatch(line, /secrets\./, "line " + (i + 1)); inRun = false; } return; }
      if (inRun) {
        if (line.trim() && line.match(/^(\s*)/)[1].length <= runIndent) inRun = false;
        else assert.doesNotMatch(line, /\$\{\{\s*secrets\./, "secret expanded inside a run script at line " + (i + 1));
      }
    });
    assert.doesNotMatch(src, /set -x|echo\s+["']?\$\{?(READING_RUNNER_TOKEN|R2_SECRET|R2_ACCESS|SUPABASE_PUBLISHABLE)|::add-mask|\bprintenv\b|\benv\s*\|/);
  }
});
test("least privilege and a shared lock on the bucket", () => {
  assert.match(ret, /concurrency:\n  group: reading-bucket\n  cancel-in-progress: false/);
  // production preparation: up to five books at once, one job per slot, on GitHub's free hosted runners
  assert.match(prep, /matrix:\n        slot: \[1, 2, 3, 4, 5\]\n/);
  assert.match(prep, /concurrency:\n      group: reading-prepare-slot-\$\{\{ matrix\.slot \}\}\n      cancel-in-progress: false/);
  assert.match(prep, /fail-fast: false/);
  assert.match(prep, /runs-on: ubuntu-24\.04\n    timeout-minutes: 90\n/);
  for (const src of [prep, ret]) {
    assert.match(src, /permissions:\n  contents: read/);
    assert.match(src, /timeout-minutes: \d+/);
    assert.doesNotMatch(src, /secrets: inherit|pull_request_target/);
  }
});
test("the Worker counts as many preparation slots as the workflow starts", () => {
  const slots = prep.match(/slot: \[([^\]]*)\]/)[1].split(",").length;
  const worker = fs.readFileSync(path.join(root, "cloudflare/reading-api.js"), "utf8");
  assert.strictEqual(slots, 5);
  assert.strictEqual(Number(worker.match(/const PREPARE_SLOTS = (\d+);/)[1]), slots);
});
test("scheduled run is inert without secrets and idle ticks install nothing", () => {
  assert.match(prep, /configured=false/);
  const idx = (needle) => prep.indexOf(needle);
  assert.ok(idx("reading_runner_pending") > 0 && idx("reading_runner_pending") < idx("apt-get"), "idle check must run before any install");
  for (const step of ["actions/checkout", "actions/setup-python", "Install poppler", "python3 runner.py"]) {
    const at = idx(step); assert.ok(at > 0, step);
    const start = Math.max(prep.lastIndexOf("\n      - ", at), 0), end = prep.indexOf("\n      - ", at);
    assert.match(prep.slice(start, end < 0 ? prep.length : end), /steps\.pending\.outputs\.work == 'true'/, step + " must be gated on the idle check");
  }
  assert.match(prep, /--data @-/, "the token is sent on stdin, not on the command line");
});
test("retention: dry run is the default and deleting needs a plan hash", () => {
  assert.match(ret, /apply:[\s\S]*default: false/);
  assert.match(ret, /retention\.py --apply --plan-sha "\$PLAN_SHA"; else python3 retention\.py;/);
  const code = ret.split("\n").filter((l) => !l.trim().startsWith("#")).join("\n");
  assert.doesNotMatch(code, /--verbose|--report|upload-artifact/, "the repository is public: no object keys in logs or artifacts");
});
test("actions are pinned to a major version tag", () => {
  for (const src of [prep, ret]) for (const m of src.matchAll(/uses:\s*(\S+)/g)) assert.match(m[1], /@v\d+$/, m[1]);
});

const pdeploy = read("reading-preview-deploy.yml"), pprep = read("reading-prepare-preview.yml"), pret = read("reading-retention-preview.yml");
test("preview workflows: feature-branch push on one trigger file only, never scheduled, never production", () => {
  for (const [src, file] of [[pdeploy, "deploy"], [pprep, "prepare"], [pret, "retention-dryrun"]]) {
    const on = src.match(/^on:\n((?:  .*\n)+)/m)[1];
    assert.match(on, /branches: \[claude\/free-reading-backend\]/);
    assert.match(on, new RegExp('paths: \\["\\.github/reading-preview/' + file + '\\.trigger"\\]'));
    assert.doesNotMatch(on, /schedule|pull_request|workflow_run/);
    assert.match(src, /refs\/heads\/claude\/free-reading-backend/);
    assert.match(src, /permissions:\n  contents: read/);
    assert.doesNotMatch(src, /--env production|kutadgu-cloudflare-production|secrets: inherit|pull_request_target|set -x|upload-artifact/);
    assert.match(src, /environment: reading-preview/);
  }
  assert.match(pdeploy, /WORKER_NAME: kutadgu-reading-preview/);
  assert.doesNotMatch(pdeploy, /kutadgu-cloudflare-preview/, "the shared preview Worker is never a deploy target");
  assert.match(pret, /python3 retention\.py\n?$/m);
  assert.doesNotMatch(pret, /--apply|plan-sha|--verbose|--report/, "preview retention is a dry run only");
  assert.match(pprep, /READING_BUCKET: kutadgu-reading-preview/);
});
test("preview workflows: secrets only in env blocks, named exactly", () => {
  for (const src of [pdeploy, pprep, pret]) {
    let inRun = false, ind = 0;
    src.split("\n").forEach((line, i) => {
      const run = line.match(/^(\s*)run:\s*(\|?)/);
      if (run) { inRun = !!run[2]; ind = run[1].length; if (!run[2]) assert.doesNotMatch(line, /secrets\./); return; }
      if (inRun) { if (line.trim() && line.match(/^(\s*)/)[1].length <= ind) inRun = false; else assert.doesNotMatch(line, /\$\{\{\s*secrets\./, "line " + (i + 1)); }
    });
    for (const m of src.matchAll(/secrets\.([A-Z0-9_]+)/g)) assert.ok(["CLOUDFLARE_API_TOKEN", "READING_RUNNER_TOKEN", "R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY"].includes(m[1]), m[1]);
  }
  assert.match(pprep, /--data @-/);
  assert.doesNotMatch(pprep + pret + pdeploy, /sb_secret|service_role/);
});
if (failed) { console.log(failed + " reading workflow test(s) failed"); process.exit(1); }
console.log("reading workflow tests: PASS");
