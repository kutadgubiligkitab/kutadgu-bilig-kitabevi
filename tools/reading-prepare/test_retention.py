"""Retention planner / applier tests with in-memory snapshot, listing, RPC and storage. Run: python3 -m unittest -v test_retention"""
import datetime as dt
import unittest

import retention as R

NOW = dt.datetime(2026, 12, 4, 12, 0, tzinfo=dt.timezone.utc)
E1 = "e0000000-0000-4000-8000-000000000001"


def vid(n):
    return "00000000-0000-4000-8000-%012d" % n


def ago(days=0, hours=0):
    return (NOW - dt.timedelta(days=days, hours=hours)).isoformat()


def ver(n, status="prepared", seq=None, superseded=None, updated=None, published=False, previous=False, active=False, keys=None, edition=E1, source_purged=None):
    key_list = keys if keys is not None else ["reading-pages/%s/a1/p1.fit.webp" % vid(n), "reading-pages/%s/a1/p1.zoom.webp" % vid(n)]
    return {"id": vid(n), "editionId": edition, "seq": seq or n, "status": status, "editionStatus": "published", "createdAt": ago(200), "updatedAt": updated or ago(100),
            "preparedAt": ago(100), "supersededAt": superseded, "sourceKey": "reading-source/%s/%s.pdf" % (edition, vid(n)), "sourceBytes": 30_000_000,
            "sourcePurgedAt": source_purged, "pagesPurgedAt": None, "isPublished": published, "isPrevious": previous, "activeJob": active,
            "pageBytes": 1000 * len(key_list), "keys": key_list if status == "prepared" else []}


def snapshot(*versions):
    return {"now": NOW.isoformat(), "versions": list(versions)}


def listing_for(snap, extra=()):
    out = []
    for v in snap["versions"]:
        out += [(k, 1000, ago(100)) for k in v["keys"]]
        if v.get("coverKey"):
            out.append((v["coverKey"], 1000, ago(100)))
        out.append((v["sourceKey"], v["sourceBytes"], ago(100)))
    return out + list(extra)


class Fakes:
    def __init__(self, snap, objects, refuse=()):
        self.snap, self.objects, self.refuse, self.calls, self.deleted = snap, dict(objects), set(refuse), [], []

    def call(self, name, args):
        self.calls.append((name, args))
        if name == "reading_runner_retention_snapshot":
            return self.snap
        if name == "reading_runner_retention_purge":
            if args["p_version_id"] in self.refuse:
                raise RuntimeError("rpc reading_runner_retention_purge failed with HTTP 400")
            v = next(x for x in self.snap["versions"] if x["id"] == args["p_version_id"])
            if args["p_kind"] == "pages":
                # mirrors reading_runner_retention_purge: page images and the generated cover, minus anything another version still uses
                def refs(x):
                    return set(x["keys"]) | ({x["coverKey"]} if x.get("coverKey") else set())
                others = {k for o in self.snap["versions"] if o["id"] != v["id"] for k in refs(o)}
                return {"keys": [k for k in sorted(refs(v)) if k not in others]}
            return {"sourceKey": v["sourceKey"]}

    def list(self, prefix):
        return [(k, s, m) for k, (s, m) in self.objects.items() if k.startswith(prefix)]

    def delete(self, key):
        self.deleted.append(key)
        self.objects.pop(key, None)


def fakes_for(snap, extra=()):
    return Fakes(snap, {k: (s, m) for k, s, m in listing_for(snap, extra)})


class Protections(unittest.TestCase):
    def kinds(self, p):
        return {(c["versionId"], c["kind"]) for c in p["candidates"]}

    def test_published_and_rollback_versions_are_never_candidates_however_old(self):
        s = snapshot(ver(1, superseded=ago(900), updated=ago(900), previous=True), ver(2, superseded=None, updated=ago(900), published=True))
        p = R.plan(s, listing_for(s))
        self.assertEqual(p["candidates"], [])
        self.assertEqual(p["totals"]["protected"], {"published": 1, "rollback": 1})

    def test_active_upload_or_job_is_protected_even_when_ancient(self):
        s = snapshot(ver(1, status="uploading", updated=ago(400)), ver(2, status="prepared", active=True, superseded=ago(400), updated=ago(400)),
                     ver(3, status="queued", updated=ago(400)), ver(9, published=True, seq=9))
        p = R.plan(s, listing_for(s))
        self.assertEqual(p["candidates"], [])
        self.assertEqual(p["totals"]["protected"]["in-progress"], 3)

    def test_delivery_grace_protects_a_just_replaced_version(self):
        s = snapshot(ver(1, superseded=ago(hours=2), updated=ago(hours=2)), ver(2, published=True), ver(3, previous=True))
        p = R.plan(s, listing_for(s), {"supersededPagesDays": 0, "graceHours": 0})   # the 24 h floor cannot be configured away
        self.assertEqual(p["candidates"], [])
        self.assertEqual(p["totals"]["protected"].get("delivery-grace"), 1)
        self.assertEqual(p["policy"]["graceHours"], 24)

    def test_superseded_version_becomes_a_candidate_only_after_the_retention_period(self):
        young = snapshot(ver(1, superseded=ago(29), updated=ago(29)), ver(2, published=True), ver(3, previous=True))
        self.assertEqual(R.plan(young, listing_for(young))["candidates"], [])
        old = snapshot(ver(1, superseded=ago(31), updated=ago(31)), ver(2, published=True), ver(3, previous=True))
        p = R.plan(old, listing_for(old))
        self.assertEqual(self.kinds(p), {(vid(1), "pages")})            # the 30-day page limit; the original PDF is kept 180 days
        older = snapshot(ver(1, superseded=ago(181), updated=ago(181)), ver(2, published=True), ver(3, previous=True))
        self.assertEqual(self.kinds(R.plan(older, listing_for(older))), {(vid(1), "pages"), (vid(1), "source")})

    def test_newest_unpublished_candidate_is_kept_but_an_abandoned_one_is_not(self):
        waiting = snapshot(ver(1, published=True), ver(2, updated=ago(120), seq=2))
        p = R.plan(waiting, listing_for(waiting))
        self.assertEqual(p["candidates"], [])
        self.assertEqual(p["totals"]["protected"].get("pending-candidate"), 1)
        abandoned = snapshot(ver(1, published=True), ver(2, updated=ago(200), seq=2), ver(3, updated=ago(5), seq=3))
        self.assertEqual(self.kinds(R.plan(abandoned, listing_for(abandoned))), {(vid(2), "pages"), (vid(2), "source")})

    def test_failed_upload_source_goes_after_30_days_not_before(self):
        s = snapshot(ver(1, status="failed", updated=ago(20)), ver(2, status="discarded", updated=ago(40)), ver(3, published=True))
        self.assertEqual(self.kinds(R.plan(s, listing_for(s))), {(vid(2), "source")})

    def test_purged_version_does_not_offer_pages_again_and_source_follows_its_own_limit(self):
        s = snapshot(ver(1, status="purged", superseded=ago(100), updated=ago(100)), ver(2, published=True))
        self.assertEqual(R.plan(s, listing_for(s))["candidates"], [])
        s = snapshot(ver(1, status="purged", superseded=ago(200), updated=ago(200)), ver(2, published=True))
        self.assertEqual(self.kinds(R.plan(s, listing_for(s))), {(vid(1), "source")})

    def test_shared_page_objects_referenced_by_a_retained_version_are_kept(self):
        shared = "reading-pages/%s/a1/shared.fit.webp" % vid(2)
        s = snapshot(ver(1, superseded=ago(60), updated=ago(60), keys=["reading-pages/%s/a1/own.fit.webp" % vid(1), shared]),
                     ver(2, published=True, keys=[shared]), ver(3, previous=True))
        p = R.plan(s, listing_for(s))
        c = [x for x in p["candidates"] if x["kind"] == "pages"][0]
        self.assertEqual((c["objects"], c["sharedKept"]), (1, 1))
        fk = fakes_for(s)
        R.apply_plan(p, fk, fk)
        self.assertNotIn(shared, fk.deleted)
        self.assertIn("reading-pages/%s/a1/own.fit.webp" % vid(1), fk.deleted)


class Orphans(unittest.TestCase):
    def test_old_unreferenced_objects_are_orphans_recent_and_active_ones_are_not(self):
        s = snapshot(ver(1, published=True), ver(2, status="preparing", active=True, keys=[]))
        extra = [
            ("reading-pages/%s/a1/stale.fit.webp" % vid(1), 500, ago(30)),                 # old leftover of an earlier attempt: orphan
            ("reading-pages/%s/a2/fresh.fit.webp" % vid(1), 500, ago(1)),                   # younger than the orphan age: kept
            ("reading-pages/%s/a1/p9.fit.webp" % vid(2), 500, ago(60)),                    # prefix of a version being prepared: kept
            ("reading-pages/00000000-0000-4000-8000-000000009999/a1/x.webp", 500, ago(30)),  # version unknown to the database: orphan
            ("reading-source/%s/%s.pdf" % (E1, vid(77)), 900, ago(30)),                    # source of no version: orphan
            ("reading-pages/not-a-version/x.webp", 5, ago(99)),                              # unrecognised layout: never deleted
            ("somewhere-else/x", 5, ago(99)),                                               # outside both prefixes: never deleted
        ]
        p = R.plan(s, listing_for(s, extra))
        self.assertEqual({o["key"] for o in p["orphans"]}, {
            "reading-pages/%s/a1/stale.fit.webp" % vid(1), "reading-pages/00000000-0000-4000-8000-000000009999/a1/x.webp", "reading-source/%s/%s.pdf" % (E1, vid(77))})
        self.assertEqual(p["totals"]["unrecognisedKept"], 2)
        self.assertEqual(p["totals"]["recentUnreferencedKept"], 1)

    def test_a_wrong_snapshot_blocks_the_run_instead_of_deleting_the_bucket(self):
        listing = [("reading-pages/%s/a1/p%d.webp" % (vid(1), i), 1000, ago(90)) for i in range(60)]
        p = R.plan(snapshot(), listing)
        self.assertIsNotNone(p["blocked"])
        with self.assertRaises(R.RetentionError):
            R.apply_plan(p, None, None)
        s = snapshot(ver(1, published=True))                       # the snapshot knows one version, the bucket holds 60 foreign objects
        p = R.plan(s, listing_for(s, listing))
        self.assertIsNotNone(p["blocked"])


class Apply(unittest.TestCase):
    def setUp(self):
        self.snap = snapshot(ver(1, superseded=ago(60), updated=ago(60)), ver(2, published=True), ver(3, previous=True))
        self.extra = [("reading-pages/%s/a1/stale.webp" % vid(2), 10, ago(30))]

    def test_dry_run_deletes_nothing_and_prints_the_hash(self):
        fk = fakes_for(self.snap, self.extra); out = []
        self.assertEqual(R.main([], fk, fk, out.append), 0)
        self.assertEqual(fk.deleted, [])
        self.assertTrue(any("--apply --plan-sha" in line for line in out))
        self.assertFalse([c for c in fk.calls if c[0] == "reading_runner_retention_purge"], "a dry run must not call purge")

    def test_apply_requires_the_reviewed_hash(self):
        fk = fakes_for(self.snap, self.extra); out = []
        self.assertEqual(R.main(["--apply"], fk, fk, out.append), 4)
        self.assertEqual(R.main(["--apply", "--plan-sha", "0" * 64], fk, fk, out.append), 4)
        self.assertEqual(fk.deleted, [])
        self.assertFalse([c for c in fk.calls if c[0] == "reading_runner_retention_purge"])

    def test_apply_with_the_hash_deletes_exactly_the_plan(self):
        fk = fakes_for(self.snap, self.extra)
        p = R.plan(*R.collect(fk, fk))
        out = []
        self.assertEqual(R.main(["--apply", "--plan-sha", p["planSha256"]], fk, fk, out.append), 0)
        self.assertEqual(set(fk.deleted), {"reading-pages/%s/a1/p1.fit.webp" % vid(1), "reading-pages/%s/a1/p1.zoom.webp" % vid(1), "reading-pages/%s/a1/stale.webp" % vid(2)})
        for k in ("reading-pages/%s/a1/p1.fit.webp" % vid(2), "reading-pages/%s/a1/p1.fit.webp" % vid(3)):
            self.assertIn(k, fk.objects)                           # published and rollback pages survive
        self.assertIn("reading-source/%s/%s.pdf" % (E1, vid(1)), fk.objects)   # the PDF is kept: its 180 days are not over
        purge_args = [c[1] for c in fk.calls if c[0] == "reading_runner_retention_purge"][0]
        self.assertEqual(purge_args["p_min_age"], "24 hours")

    def test_a_plan_that_changed_since_the_review_is_refused(self):
        fk = fakes_for(self.snap, self.extra)
        reviewed = R.plan(*R.collect(fk, fk))["planSha256"]
        fk.snap = snapshot(ver(1, superseded=ago(60), updated=ago(60), published=True), ver(2), ver(3, previous=True))   # v1 went live meanwhile
        out = []
        self.assertEqual(R.main(["--apply", "--plan-sha", reviewed], fk, fk, out.append), 4)
        self.assertEqual(fk.deleted, [])

    def test_a_refusal_by_the_database_deletes_nothing_for_that_version(self):
        fk = fakes_for(self.snap, self.extra); fk.refuse = {vid(1)}
        p = R.plan(*R.collect(fk, fk)); out = []
        self.assertEqual(R.main(["--apply", "--plan-sha", p["planSha256"]], fk, fk, out.append), 0)
        self.assertEqual(fk.deleted, ["reading-pages/%s/a1/stale.webp" % vid(2)])   # only the orphan
        self.assertTrue(any("refused by the database" in line for line in out))

    def test_max_objects_guard(self):
        fk = fakes_for(self.snap, self.extra); p = R.plan(*R.collect(fk, fk))
        self.assertEqual(R.main(["--apply", "--plan-sha", p["planSha256"], "--max-objects", "1"], fk, fk, lambda *_: None), 5)
        self.assertEqual(fk.deleted, [])

    def test_an_unexpected_key_from_the_database_aborts(self):
        fk = fakes_for(self.snap)
        fk.call_orig = fk.call
        fk.call = lambda n, a: {"keys": ["somewhere-else/x"]} if n == "reading_runner_retention_purge" else fk.call_orig(n, a)
        p = R.plan(*R.collect(fk, fk))
        with self.assertRaises(R.RetentionError):
            R.apply_plan(p, fk, fk)

    def test_report_never_contains_secrets_or_private_field_names(self):
        fk = fakes_for(self.snap, self.extra)
        p = R.plan(*R.collect(fk, fk))
        text = R.summary(p, True) + str(p)
        for word in ("token", "secret", "evidence", "rights"):
            self.assertNotIn(word, text.lower())



class GeneratedCover(unittest.TestCase):
    """A published edition's cover.webp is never planned for deletion (the Stage 146 cover is an object of its version)."""

    def _cover(self, n):
        return "reading-pages/%s/cover.webp" % vid(n)

    def test_a_published_cover_is_never_a_candidate_or_orphan_and_is_never_deleted(self):
        pub_cover = self._cover(2)
        pub_keys = ["reading-pages/%s/a1/p1.fit.webp" % vid(2), pub_cover]
        old_keys = ["reading-pages/%s/a1/p1.fit.webp" % vid(1), self._cover(1)]
        s = snapshot(ver(1, superseded=ago(60), updated=ago(60), keys=old_keys),
                     dict(ver(2, published=True, keys=pub_keys), coverKey=pub_cover), ver(3, previous=True, keys=[]))
        s["versions"][0]["coverKey"] = self._cover(1)
        p = R.plan(s, listing_for(s))
        self.assertNotIn(pub_cover, [o["key"] for o in p["orphans"]])
        self.assertNotIn(pub_cover, [k for c in p["candidates"] for k in (c.get("keys") or [])])
        fk = fakes_for(s)
        R.apply_plan(p, fk, fk)
        self.assertNotIn(pub_cover, fk.deleted, "the published cover survives an apply")
        self.assertNotIn("reading-pages/%s/a1/p1.fit.webp" % vid(2), fk.deleted)

    def test_a_cover_missing_from_the_keys_list_is_still_protected_by_its_cover_key(self):
        pub_cover = self._cover(2)
        s = snapshot(ver(2, published=True, keys=["reading-pages/%s/a1/p1.fit.webp" % vid(2)]),
                     dict(ver(3, previous=True, keys=[]), coverKey=None))
        s["versions"][0]["coverKey"] = pub_cover
        p = R.plan(s, listing_for(s, extra=[(pub_cover, 1000, ago(400))]))
        self.assertNotIn(pub_cover, [o["key"] for o in p["orphans"]], "an old cover of a published version is not an orphan")

    def test_a_superseded_cover_goes_with_its_pages_unless_another_version_still_uses_it(self):
        gone = self._cover(1)
        kept = self._cover(3)
        s = snapshot(dict(ver(1, superseded=ago(60), updated=ago(60), keys=["reading-pages/%s/a1/p1.fit.webp" % vid(1)]), coverKey=gone),
                     dict(ver(2, published=True, keys=["reading-pages/%s/a1/p1.fit.webp" % vid(2)]), coverKey=kept),
                     dict(ver(3, superseded=ago(60), updated=ago(60), keys=[]), coverKey=kept))
        p = R.plan(s, listing_for(s))
        fk = fakes_for(s)
        R.apply_plan(p, fk, fk)
        self.assertIn(gone, fk.deleted, "the superseded version's own cover is purged with its pages")
        self.assertNotIn(kept, fk.deleted, "a cover that a retained version still uses is kept")


if __name__ == "__main__":
    unittest.main()
