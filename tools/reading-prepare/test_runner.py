"""Job-loop tests with in-memory RPC and storage. Run: python3 -m unittest -v test_runner"""
import io, os, shutil, tempfile, unittest
from unittest import mock
import prepare as P, runner
from test_prepare import make_pdf


class FakeStorage:
    def __init__(self, objects, fail_after=None, corrupt=False):
        self.o = dict(objects); self.fail_after = fail_after; self.n = 0; self.deleted = []; self.corrupt = corrupt

    def download(self, key, path):
        with open(path, "wb") as f:
            f.write(self.o[key])

    def upload(self, key, path, ct):
        self.n += 1
        if self.fail_after is not None and self.n > self.fail_after:
            raise ConnectionError("simulated upload failure")
        with open(path, "rb") as f:
            data = f.read()
        self.o[key] = data[:-1] if self.corrupt else data

    def size(self, key):
        return len(self.o[key]) if key in self.o else None

    def delete(self, key):
        self.deleted.append(key); self.o.pop(key, None)


class FakeRpc:
    def __init__(self, job):
        self.job = job; self.calls = []

    def call(self, name, args):
        self.calls.append((name, args))
        return self.job if name == "reading_runner_claim" else None

    def names(self):
        # the question "is this job still wanted" is asked many times and is tested on its own
        return [c[0] for c in self.calls if c[0] != "reading_runner_job_state"]


class Runner(unittest.TestCase):
    def setUp(self):
        self.d = tempfile.mkdtemp()
        self.pdf = os.path.join(self.d, "s.pdf")
        make_pdf(self.pdf, [("bars", 2), "blank", ("bars", 5), ("color", 3)])
        with open(self.pdf, "rb") as f:
            self.data = f.read()
        self.job = {"jobId": "J", "attempt": 1, "versionId": "VER", "editionId": "E", "sourceKey": "reading-source/E/VER.pdf",
                    "sourceBytes": len(self.data), "params": {"workers": 2}, "previous": [], "usedIds": []}

    def tearDown(self):
        shutil.rmtree(self.d, ignore_errors=True)

    def test_a_refused_progress_report_does_not_stop_the_preparation(self):
        class NoProgress(FakeRpc):
            def call(self, name, args):
                r = super().call(name, args)
                if name == "reading_runner_progress":
                    raise RuntimeError("rpc reading_runner_progress failed with HTTP 404")
                return r
        st = FakeStorage({self.job["sourceKey"]: self.data})
        self.assertEqual(runner.run_once(NoProgress(self.job), st, log=lambda *_: None), "done")

    def test_empty_queue(self):
        self.assertEqual(runner.run_once(FakeRpc(None), FakeStorage({}), log=lambda *_: None), "idle")

    def test_success_uploads_everything_then_completes(self):
        st = FakeStorage({self.job["sourceKey"]: self.data}); rpc = FakeRpc(self.job)
        self.assertEqual(runner.run_once(rpc, st, log=lambda *_: None), "done")
        self.assertEqual(rpc.names(), ["reading_runner_claim", "reading_runner_progress", "reading_runner_complete", "reading_runner_source_deleted"])
        sent = dict(rpc.calls)
        self.assertEqual(sent["reading_runner_progress"], {"p_job_id": "J", "p_done": 4, "p_total": 4})
        res = sent["reading_runner_complete"]["p_result"]
        self.assertTrue(res["report"]["verified"]); self.assertEqual(res["sourcePages"], 4)
        for k, n in runner.page_keys(res):
            self.assertEqual(len(st.o[k]), n)
            self.assertTrue(k.startswith("reading-pages/VER/"))
        self.assertEqual(st.deleted, [self.job["sourceKey"]], "the source PDF is deleted only after the verified completion")
        # The delete removed ONLY the source: what remains in the bucket is exactly the pages and the generated cover.
        expected = {k for k, _ in runner.page_keys(res)}
        self.assertEqual(set(st.o), expected, "after the delete: exactly the pages and the cover remain, nothing else")
        self.assertIsNotNone(res["cover"], "a generated cover is part of the result")
        self.assertIn(res["cover"]["key"], st.o, "the cover is uploaded")
        self.assertEqual(len(st.o[res["cover"]["key"]]), res["cover"]["bytes"])
        self.assertTrue(res["cover"]["key"].startswith("reading-pages/VER/"))

    def test_a_runner_claims_only_jobs_of_its_own_storage(self):
        rpc = FakeRpc(None)
        runner.drain(rpc, FakeStorage({}), log=lambda *_: None, serves="production")
        self.assertEqual(rpc.calls[0][1]["p_storage"], "production")
        rpc = FakeRpc(None)
        runner.run_once(rpc, FakeStorage({}), log=lambda *_: None)
        self.assertNotIn("p_storage", rpc.calls[0][1])

    def test_a_pdf_that_could_not_be_deleted_is_not_recorded_as_deleted(self):
        st = FakeStorage({self.job["sourceKey"]: self.data}); rpc = FakeRpc(self.job)

        def refuse(key):
            raise RuntimeError("storage is down")
        source = FakeStorage({self.job["sourceKey"]: self.data})
        source.delete = refuse
        self.assertEqual(runner.run_once(rpc, st, log=lambda *_: None, source=source), "done")
        self.assertNotIn("reading_runner_source_deleted", rpc.names())

    def test_the_page_counter_has_a_short_timeout(self):
        seen = []

        class Reply(io.BytesIO):
            def __enter__(self):
                return self

            def __exit__(self, *a):
                return False

        def opener(req, timeout=None):
            seen.append(timeout)
            return Reply(b"null")
        with mock.patch.object(runner.urllib.request, "urlopen", opener):
            rpc = runner.Rpc("http://x", "k", "t")
            rpc.call("reading_runner_progress", {})
            rpc.call("reading_runner_complete", {})
        self.assertEqual(seen, [8, 60])

    def test_upload_failure_reports_and_leaves_no_partial_pages(self):
        st = FakeStorage({self.job["sourceKey"]: self.data}, fail_after=2); rpc = FakeRpc(self.job)
        self.assertEqual(runner.run_once(rpc, st, log=lambda *_: None), "failed")
        self.assertEqual(rpc.names(), ["reading_runner_claim", "reading_runner_progress", "reading_runner_fail"])
        self.assertTrue(dict(rpc.calls)["reading_runner_fail"]["p_retryable"])
        self.assertEqual([k for k in st.o if k.startswith("reading-pages/")], [], "partial output must be cleaned")
        self.assertNotIn(self.job["sourceKey"], st.deleted, "a failed preparation keeps the source PDF so it can be retried")

    def test_stored_size_mismatch_is_not_verified(self):
        st = FakeStorage({self.job["sourceKey"]: self.data}, corrupt=True); rpc = FakeRpc(self.job)
        self.assertEqual(runner.run_once(rpc, st, log=lambda *_: None), "failed")
        self.assertNotIn("reading_runner_complete", rpc.names())

    def test_bad_pdf_is_a_permanent_failure(self):
        st = FakeStorage({self.job["sourceKey"]: b"GIF89a" + b"x" * 100}); job = dict(self.job, sourceBytes=106); rpc = FakeRpc(job)
        self.assertEqual(runner.run_once(rpc, st, log=lambda *_: None), "failed")
        self.assertFalse(dict(rpc.calls)["reading_runner_fail"]["p_retryable"])
        self.assertIn("not a PDF", dict(rpc.calls)["reading_runner_fail"]["p_error"])

    class Stopping(FakeRpc):
        """Says the job was cancelled from the n-th question on; the completion is refused like the database does."""
        def __init__(self, job, after=0, answer="stopped"):
            super().__init__(job); self.after = after; self.asked = 0; self.answer = answer

        def call(self, name, args):
            r = super().call(name, args)
            if name == "reading_runner_job_state":
                self.asked += 1
                return self.answer if self.asked > self.after else "running"
            if name == "reading_runner_complete" and self.after:
                raise RuntimeError("rpc reading_runner_complete failed with HTTP 400")
            return r

    def test_a_cancelled_book_stops_and_leaves_no_file(self):
        # stopped while the pages are made (0), after the pages (1), and just before the result is saved (2)
        for after in (0, 1, 2):
            st = FakeStorage({self.job["sourceKey"]: self.data}); rpc = self.Stopping(self.job, after)
            self.assertEqual(runner.run_once(rpc, st, log=lambda *_: None), "cancelled", after)
            self.assertEqual(st.o, {}, "no page and no PDF is left")
            self.assertNotIn("reading_runner_fail", rpc.names())
            self.assertEqual("reading_runner_complete" in rpc.names(), after == 2)

    def test_a_replaced_attempt_never_deletes_the_pdf(self):
        st = FakeStorage({self.job["sourceKey"]: self.data}); rpc = self.Stopping(self.job, 0, "replaced")
        runner.run_once(rpc, st, log=lambda *_: None)
        rpc = self.Stopping(self.job, 1, "replaced"); st = FakeStorage({self.job["sourceKey"]: self.data})
        self.assertEqual(runner.run_once(rpc, st, log=lambda *_: None), "failed")
        self.assertIn(self.job["sourceKey"], st.o)

    def test_pages_are_reported_every_five(self):
        big = os.path.join(self.d, "b.pdf"); make_pdf(big, [("bars", i % 7 + 1) for i in range(12)]); seen = []
        P.prepare(big, os.path.join(self.d, "o"), params={"workers": 2}, progress=lambda d, t: seen.append((d, t)))
        self.assertEqual(seen, [(5, 12), (10, 12), (12, 12)])

    def test_file_identity_matches_the_admin_page(self):
        # the same vector as scripts/reading-admin-tests.js
        path = os.path.join(self.d, "abc")
        with open(path, "wb") as f:
            f.write(b"abc")
        self.assertEqual(runner.file_identity(path), "s1-3-4f8b42c22dd3729b519ba6f68d2da7cc5b2d606d05daed5ad5128cc03e6c6358")

    def test_the_file_the_owner_chose_is_the_file_that_is_prepared(self):
        right = runner.file_identity(self.pdf)
        st = FakeStorage({self.job["sourceKey"]: self.data})
        self.assertEqual(runner.run_once(FakeRpc(dict(self.job, params={"workers": 2, "fileId": right})), st, log=lambda *_: None), "done")
        st = FakeStorage({self.job["sourceKey"]: self.data}); rpc = FakeRpc(dict(self.job, params={"workers": 2, "fileId": right[:-1] + ("0" if right[-1] != "0" else "1")}))
        self.assertEqual(runner.run_once(rpc, st, log=lambda *_: None), "failed")
        self.assertIn("does not match the chosen file", dict(rpc.calls)["reading_runner_fail"]["p_error"])
        self.assertFalse(dict(rpc.calls)["reading_runner_fail"]["p_retryable"])
        self.assertEqual(list(st.o), [self.job["sourceKey"]], "nothing was prepared")

    def test_wrong_download_size_is_retryable(self):
        st = FakeStorage({self.job["sourceKey"]: self.data}); rpc = FakeRpc(dict(self.job, sourceBytes=len(self.data) + 5))
        self.assertEqual(runner.run_once(rpc, st, log=lambda *_: None), "failed")
        self.assertTrue(dict(rpc.calls)["reading_runner_fail"]["p_retryable"])

    def test_lost_completion_reply_never_deletes_what_the_database_may_reference(self):
        class LostReply(FakeRpc):
            def call(self, name, args):
                r = super().call(name, args)
                if name == "reading_runner_complete":
                    raise RuntimeError("connection reset after the commit")
                return r
        st = FakeStorage({self.job["sourceKey"]: self.data}); rpc = LostReply(self.job); logs = []
        self.assertEqual(runner.run_once(rpc, st, log=logs.append), "failed")
        self.assertEqual(st.deleted, [], "objects and the source must stay when the completion may have been committed")
        self.assertTrue([k for k in st.o if k.startswith("reading-pages/")])

    def test_zombie_runner_is_refused_quietly_and_only_touches_its_own_attempt(self):
        class Refusing(FakeRpc):
            def call(self, name, args):
                super().call(name, args)
                if name in ("reading_runner_complete", "reading_runner_fail"):
                    raise RuntimeError("rpc %s failed with HTTP 400" % name)
                return self.job if name == "reading_runner_claim" else None
        st = FakeStorage({self.job["sourceKey"]: self.data, "reading-pages/VER/a2/p0001.fit.webp": b"replacement attempt's object"})
        rpc = Refusing(dict(self.job, attempt=1)); logs = []
        self.assertEqual(runner.run_once(rpc, st, log=logs.append), "failed")          # no exception escapes
        self.assertIn("reading-pages/VER/a2/p0001.fit.webp", st.o, "the replacement attempt's objects are untouched")
        sent = [k for k, _ in runner.page_keys(next(a for n, a in rpc.calls if n == "reading_runner_complete")["p_result"])]
        self.assertTrue(sent and all(k.startswith("reading-pages/VER/a1/") for k in sent), "the zombie wrote only under its own attempt")

    def test_a_busy_database_is_asked_again_instead_of_preparing_the_book_again(self):
        class Busy(FakeRpc):
            left = 2
            def call(self, name, args):
                r = super().call(name, args)
                if name == "reading_runner_complete" and self.left:
                    self.left -= 1
                    raise runner.RpcError("rpc reading_runner_complete failed with HTTP 500: 57014 canceling statement", 500)
                return "running" if name == "reading_runner_job_state" else r
        st = FakeStorage({self.job["sourceKey"]: self.data}); rpc = Busy(self.job); pauses = []
        self.assertEqual(runner.run_once(rpc, st, log=lambda *_: None, sleep=pauses.append), "done")
        self.assertEqual(rpc.names().count("reading_runner_complete"), 3)
        self.assertEqual(pauses, list(runner.RETRY_PAUSES[:2]))
        self.assertNotIn("reading_runner_fail", rpc.names())

    def test_a_completion_whose_answer_was_lost_counts_as_done(self):
        class Committed(FakeRpc):
            def call(self, name, args):
                r = super().call(name, args)
                if name == "reading_runner_complete":
                    raise TimeoutError("timed out")
                return "succeeded" if name == "reading_runner_job_state" and "reading_runner_complete" in self.names() else r
        st = FakeStorage({self.job["sourceKey"]: self.data}); rpc = Committed(self.job)
        self.assertEqual(runner.run_once(rpc, st, log=lambda *_: None, sleep=lambda s: None), "done")
        self.assertEqual(rpc.names().count("reading_runner_complete"), 1)
        self.assertNotIn("reading_runner_fail", rpc.names())

    def test_a_refused_completion_is_not_repeated_and_the_database_reason_is_kept(self):
        import io, unittest.mock as m, urllib.error
        body = io.BytesIO(b'{"code":"22023","message":"Duplicate page identity p1"}')
        err = urllib.error.HTTPError("http://x", 400, "no", {}, body)
        with m.patch("urllib.request.urlopen", side_effect=err):
            with self.assertRaises(runner.RpcError) as cm:
                runner.Rpc("http://x", "k", "t" * 40).call("reading_runner_complete", {})
        self.assertEqual(str(cm.exception), "rpc reading_runner_complete failed with HTTP 400: 22023 Duplicate page identity p1")
        self.assertFalse(runner._may_pass(cm.exception))

    def test_each_attempt_writes_under_its_own_namespace(self):
        st = FakeStorage({self.job["sourceKey"]: self.data}); rpc = FakeRpc(dict(self.job, attempt=3))
        runner.run_once(rpc, st, log=lambda *_: None)
        keys = [k for k, _ in runner.page_keys(next(a for n, a in rpc.calls if n == "reading_runner_complete")["p_result"])]
        self.assertTrue(keys and all(k.startswith("reading-pages/VER/a3/") for k in keys))

    def test_logs_and_errors_never_contain_the_token_or_keys(self):
        secret = "runner-token-0123456789abcdef0123456789abcdef"
        rpc = runner.Rpc("http://127.0.0.1:1", "pubkey", secret)
        try:
            rpc.call("reading_runner_claim", {})
        except Exception as e:  # noqa: BLE001 - connection refused: a URLError, not the RuntimeError path
            self.assertNotIn(secret, str(e))
        import urllib.error
        class H(runner.Rpc):
            def call(self, name, args):
                raise RuntimeError("rpc %s failed with HTTP %d" % (name, 401))
        logs = []
        st = FakeStorage({}); job_rpc = H("http://x", "k", secret)
        with self.assertRaises(RuntimeError) as cm:
            job_rpc.call("reading_runner_claim", {})
        self.assertNotIn(secret, str(cm.exception))
        # the real error path of Rpc.call
        import io, unittest.mock as m
        err = urllib.error.HTTPError("http://x/rpc/y?token=" + secret, 401, "no", {}, io.BytesIO(b"{}"))
        with m.patch("urllib.request.urlopen", side_effect=err):
            with self.assertRaises(RuntimeError) as cm2:
                runner.Rpc("http://x", "k", secret).call("reading_runner_claim", {})
        self.assertNotIn(secret, str(cm2.exception))
        self.assertEqual(str(cm2.exception), "rpc reading_runner_claim failed with HTTP 401")

    def test_main_names_only_the_missing_settings(self):
        import contextlib, io as _io
        err = _io.StringIO()
        old = dict(os.environ)
        try:
            for k in ("SUPABASE_URL", "SUPABASE_PUBLISHABLE_KEY", "READING_RUNNER_TOKEN", "R2_ACCOUNT_ID", "R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY", "READING_BUCKET"):
                os.environ.pop(k, None)
            os.environ["READING_RUNNER_TOKEN"] = "do-not-print-this-token-0123456789abcdef"
            with contextlib.redirect_stderr(err):
                self.assertEqual(runner.main(), 2)
        finally:
            os.environ.clear(); os.environ.update(old)
        self.assertIn("SUPABASE_URL", err.getvalue()); self.assertNotIn("do-not-print", err.getvalue())


class QueueRpc:
    """Hands out the given jobs one by one, then reports an empty queue. Completion and failure are accepted and recorded."""
    def __init__(self, jobs):
        self.jobs = list(jobs); self.calls = []

    def call(self, name, args):
        self.calls.append((name, args))
        if name == "reading_runner_claim":
            return self.jobs.pop(0) if self.jobs else None
        return None

    def names(self):
        return [c[0] for c in self.calls]


class SplitBuckets(unittest.TestCase):
    setUp = Runner.setUp
    tearDown = Runner.tearDown

    def job_for(self, n):
        j = dict(self.job); j["jobId"] = "J%d" % n; j["versionId"] = "VER%d" % n
        j["sourceKey"] = "reading-source/E/VER%d.pdf" % n
        return j

    def test_source_is_read_and_deleted_in_the_source_bucket_and_pages_go_to_the_output_bucket(self):
        job = self.job_for(1)
        src = FakeStorage({job["sourceKey"]: self.data})
        out = FakeStorage({})
        self.assertEqual(runner.run_once(QueueRpc([job]), out, log=lambda *_: None, source=src), "done")
        self.assertIn(job["sourceKey"], src.deleted, "the uploaded PDF is deleted from the source bucket after success")
        self.assertTrue(any(k.startswith("reading-pages/") for k in out.o), "page images are written to the output bucket")
        self.assertEqual(out.deleted, [], "nothing is deleted from the output bucket on success")
        self.assertFalse(any(k.startswith("reading-pages/") for k in src.o), "no page image is written to the source bucket")

    def test_drain_prepares_every_queued_job_in_one_run(self):
        jobs = [self.job_for(n) for n in (1, 2, 3)]
        src = FakeStorage({j["sourceKey"]: self.data for j in jobs})
        out = FakeStorage({})
        rpc = QueueRpc(jobs)
        counts = runner.drain(rpc, out, source=src, log=lambda *_: None)
        self.assertEqual(counts, {"done": 3, "failed": 0, "cancelled": 0})
        self.assertEqual(rpc.names().count("reading_runner_complete"), 3)
        self.assertEqual(rpc.names()[-1], "reading_runner_claim", "the last claim found the queue empty")

    def test_one_failed_job_does_not_stop_the_queue(self):
        good = self.job_for(2)
        bad = self.job_for(1)            # its source is not in the source bucket: the download fails
        src = FakeStorage({good["sourceKey"]: self.data})
        out = FakeStorage({})
        rpc = QueueRpc([bad, good])
        counts = runner.drain(rpc, out, source=src, log=lambda *_: None)
        self.assertEqual(counts, {"done": 1, "failed": 1, "cancelled": 0})
        self.assertIn("reading_runner_fail", rpc.names())

    def test_a_run_never_claims_more_than_the_job_cap(self):
        jobs = [self.job_for(n) for n in (1, 2, 3, 4)]
        src = FakeStorage({j["sourceKey"]: self.data for j in jobs})
        rpc = QueueRpc(jobs)
        counts = runner.drain(rpc, FakeStorage({}), source=src, log=lambda *_: None, max_jobs=2)
        self.assertEqual(counts, {"done": 2, "failed": 0, "cancelled": 0})
        self.assertEqual(rpc.names().count("reading_runner_claim"), 2)
        self.assertEqual(len(rpc.jobs), 2, "the jobs over the cap stay queued for the next run")

    def test_a_run_stops_claiming_after_its_time_budget(self):
        jobs = [self.job_for(n) for n in (1, 2)]
        src = FakeStorage({j["sourceKey"]: self.data for j in jobs})
        ticks = iter([0, 0, 4000, 4000])          # the clock reads past the budget before the second claim
        rpc = QueueRpc(jobs)
        counts = runner.drain(rpc, FakeStorage({}), source=src, log=lambda *_: None, clock=lambda: next(ticks), budget=3600)
        self.assertEqual(counts, {"done": 1, "failed": 0, "cancelled": 0})
        self.assertEqual(len(rpc.jobs), 1)

    def test_missing_buckets_are_named_without_any_secret_value(self):
        import contextlib, io as _io
        err = _io.StringIO()
        old = dict(os.environ)
        try:
            for k in ("SUPABASE_URL", "SUPABASE_PUBLISHABLE_KEY", "READING_RUNNER_TOKEN", "R2_ACCOUNT_ID", "R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY", "READING_BUCKET", "READING_SOURCE_BUCKET", "READING_OUTPUT_BUCKET"):
                os.environ.pop(k, None)
            os.environ.update({"SUPABASE_URL": "https://x.test", "SUPABASE_PUBLISHABLE_KEY": "pub", "READING_RUNNER_TOKEN": "tok-do-not-print",
                               "R2_ACCOUNT_ID": "acct", "R2_ACCESS_KEY_ID": "kid", "R2_SECRET_ACCESS_KEY": "sec-do-not-print"})
            with contextlib.redirect_stderr(err):
                self.assertEqual(runner.main(), 2)
        finally:
            os.environ.clear(); os.environ.update(old)
        self.assertIn("READING_SOURCE_BUCKET", err.getvalue()); self.assertIn("READING_OUTPUT_BUCKET", err.getvalue())
        self.assertNotIn("do-not-print", err.getvalue())


if __name__ == "__main__":
    unittest.main()
