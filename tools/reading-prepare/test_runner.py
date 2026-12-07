"""Job-loop tests with in-memory RPC and storage. Run: python3 -m unittest -v test_runner"""
import os, shutil, tempfile, unittest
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
        return [c[0] for c in self.calls]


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

    def test_empty_queue(self):
        self.assertEqual(runner.run_once(FakeRpc(None), FakeStorage({}), log=lambda *_: None), "idle")

    def test_success_uploads_everything_then_completes(self):
        st = FakeStorage({self.job["sourceKey"]: self.data}); rpc = FakeRpc(self.job)
        self.assertEqual(runner.run_once(rpc, st, log=lambda *_: None), "done")
        self.assertEqual(rpc.names(), ["reading_runner_claim", "reading_runner_complete"])
        res = rpc.calls[1][1]["p_result"]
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

    def test_upload_failure_reports_and_leaves_no_partial_pages(self):
        st = FakeStorage({self.job["sourceKey"]: self.data}, fail_after=2); rpc = FakeRpc(self.job)
        self.assertEqual(runner.run_once(rpc, st, log=lambda *_: None), "failed")
        self.assertEqual(rpc.names(), ["reading_runner_claim", "reading_runner_fail"])
        self.assertTrue(rpc.calls[1][1]["p_retryable"])
        self.assertEqual([k for k in st.o if k.startswith("reading-pages/")], [], "partial output must be cleaned")
        self.assertNotIn(self.job["sourceKey"], st.deleted, "a failed preparation keeps the source PDF so it can be retried")

    def test_stored_size_mismatch_is_not_verified(self):
        st = FakeStorage({self.job["sourceKey"]: self.data}, corrupt=True); rpc = FakeRpc(self.job)
        self.assertEqual(runner.run_once(rpc, st, log=lambda *_: None), "failed")
        self.assertNotIn("reading_runner_complete", rpc.names())

    def test_bad_pdf_is_a_permanent_failure(self):
        st = FakeStorage({self.job["sourceKey"]: b"GIF89a" + b"x" * 100}); job = dict(self.job, sourceBytes=106); rpc = FakeRpc(job)
        self.assertEqual(runner.run_once(rpc, st, log=lambda *_: None), "failed")
        self.assertFalse(rpc.calls[1][1]["p_retryable"])
        self.assertIn("not a PDF", rpc.calls[1][1]["p_error"])

    def test_wrong_download_size_is_retryable(self):
        st = FakeStorage({self.job["sourceKey"]: self.data}); rpc = FakeRpc(dict(self.job, sourceBytes=len(self.data) + 5))
        self.assertEqual(runner.run_once(rpc, st, log=lambda *_: None), "failed")
        self.assertTrue(rpc.calls[1][1]["p_retryable"])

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
        sent = [k for k, _ in runner.page_keys(rpc.calls[1][1]["p_result"])]
        self.assertTrue(sent and all(k.startswith("reading-pages/VER/a1/") for k in sent), "the zombie wrote only under its own attempt")

    def test_each_attempt_writes_under_its_own_namespace(self):
        st = FakeStorage({self.job["sourceKey"]: self.data}); rpc = FakeRpc(dict(self.job, attempt=3))
        runner.run_once(rpc, st, log=lambda *_: None)
        keys = [k for k, _ in runner.page_keys(rpc.calls[1][1]["p_result"])]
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


if __name__ == "__main__":
    unittest.main()
