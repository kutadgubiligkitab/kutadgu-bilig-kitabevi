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
        self.assertNotIn(self.job["sourceKey"], st.deleted)       # the private source is never removed by the runner

    def test_upload_failure_reports_and_leaves_no_partial_pages(self):
        st = FakeStorage({self.job["sourceKey"]: self.data}, fail_after=2); rpc = FakeRpc(self.job)
        self.assertEqual(runner.run_once(rpc, st, log=lambda *_: None), "failed")
        self.assertEqual(rpc.names(), ["reading_runner_claim", "reading_runner_fail"])
        self.assertTrue(rpc.calls[1][1]["p_retryable"])
        self.assertEqual([k for k in st.o if k.startswith("reading-pages/")], [], "partial output must be cleaned")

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


if __name__ == "__main__":
    unittest.main()
