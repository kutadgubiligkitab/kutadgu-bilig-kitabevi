"""Retention for the PRIVATE reading bucket: a dry-run report first, deletion only for a plan that was reviewed.

    python3 retention.py [--report report.json] [--verbose]                       # dry run (the default; deletes nothing)
    python3 retention.py --apply --plan-sha <sha256 printed by the dry run>       # deletes exactly the reviewed plan, or refuses

Environment: the same settings as runner.py (SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, READING_RUNNER_TOKEN, R2_*, READING_BUCKET). Nothing secret is printed.

What is NEVER deleted, whatever the policy numbers say
  * the published version and the rollback (previous) version of an edition, including hidden editions
  * any version with an upload or a preparation in progress (queued / running job, status uploading..preparing)
  * anything touched within the delivery grace period (24 h minimum: CDN, device caches and open reader sessions)
  * an object that any retained version still references, even when another version being purged references it too
  * objects younger than the orphan age, objects outside reading-pages/ and reading-source/, and everything, when the plan looks wrong
    (an unreasonable share of the bucket classified as orphaned stops the run instead of deleting it)
The database re-checks the version protections inside one transaction when each purge is applied (reading_runner_retention_purge), so a
stale plan cannot delete something that became live in the meantime.
"""
import argparse
import datetime as dt
import hashlib
import json
import os
import re
import sys

UUID = r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}"
PAGE_KEY = re.compile(r"^reading-pages/(%s)/" % UUID)
ACTIVE_STATUS = ("uploading", "uploaded", "queued", "preparing")

POLICY = {
    "graceHours": 24,              # floor, also enforced by the database
    "supersededPagesDays": 30,     # page images of a replaced / abandoned version
    "supersededSourceDays": 180,   # original PDF of a replaced version (kept longer: it is the master for re-preparing)
    "failedSourceDays": 30,        # original PDF of a failed / discarded upload
    "orphanDays": 7,               # unreferenced objects (interrupted preparations, old attempts)
    "maxOrphanShare": 0.25,        # refuse to run when more than this share of the listed objects looks orphaned ...
    "orphanShareFloor": 20,        # ... and there are more than this many of them
}


class RetentionError(Exception):
    pass


def parse_ts(value):
    if not value:
        return None
    return dt.datetime.fromisoformat(str(value).replace("Z", "+00:00"))


def days_since(now, value):
    ts = parse_ts(value)
    return None if ts is None else (now - ts).total_seconds() / 86400.0


def version_keys(v):
    """Every object a version references: its page images and its generated cover (Stage 146). A cover is never orphaned."""
    keys = set(v.get("keys") or [])
    if v.get("coverKey"):
        keys.add(v["coverKey"])
    return keys


def plan(snapshot, listing, policy=None, now=None):
    """Pure function: snapshot (reading_runner_retention_snapshot) + listing [(key, size, last_modified)] -> plan dict. Deletes nothing."""
    pol = dict(POLICY, **(policy or {}))
    pol["graceHours"] = max(24, pol["graceHours"])
    now = now or parse_ts(snapshot["now"])
    versions = snapshot["versions"]
    by_edition = {}
    for v in versions:
        by_edition.setdefault(v["editionId"], []).append(v)
    referenced = {}                       # object key -> set of version ids that reference it (unpurged versions only)
    for v in versions:
        for k in version_keys(v):
            referenced.setdefault(k, set()).add(v["id"])
    live_sources = {v["sourceKey"] for v in versions if not v.get("sourcePurgedAt")}

    protected = {}
    candidates = []
    in_progress = set()
    for v in versions:
        reasons = []
        if v["isPublished"]:
            reasons.append("published")
        if v["isPrevious"]:
            reasons.append("rollback")
        if v["status"] in ACTIVE_STATUS or v.get("activeJob"):
            reasons.append("in-progress")
            in_progress.add(v["id"])
        basis = max(filter(None, [parse_ts(v["updatedAt"]), parse_ts(v.get("supersededAt"))]))
        if (now - basis).total_seconds() < pol["graceHours"] * 3600 and not reasons:
            reasons.append("delivery-grace")
        newer = any(o["seq"] > v["seq"] and o["status"] in ("prepared", "queued", "preparing", "uploaded", "uploading") for o in by_edition[v["editionId"]])
        superseded_days = days_since(now, v.get("supersededAt"))
        updated_days = days_since(now, v["updatedAt"])
        eligible = []
        if not reasons:
            if v["status"] == "prepared":
                if superseded_days is not None:
                    pages_due = superseded_days >= pol["supersededPagesDays"]
                    source_due = superseded_days >= pol["supersededSourceDays"]
                    age = superseded_days
                elif newer:      # prepared, never live, and a newer upload exists: an abandoned candidate
                    pages_due = updated_days >= pol["supersededPagesDays"]
                    source_due = updated_days >= pol["supersededSourceDays"]
                    age = updated_days
                else:            # the newest candidate still waiting for someone to publish it
                    reasons.append("pending-candidate")
                    pages_due = source_due = False
                    age = updated_days
                if pages_due:
                    eligible.append(("pages", "superseded %d days ago (limit %d)" % (age, pol["supersededPagesDays"]), age))
                if source_due and not v.get("sourcePurgedAt"):
                    eligible.append(("source", "superseded %d days ago (limit %d)" % (age, pol["supersededSourceDays"]), age))
            elif v["status"] == "purged":
                if superseded_days is not None and superseded_days >= pol["supersededSourceDays"] and not v.get("sourcePurgedAt"):
                    eligible.append(("source", "superseded %d days ago (limit %d)" % (superseded_days, pol["supersededSourceDays"]), superseded_days))
            elif v["status"] in ("failed", "discarded"):
                if updated_days >= pol["failedSourceDays"] and not v.get("sourcePurgedAt"):
                    eligible.append(("source", "%s %d days ago (limit %d)" % (v["status"], updated_days, pol["failedSourceDays"]), updated_days))
        for r in reasons:
            protected.setdefault(r, []).append(v["id"])
        for kind, why, age in eligible:
            if kind == "pages":
                mine = version_keys(v)
                shared = {k for k in mine if referenced[k] - {v["id"]}}
                candidates.append({"versionId": v["id"], "editionId": v["editionId"], "seq": v["seq"], "kind": "pages", "reason": why,
                                   "bytes": v.get("pageBytes") or 0, "objects": len(mine - shared), "sharedKept": len(shared)})
            else:
                candidates.append({"versionId": v["id"], "editionId": v["editionId"], "seq": v["seq"], "kind": "source", "reason": why,
                                   "bytes": v.get("sourceBytes") or 0, "objects": 1, "sharedKept": 0})
    orphans, kept_recent, unknown = [], 0, 0
    listed = 0
    for key, size, modified in listing:
        listed += 1
        age = days_since(now, modified)
        m = PAGE_KEY.match(key)
        if key.startswith("reading-pages/"):
            if key in referenced:
                continue
            if m and m.group(1) in in_progress:
                continue
            if not m:
                unknown += 1                  # a key we do not recognise is reported, never deleted
                continue
        elif key.startswith("reading-source/"):
            if key in live_sources:
                continue
        else:
            unknown += 1
            continue
        if age is None or age < pol["orphanDays"]:
            kept_recent += 1
            continue
        orphans.append({"key": key, "bytes": size, "ageDays": round(age, 1)})
    candidates.sort(key=lambda c: (c["versionId"], c["kind"]))
    orphans.sort(key=lambda o: o["key"])
    blocked = None
    if len(orphans) > pol["orphanShareFloor"] and listed and len(orphans) / listed > pol["maxOrphanShare"]:
        blocked = "%d of %d listed objects look unreferenced: the database snapshot and the bucket disagree, nothing will be deleted" % (len(orphans), listed)
    if listed and not versions:
        blocked = "the database snapshot has no versions but the bucket is not empty: nothing will be deleted"
    canonical = {"candidates": [(c["versionId"], c["kind"]) for c in candidates], "orphans": [o["key"] for o in orphans]}
    sha = hashlib.sha256(json.dumps(canonical, sort_keys=True).encode()).hexdigest()
    return {
        "generatedAt": now.isoformat(), "policy": pol, "blocked": blocked, "planSha256": sha,
        "totals": {"versions": len(versions), "objectsListed": listed, "protected": {k: len(v) for k, v in sorted(protected.items())},
                   "candidates": len(candidates), "candidateBytes": sum(c["bytes"] for c in candidates),
                   "orphans": len(orphans), "orphanBytes": sum(o["bytes"] for o in orphans), "recentUnreferencedKept": kept_recent, "unrecognisedKept": unknown},
        "candidates": candidates, "orphans": orphans,
    }


def summary(p, verbose=False):
    t = p["totals"]
    lines = ["Retention plan %s" % p["planSha256"],
             "  versions: %d, objects listed: %d" % (t["versions"], t["objectsListed"]),
             "  protected versions: %s" % (", ".join("%s=%d" % kv for kv in t["protected"].items()) or "none"),
             "  purge candidates: %d (%.1f MB)  [%s]" % (t["candidates"], t["candidateBytes"] / 1e6,
                                                         ", ".join("%s=%d" % (k, sum(1 for c in p["candidates"] if c["kind"] == k)) for k in ("pages", "source"))),
             "  orphaned objects: %d (%.1f MB); recent unreferenced kept: %d; unrecognised kept: %d" % (t["orphans"], t["orphanBytes"] / 1e6, t["recentUnreferencedKept"], t["unrecognisedKept"])]
    if p["blocked"]:
        lines.append("  BLOCKED: " + p["blocked"])
    if verbose:
        for c in p["candidates"]:
            lines.append("  - %s %s v%d: %s, %d objects, %.1f MB, %d shared kept" % (c["kind"], c["versionId"], c["seq"], c["reason"], c["objects"], c["bytes"] / 1e6, c["sharedKept"]))
        for o in p["orphans"][:200]:
            lines.append("  - orphan %s (%.1f d old, %d bytes)" % (o["key"], o["ageDays"], o["bytes"]))
    return "\n".join(lines)


def collect(rpc, storage):
    snapshot = rpc.call("reading_runner_retention_snapshot", {})
    listing = list(storage.list("reading-pages/")) + list(storage.list("reading-source/"))
    return snapshot, listing


def apply_plan(p, rpc, storage, log=print, max_objects=5000):
    """Deletes exactly what the plan says. Version purges go through the database first (it re-checks every protection), the returned
    keys are then removed from the bucket; orphans are removed last."""
    if p["blocked"]:
        raise RetentionError(p["blocked"])
    total = sum(c["objects"] for c in p["candidates"]) + len(p["orphans"])
    if total > max_objects:
        raise RetentionError("the plan deletes %d objects, more than --max-objects %d" % (total, max_objects))
    done = {"versions": 0, "refused": 0, "objects": 0, "failedObjects": 0}
    for c in p["candidates"]:
        try:
            res = rpc.call("reading_runner_retention_purge", {"p_version_id": c["versionId"], "p_kind": c["kind"], "p_min_age": "%d hours" % p["policy"]["graceHours"]})
        except RuntimeError as e:     # the database said no (protected meanwhile): that is the safe outcome
            done["refused"] += 1
            log("refused by the database: %s %s (%s)" % (c["kind"], c["versionId"], e))
            continue
        keys = res.get("keys") if c["kind"] == "pages" else ([res["sourceKey"]] if res.get("sourceKey") else [])
        for k in keys or []:
            if not (k.startswith("reading-pages/") or k.startswith("reading-source/")):
                raise RetentionError("the database returned an unexpected key outside the reading prefixes")
            try:
                storage.delete(k)
                done["objects"] += 1
            except Exception:  # noqa: BLE001 - the object stays; the orphan sweep removes it after the orphan age
                done["failedObjects"] += 1
        done["versions"] += 1
    for o in p["orphans"]:
        try:
            storage.delete(o["key"])
            done["objects"] += 1
        except Exception:  # noqa: BLE001
            done["failedObjects"] += 1
    return done


def main(argv=None, rpc=None, storage=None, log=print):
    ap = argparse.ArgumentParser()
    ap.add_argument("--apply", action="store_true", help="delete (default: dry run)")
    ap.add_argument("--plan-sha", help="plan hash printed by the dry run; required with --apply")
    ap.add_argument("--report", help="write the full JSON plan here (never printed in CI)")
    ap.add_argument("--verbose", action="store_true")
    ap.add_argument("--max-objects", type=int, default=5000)
    for k in ("superseded-pages-days", "superseded-source-days", "failed-source-days", "orphan-days"):
        ap.add_argument("--" + k, type=int)
    a = ap.parse_args(argv)
    override = {}
    for k, name in (("superseded_pages_days", "supersededPagesDays"), ("superseded_source_days", "supersededSourceDays"), ("failed_source_days", "failedSourceDays"), ("orphan_days", "orphanDays")):
        if getattr(a, k) is not None:
            override[name] = getattr(a, k)
    if rpc is None or storage is None:
        import runner
        env = {k: v.strip() for k, v in os.environ.items()}
        for name in ("SUPABASE_URL", "SUPABASE_PUBLISHABLE_KEY", "READING_RUNNER_TOKEN", "R2_ACCOUNT_ID", "R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY", "READING_BUCKET"):
            if not env.get(name):
                print("missing required setting: %s" % name, file=sys.stderr)
                return 2
        rpc = runner.Rpc(env["SUPABASE_URL"], env["SUPABASE_PUBLISHABLE_KEY"], env["READING_RUNNER_TOKEN"])
        storage = runner.R2Storage(env["R2_ACCOUNT_ID"], env["R2_ACCESS_KEY_ID"], env["R2_SECRET_ACCESS_KEY"], env["READING_BUCKET"])
    snapshot, listing = collect(rpc, storage)
    p = plan(snapshot, listing, override)
    if a.report:
        with open(a.report, "w") as f:
            json.dump(p, f, indent=1)
    log(summary(p, a.verbose))
    if not a.apply:
        log("Dry run: nothing was deleted. To apply exactly this plan: --apply --plan-sha %s" % p["planSha256"])
        return 3 if p["blocked"] else 0
    if a.plan_sha != p["planSha256"]:
        log("Refusing to delete: --plan-sha does not match the plan computed now (%s). Run a new dry run and review it." % p["planSha256"])
        return 4
    try:
        done = apply_plan(p, rpc, storage, log, a.max_objects)
    except RetentionError as e:
        log("Refusing to delete: %s" % e)
        return 5
    log("Applied: %(versions)d purges, %(objects)d objects deleted, %(refused)d refused by the database, %(failedObjects)d objects not deleted (swept later)." % done)
    return 0


if __name__ == "__main__":
    sys.exit(main())
