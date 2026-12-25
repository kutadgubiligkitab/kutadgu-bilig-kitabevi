"""Preparation job runner: claims one queued job, prepares it, uploads the pages, reports back.

Environment (all provisioned outside the repository; none are ever printed):
  SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY   public API endpoint and key (the runner holds NO service_role key)
  READING_RUNNER_TOKEN                     long random token; the database stores only its SHA-256
  R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY                  S3-compatible access to the PRIVATE buckets
  READING_SOURCE_BUCKET   the bucket holding uploaded source PDFs (read, and the source deleted after success)
  READING_OUTPUT_BUCKET   the bucket the page images and cover are written to (the bucket the Worker serves from)
  READING_BUCKET          legacy single bucket: used for either role when its own variable is not set (the preview workflow)

  READING_STORAGE         which storage this runner serves ("production" or "preview"): it only claims jobs uploaded to that one

Exit code 0 also when the queue is empty, so a scheduled workflow stays green.
"""
import concurrent.futures
import hashlib
import json
import os
import re
import shutil
import sys
import tempfile
import threading
import time
import http.client
import urllib.error
import urllib.request

import prepare as P

MIN_FREE_BYTES = 1024 * 1024 * 1024
UPLOAD_WORKERS = 8
# A run claims jobs until the queue is empty, but never more than MAX_JOBS_PER_RUN jobs or after JOB_BUDGET_SECONDS, so it always ends
# before the workflow's 90-minute limit (a job that is still running at the budget finishes; no new one is claimed).
MAX_JOBS_PER_RUN = 25
JOB_BUDGET_SECONDS = 60 * 60
# The page counter is only for the owner's screen: a slow database must not hold the preparation back.
QUICK_CALLS = {"reading_runner_progress": 8, "reading_runner_job_state": 8}
# A busy database answers the last step late or not at all. Preparing a whole book again costs far more than asking again, so the
# completion (and the report of a failure) is repeated after these pauses, in seconds, before the job is given up.
RETRY_PAUSES = (20, 60, 180)


class Cancelled(Exception):
    """Staff pressed «cancel» for this book: nothing it produced is kept."""


class RpcError(RuntimeError):
    def __init__(self, message, status):
        super().__init__(message)
        self.status = status


class Rpc:
    def __init__(self, url, key, token, rpc_path="/rest/v1/rpc/", send_auth=True):
        self.url, self.key, self.token, self.rpc_path, self.send_auth = url.rstrip("/"), key, token, rpc_path, send_auth

    def call(self, name, args):
        args = dict(args, p_token=self.token)
        req = urllib.request.Request("%s%s%s" % (self.url, self.rpc_path, name), data=json.dumps(args).encode(), method="POST",
                                     headers=dict({"apikey": self.key, "Content-Type": "application/json"},
                                                  **({"Authorization": "Bearer " + self.key} if self.send_auth else {})))
        try:
            with urllib.request.urlopen(req, timeout=QUICK_CALLS.get(name, 60)) as r:
                body = r.read()
                return json.loads(body) if body else None
        except urllib.error.HTTPError as e:
            # the database's own words ("canceling statement due to statement timeout") are what tells a busy server from a bad book
            try:
                why = json.loads(e.read())
                why = " ".join(str(why[k]) for k in ("code", "message") if why.get(k))[:200]
            except Exception:  # noqa: BLE001
                why = ""
            why = why.replace(self.token, "[redacted]") if self.token else why
            raise RpcError("rpc %s failed with HTTP %d%s" % (name, e.code, ": " + why if why else ""), e.code)


def _may_pass(error):
    """A server error or a lost connection may pass; a refusal (4xx) will be refused again."""
    return error.status >= 500 if isinstance(error, RpcError) else isinstance(error, (OSError, http.client.HTTPException))


def _complete(rpc, job_id, result, log, sleep):
    for pause in RETRY_PAUSES + (None,):
        try:
            rpc.call("reading_runner_complete", {"p_job_id": job_id, "p_result": result})
            return
        except Exception as e:  # noqa: BLE001
            # the answer to an earlier try may have been lost after the database had finished the job
            try:
                if rpc.call("reading_runner_job_state", {"p_job_id": job_id}) == "succeeded":
                    return
            except Exception:  # noqa: BLE001
                pass
            if pause is None or not _may_pass(e):
                raise
            log("saving did not go through (%s); trying again in %d s" % (e, pause))
            sleep(pause)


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


IDENTITY_BLOCK = 8 * 1024 * 1024


def file_identity(path):
    """The same value the admin page computes for the chosen file: SHA-256 over the SHA-256 of every 8 MiB block."""
    digests = hashlib.sha256()
    size = 0
    with open(path, "rb") as f:
        while True:
            block = f.read(IDENTITY_BLOCK)
            if not block:
                break
            size += len(block)
            digests.update(hashlib.sha256(block).digest())
    return "s1-%d-%s" % (size, digests.hexdigest())


def run_once(rpc, storage, workdir=None, log=print, source=None, serves=None, sleep=time.sleep):
    """Claims and prepares one job. `storage` is the output bucket; `source` (default: the same bucket) holds the uploaded PDF."""
    source = source or storage
    claim = {"p_runner": os.environ.get("GITHUB_RUN_ID", "local")}
    if serves:
        claim["p_storage"] = serves
    job = rpc.call("reading_runner_claim", claim)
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

    def stopped():
        # True only when the database says so: a slow or missing answer never stops a preparation
        try:
            return rpc.call("reading_runner_job_state", {"p_job_id": job_id}) == "stopped"
        except Exception:  # noqa: BLE001
            return False

    def cancelled():
        _discard(storage, uploaded)
        _discard(source, [job["sourceKey"]])
        log("cancelled by staff")
        return "cancelled"
    uploaded = []
    completing = False          # once the completion call has been sent, the database may already reference these objects: never delete them
    try:
        src = os.path.join(work, "source.pdf")
        if shutil.disk_usage(work).free < MIN_FREE_BYTES + 10 * int(job.get("sourceBytes") or 0):
            raise P.PrepareError("Not enough free disk space on the runner", retryable=True)
        source.download(job["sourceKey"], src)
        if os.path.getsize(src) != int(job["sourceBytes"]):
            raise P.PrepareError("Downloaded size differs from the recorded size", retryable=True)
        expected = (job.get("params") or {}).get("fileId")
        if expected and file_identity(src) != expected:
            raise P.PrepareError("The uploaded file does not match the chosen file", retryable=False)
        out = os.path.join(work, "out")

        def report(done, total):
            log("prepared %d/%d" % (done, total))
            try:
                rpc.call("reading_runner_progress", {"p_job_id": job_id, "p_done": done, "p_total": total})
            except Exception:  # noqa: BLE001 - only the owner's page counter depends on it
                pass
            if stopped():
                raise Cancelled()
        result = P.prepare(src, out, job.get("previous"), job.get("usedIds"), version_id, job.get("params") or None,
                           progress=report, key_namespace="a%d" % int(job["attempt"]))
        problems = list(result["report"]["problems"])
        # Uploads run in parallel (the bucket API is I/O bound). Every object is recorded before its upload starts, so a failed
        # preparation can always discard what it wrote.
        def upload_one(item):
            key = item[0]
            uploaded.append(key)
            if len(uploaded) % 100 == 0 and stopped():
                raise Cancelled()
            storage.upload(key, os.path.join(out, key), "image/webp")
        with concurrent.futures.ThreadPoolExecutor(max_workers=UPLOAD_WORKERS) as up:
            for fut in [up.submit(upload_one, item) for item in page_keys(result)]:
                try:
                    fut.result()
                except BaseException:
                    up.shutdown(wait=True, cancel_futures=True)
                    raise
        with concurrent.futures.ThreadPoolExecutor(max_workers=UPLOAD_WORKERS) as check:   # read back what is actually in the bucket
            sizes = list(check.map(lambda item: (item[0], storage.size(item[0]), item[1]), page_keys(result)))
        problems.extend("%s: stored size differs" % key for key, got, want in sizes if got != want)
        result["report"]["problems"] = problems[:20]
        result["report"]["verified"] = not problems
        if problems:
            raise P.PrepareError("Verification failed: %s" % problems[0], retryable=True)
        if stopped():
            raise Cancelled()
        completing = True
        _complete(rpc, job_id, result, log, sleep)
        log("completed: %d pages, %d bytes" % (result["sourcePages"], result["report"]["totalBytes"]))
        # The edition is fully verified and complete: the private source PDF is no longer needed. Deleted only here, after success;
        # a failed or unverified preparation keeps it so the job can be retried. A failed delete is logged and left to retention.
        try:
            source.delete(job["sourceKey"])
            log("source PDF deleted after a verified preparation")
        except Exception as e:  # noqa: BLE001
            log("source PDF not deleted (%s); retention will remove it" % type(e).__name__)
        else:
            try:
                rpc.call("reading_runner_source_deleted", {"p_job_id": job_id})
            except Exception as e:  # noqa: BLE001 - only the record is missing; the retention check finds the PDF gone
                log("source deletion not recorded (%s)" % type(e).__name__)
        return "done"
    except Cancelled:
        return cancelled()
    except P.PrepareError as e:
        if stopped():
            return cancelled()
        if not completing:
            _discard(storage, uploaded)
        _report_failure(rpc, job_id, str(e)[:1000], e.retryable, log, sleep)
        log("failed: %s" % e)
        return "failed"
    except Exception as e:  # noqa: BLE001
        if stopped():             # also when the completion was refused: the database holds no page of a stopped job
            return cancelled()
        if not completing:
            _discard(storage, uploaded)
        _report_failure(rpc, job_id, ("%s: %s" % (type(e).__name__, e))[:1000], True, log, sleep)
        log("failed: %s" % type(e).__name__)
        return "failed"
    finally:
        stop.set()
        shutil.rmtree(work, ignore_errors=True)


def drain(rpc, storage, source=None, log=print, clock=time.monotonic, max_jobs=MAX_JOBS_PER_RUN, budget=JOB_BUDGET_SECONDS, serves=None):
    """Prepares queued jobs one after another until the queue is empty or a limit is reached. One failed job never stops the rest."""
    started = clock()
    counts = {"done": 0, "failed": 0, "cancelled": 0}
    while sum(counts.values()) < max_jobs and clock() - started < budget:
        outcome = run_once(rpc, storage, log=log, source=source, serves=serves)
        if outcome == "idle":
            break
        counts[outcome] += 1
    log("run finished: %d prepared, %d failed, %d cancelled" % (counts["done"], counts["failed"], counts["cancelled"]))
    return counts


def _scrub(message):
    """Removes credential material (an AWS SigV4 header value) from an error before it is stored or logged."""
    return re.sub(r"AWS4-HMAC-SHA256[^']*", "AWS4-HMAC-SHA256 [redacted]", message)


def _report_failure(rpc, job_id, message, retryable, log, sleep=time.sleep):
    """Tells the database the job failed. A runner whose lease already expired (the job was handed to another attempt) is refused: that is
    expected, not an error, so it is logged and swallowed instead of crashing the workflow."""
    for pause in RETRY_PAUSES + (None,):
        try:
            rpc.call("reading_runner_fail", {"p_job_id": job_id, "p_error": _scrub(message), "p_retryable": retryable})
            return
        except Exception as e:  # noqa: BLE001
            if pause is None or not _may_pass(e):
                log("could not report the failure (the job may have been reassigned): %s" % type(e).__name__)
                return
            sleep(pause)


def _discard(storage, keys):
    for k in keys:
        try:
            storage.delete(k)
        except Exception:  # noqa: BLE001 - best effort; unreferenced objects are harmless and swept by the prefix lifecycle rule
            pass


def main():
    env = {k: v.strip() for k, v in os.environ.items()}   # a pasted secret often carries a trailing newline, which breaks request signing
    source_bucket = env.get("READING_SOURCE_BUCKET") or env.get("READING_BUCKET")
    output_bucket = env.get("READING_OUTPUT_BUCKET") or env.get("READING_BUCKET")
    required = ["SUPABASE_URL", "SUPABASE_PUBLISHABLE_KEY", "READING_RUNNER_TOKEN", "R2_ACCOUNT_ID", "R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY"]
    missing = [name for name in required if not env.get(name)]
    if not source_bucket:
        missing.append("READING_SOURCE_BUCKET")
    if not output_bucket:
        missing.append("READING_OUTPUT_BUCKET")
    if missing:
        for name in missing:
            print("missing required setting: %s" % name, file=sys.stderr)
        return 2
    rpc = Rpc(env["SUPABASE_URL"], env["SUPABASE_PUBLISHABLE_KEY"], env["READING_RUNNER_TOKEN"])
    keys = (env["R2_ACCOUNT_ID"], env["R2_ACCESS_KEY_ID"], env["R2_SECRET_ACCESS_KEY"])
    storage = R2Storage(*keys, output_bucket)
    source = storage if source_bucket == output_bucket else R2Storage(*keys, source_bucket)
    drain(rpc, storage, source=source, serves=env.get("READING_STORAGE") or None)
    return 0


if __name__ == "__main__":
    sys.exit(main())
