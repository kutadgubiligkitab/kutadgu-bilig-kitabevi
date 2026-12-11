"""LOCAL ONLY: runs retention.py against a local PostgREST and a directory standing in for the private bucket.
    python3 local_retention.py POSTGREST_URL BUCKET_DIR TOKEN [retention.py arguments]
"""
import os, sys
import retention, runner
from local_runner import FsStorage

if __name__ == "__main__":
    url, bucket, token = sys.argv[1:4]
    rpc = runner.Rpc(url, "local", token, rpc_path="/rpc/", send_auth=False)
    sys.exit(retention.main(sys.argv[4:], rpc, FsStorage(os.path.abspath(bucket))))
