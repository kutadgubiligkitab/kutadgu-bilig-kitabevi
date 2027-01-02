#!/usr/bin/env python3
"""Read-only: lists the reading covers still waiting in storage (the reading-pending/ folder of the covers bucket).

Run it before the Worker is rolled back to a version from before pull request 652 (see the Stage 205 rollback file).
Needs R2_ACCOUNT_ID, R2_ACCESS_KEY_ID and R2_SECRET_ACCESS_KEY (a read-only key for the covers bucket is enough) and boto3.
Exit code: 0 when nothing is waiting, 1 when something is, 2 when it could not be checked.
Without a key: open the bucket in the Cloudflare dashboard; no "reading-pending" folder means nothing is waiting.
"""
import os
import sys

BUCKET = os.environ.get("R2_COVERS_BUCKET", "").strip() or "kutadgu-covers-preview"
PREFIX = "reading-pending/"


def waiting(client, bucket=BUCKET):
    keys = []
    for page in client.get_paginator("list_objects_v2").paginate(Bucket=bucket, Prefix=PREFIX):
        keys.extend(o["Key"] for o in page.get("Contents", []))
    return keys


def main():
    env = {k: v.strip() for k, v in os.environ.items()}
    missing = [k for k in ("R2_ACCOUNT_ID", "R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY") if not env.get(k)]
    if missing:
        print("not checked: set " + ", ".join(missing))
        return 2
    try:
        import boto3
        client = boto3.client("s3", endpoint_url="https://%s.r2.cloudflarestorage.com" % env["R2_ACCOUNT_ID"],
                              aws_access_key_id=env["R2_ACCESS_KEY_ID"], aws_secret_access_key=env["R2_SECRET_ACCESS_KEY"], region_name="auto")
        keys = waiting(client)
    except Exception as error:  # noqa: BLE001
        print("not checked: " + type(error).__name__)
        return 2
    for key in keys:
        print(key)
    print("%d waiting" % len(keys))
    return 1 if keys else 0


if __name__ == "__main__":
    sys.exit(main())
