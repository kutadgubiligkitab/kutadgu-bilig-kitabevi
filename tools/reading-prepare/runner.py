"""Preparation job runner: claims one queued job, prepares it, uploads the pages, reports back.

Environment (all provisioned outside the repository; none are ever printed):
  SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY   public API endpoint and key (the runner holds NO service_role key)
  READING_RUNNER_TOKEN                     long random token; the database stores only its SHA-256
  R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, READING_BUCKET   S3-compatible access to the PRIVATE reading bucket

Exit code 0 also when the queue is empty, so a scheduled workflow stays green.
"""
import concurrent.futures
import json
import os
import re
import shutil
import sys
import tempfile
import threading
import urllib.error
import urllib.request

import prepare as P

MIN_FREE_BYTES = 1024 * 1024 * 1024
UPLOAD_WORKERS = 8


class Rpc:
    def __init__(self, url, key, token, rpc_path="/rest/v1/rpc/", send_auth=True):
        self.url, self.key, self.token, self.rpc_path, self.send_auth = url.rstrip("/"), key, token, rpc_path, send_auth

    def call(self, name, args):
        args = dict(args, p_token=self.token)
        req = urllib.request.Request("%s%s%s" % (self.url, self.rpc_path, name), data=json.dumps(args).encode(), method="POST",
                                     headers=dict({"apikey": self.key, "Content-Type": "application/json"},
                                                  **({"Authorization": "Bearer " + self.key} if self.send_auth else {})))
        try:
            with urllib.request.urlopen(req, timeout=60) as r:
                body = r.read()
                return json.loads(body) if body else None
        except urllib.error.HTTPError as e:
            raise RuntimeError("rpc %s failed with HTTP %d" % (name, e.code))


class R2Storage:
    def __init__(self, account, key_id, secret, bucket):
        import boto3
        self.bucket = bucket
        self.s3 = boto3.client("s3", endpoint_url="https://%s.r2.cloudflarestorage.com" % account, aws_access_key_id=key_id,
                               aws_secret_access_key=secret, region_name="auto")

    def download(self, key, path):
        self.s3.download_file(self.bucket, key, path)

    def upload(self, key, path, content_type):
        self.s3.upload_file(path, self.bucket, key, ExtraArgs={"ContentType": content_type, "CacheControl": "private, max-age=300"})

    def size(self, key):
        try:
            return self.s3.head_object(Bucket=self.bucket, Key=key)["ContentLength"]
        except Exception:  # noqa: BLE001
            return None

    def delete(self, key):
        self.s3.delete_object(Bucket=self.bucket, Key=key)

    def list(self, prefix):
        """Yields (key, size, last_modified_iso) for every object under prefix."""
        for page in self.s3.get_paginator("list_objects_v2").paginate(Bucket=self.bucket, Prefix=prefix):
            for o in page.get("Contents", []):
                yield o["Key"], o["Size"], o["LastModified"].isoformat()


def page_keys(result):
    """Every object the result refers to: the page images and, when there is one, the generated cover."""
    for p in result["pages"]:
        for v in ("fit", "zoom"):
            if v in p:
                yield p[v]["key"], p[v]["bytes"]
    if result.get("cover"):
        yield result["cover"]["key"], result["cover"]["bytes"]


def run_once(rpc, storage, workdir=None, log=print):
    job = rpc.call("reading_runner_claim", {"p_runner": os.environ.get("GITHUB_RUN_ID", "local")})
    if not job:
        log("no queued reading job")
        return "idle"
    job_id, version_id = job["jobId"], job["versionId"]
    log("job %s attempt %s version %s" % (job_id, job["attempt"], version_id))
    work = tempfile.mkdtemp(prefix="reading-", dir=workdir)
    stop = threading.Event()

    def beat():
        while not stop.wait(60):
            try:
                rpc.call("reading_runner_heartbeat", {"p_job_id": job_id})
            except Exception:  # noqa: BLE001 - a missed beat only shortens the lease
                pass
    threading.Thread(target=beat, daemon=True).start()
    uploaded = []
    completing = False          # once the completion call has been sent, the database may already reference these objects: never delete them
    try:
        src = os.path.join(work, "source.pdf")
        if shutil.disk_usage(work).free < MIN_FREE_BYTES + 10 * int(job.get("sourceBytes") or 0):
            raise P.PrepareError("Not enough free disk space on the runner", retryable=False)
        storage.download(job["sourceKey"], src)
        if os.path.getsize(src) != int(job["sourceBytes"]):
            raise P.PrepareError("Downloaded size differs from the recorded size", retryable=True)
        out = os.path.join(work, "out")
        result = P.prepare(src, out, job.get("previous"), job.get("usedIds"), version_id, job.get("params") or None,
                           progress=lambda d, t: log("prepared %d/%d" % (d, t)), key_namespace="a%d" % int(job["attempt"]))
        problems = list(result["report"]["problems"])
        # Uploads run in parallel (the bucket API is I/O bound). Every object is recorded before its upload starts, so a failed
        # preparation can always discard what it wrote.
        def upload_one(item):
            key = item[0]
            uploaded.append(key)
            storage.upload(key, os.path.join(out, key), "image/webp")
        with concurrent.futures.ThreadPoolExecutor(max_workers=UPLOAD_WORKERS) as up:
            for fut in [up.submit(upload_one, item) for item in page_keys(result)]:
                fut.result()
        with concurrent.futures.ThreadPoolExecutor(max_workers=UPLOAD_WORKERS) as check:   # read back what is actually in the bucket
            sizes = list(check.map(lambda item: (item[0], storage.size(item[0]), item[1]), page_keys(result)))
        problems.extend("%s: stored size differs" % key for key, got, want in sizes if got != want)
        result["report"]["problems"] = problems[:20]
        result["report"]["verified"] = not problems
        if problems:
            raise P.PrepareError("Verification failed: %s" % problems[0], retryable=True)
        completing = True
        rpc.call("reading_runner_complete", {"p_job_id": job_id, "p_result": result})
        log("completed: %d pages, %d bytes" % (result["sourcePages"], result["report"]["totalBytes"]))
        # The edition is fully verified and complete: the private source PDF is no longer needed. Deleted only here, after success;
        # a failed or unverified preparation keeps it so the job can be retried. A failed delete is logged and left to retention.
        try:
            storage.delete(job["sourceKey"])
            log("source PDF deleted after a verified preparation")
        except Exception as e:  # noqa: BLE001
            log("source PDF not deleted (%s); retention will remove it" % type(e).__name__)
        return "done"
    except P.PrepareError as e:
        if not completing:
            _discard(storage, uploaded)
        _report_failure(rpc, job_id, str(e)[:1000], e.retryable, log)
        log("failed: %s" % e)
        return "failed"
    except Exception as e:  # noqa: BLE001
        if not completing:
            _discard(storage, uploaded)
        _report_failure(rpc, job_id, ("%s: %s" % (type(e).__name__, e))[:1000], True, log)
        log("failed: %s" % type(e).__name__)
        return "failed"
    finally:
        stop.set()
        shutil.rmtree(work, ignore_errors=True)


def _scrub(message):
    """Removes credential material (an AWS SigV4 header value) from an error before it is stored or logged."""
    return re.sub(r"AWS4-HMAC-SHA256[^']*", "AWS4-HMAC-SHA256 [redacted]", message)


def _report_failure(rpc, job_id, message, retryable, log):
    """Tells the database the job failed. A runner whose lease already expired (the job was handed to another attempt) is refused: that is
    expected, not an error, so it is logged and swallowed instead of crashing the workflow."""
    try:
        rpc.call("reading_runner_fail", {"p_job_id": job_id, "p_error": _scrub(message), "p_retryable": retryable})
    except Exception as e:  # noqa: BLE001
        log("could not report the failure (the job may have been reassigned): %s" % type(e).__name__)


def _discard(storage, keys):
    for k in keys:
        try:
            storage.delete(k)
        except Exception:  # noqa: BLE001 - best effort; unreferenced objects are harmless and swept by the prefix lifecycle rule
            pass


def main():
    env = {k: v.strip() for k, v in os.environ.items()}   # a pasted secret often carries a trailing newline, which breaks request signing
    for name in ("SUPABASE_URL", "SUPABASE_PUBLISHABLE_KEY", "READING_RUNNER_TOKEN", "R2_ACCOUNT_ID", "R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY", "READING_BUCKET"):
        if not env.get(name):
            print("missing required setting: %s" % name, file=sys.stderr)
            return 2
    rpc = Rpc(env["SUPABASE_URL"], env["SUPABASE_PUBLISHABLE_KEY"], env["READING_RUNNER_TOKEN"])
    storage = R2Storage(env["R2_ACCOUNT_ID"], env["R2_ACCESS_KEY_ID"], env["R2_SECRET_ACCESS_KEY"], env["READING_BUCKET"])
    handled = 0
    while handled < 3 and run_once(rpc, storage) != "idle":   # drain a few jobs per run
        handled += 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
