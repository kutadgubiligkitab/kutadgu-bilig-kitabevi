"""One-time removal of the stored files of the two public reading editions deleted by STAGE165 (bk-457 and dg-e52331f985).

The admin button queues and removes files for preview editions; these two were removed by a migration, so their files are removed
here. The prefixes are fixed below, so nothing else can be deleted. Without APPLY=true it only counts. Output is counts only (the
repository is public). Exit code 1 if anything under the two editions' prefixes is left after an apply.
"""
import os
import sys

# edition key -> (edition id, version id)
DELETE = {
    "bk-457": ("9bae9c76-bfb3-48f6-8aa5-cdc77aaf4421", "bbd2be8d-2cd0-48a3-9dcb-9a3f13ca2617"),
    "dg-e52331f985": ("9a24c3c7-7346-4a7c-bb4d-70cbe1faf658", "b896bc98-1861-4726-8665-845e3f840ebd"),
}
# the two preview editions are deleted with the admin button, which removes their files; here they are only counted
COUNT_ONLY = {
    "bk-475": ("a8f592ca-e587-4926-99eb-21b220a33b68", "ca358683-479e-493f-b249-e80eca874025"),
    "bk-714": ("b12497e5-b845-45e8-adfd-67fcdaae9b41", "32d7e567-aff6-4e5b-8db7-810de60e7110"),
}


def prefixes(edition_id, version_id):
    return ["reading-pages/%s/" % version_id, "reading-source/%s/" % edition_id]


def list_keys(s3, bucket, prefix):
    keys, token = [], None
    while True:
        args = {"Bucket": bucket, "Prefix": prefix}
        if token:
            args["ContinuationToken"] = token
        page = s3.list_objects_v2(**args)
        keys += [o["Key"] for o in page.get("Contents", [])]
        if not page.get("IsTruncated"):
            return keys
        token = page["NextContinuationToken"]


def abort_uploads(s3, bucket, prefix, apply):
    uploads = s3.list_multipart_uploads(Bucket=bucket, Prefix=prefix).get("Uploads", [])
    if apply:
        for u in uploads:
            s3.abort_multipart_upload(Bucket=bucket, Key=u["Key"], UploadId=u["UploadId"])
    return len(uploads)


def run(s3, buckets, apply, log=print):
    left = 0
    for number, bucket in enumerate(buckets, 1):
        for key, ids in DELETE.items():
            for prefix in prefixes(*ids):
                kind = prefix.split("/")[0]
                found = list_keys(s3, bucket, prefix)
                unfinished = abort_uploads(s3, bucket, prefix, apply)
                if apply:
                    for start in range(0, len(found), 1000):
                        s3.delete_objects(Bucket=bucket, Delete={"Objects": [{"Key": k} for k in found[start:start + 1000]], "Quiet": True})
                    remaining = len(list_keys(s3, bucket, prefix))
                    left += remaining
                    log("bucket %d, %s, %s: %d found, %d unfinished uploads, %d left" % (number, key, kind, len(found), unfinished, remaining))
                else:
                    log("bucket %d, %s, %s: %d found, %d unfinished uploads (dry run)" % (number, key, kind, len(found), unfinished))
        mine = [p for ids in DELETE.values() for p in prefixes(*ids)]
        known = {key: sum(len(list_keys(s3, bucket, p)) for p in prefixes(*ids)) for key, ids in COUNT_ONLY.items()}
        everything = [k for k in list_keys(s3, bucket, "") if not k.startswith(tuple(mine))]
        counted = [p for ids in COUNT_ONLY.values() for p in prefixes(*ids)]
        folders = {}
        for k in everything:
            if not k.startswith(tuple(counted)):
                folder = k.split("/")[0] if "/" in k else "(top level)"
                folders[folder] = folders.get(folder, 0) + 1
        log("bucket %d, preview editions still stored: %s" % (number, ", ".join("%s %d" % kv for kv in known.items())))
        log("bucket %d, objects belonging to none of the four: %s" % (number, ", ".join("%s %d" % kv for kv in sorted(folders.items())) or "none"))
    return left


def main():
    env = {k: v.strip() for k, v in os.environ.items()}
    names = [env.get("READING_OUTPUT_BUCKET"), env.get("READING_SOURCE_BUCKET")]
    required = ["R2_ACCOUNT_ID", "R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY"]
    if not all(env.get(n) for n in required) or not all(names):
        print("missing storage settings", file=sys.stderr)
        return 2
    import boto3
    s3 = boto3.client("s3", endpoint_url="https://%s.r2.cloudflarestorage.com" % env["R2_ACCOUNT_ID"], aws_access_key_id=env["R2_ACCESS_KEY_ID"],
                      aws_secret_access_key=env["R2_SECRET_ACCESS_KEY"], region_name="auto")
    buckets = list(dict.fromkeys(names))
    return 1 if run(s3, buckets, env.get("APPLY") == "true") else 0


if __name__ == "__main__":
    sys.exit(main())
