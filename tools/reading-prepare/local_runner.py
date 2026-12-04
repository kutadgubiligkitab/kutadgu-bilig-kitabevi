"""LOCAL ONLY: runs the real job loop against a local PostgREST and a directory standing in for the private bucket.
    python3 local_runner.py POSTGREST_URL BUCKET_DIR TOKEN
"""
import os, shutil, sys
import runner


class FsStorage:
    def __init__(self, root):
        self.root = root

    def _p(self, key):
        p = os.path.join(self.root, key)
        assert p.startswith(self.root + os.sep)
        return p

    def download(self, key, path):
        shutil.copyfile(self._p(key), path)

    def upload(self, key, path, content_type):
        os.makedirs(os.path.dirname(self._p(key)), exist_ok=True)
        shutil.copyfile(path, self._p(key))

    def size(self, key):
        p = self._p(key)
        return os.path.getsize(p) if os.path.exists(p) else None

    def delete(self, key):
        try:
            os.remove(self._p(key))
        except FileNotFoundError:
            pass

    def list(self, prefix):
        import datetime
        base = self._p(prefix.rstrip("/")) if prefix.rstrip("/") else self.root
        for d, _, files in os.walk(base):
            for f in files:
                full = os.path.join(d, f)
                st = os.stat(full)
                yield os.path.relpath(full, self.root), st.st_size, datetime.datetime.fromtimestamp(st.st_mtime, datetime.timezone.utc).isoformat()


if __name__ == "__main__":
    url, bucket, token = sys.argv[1:4]
    rpc = runner.Rpc(url, "local", token, rpc_path="/rpc/", send_auth=False)
    st = FsStorage(os.path.abspath(bucket))
    n = 0
    while runner.run_once(rpc, st) != "idle":
        n += 1
        if n >= 3:
            break
