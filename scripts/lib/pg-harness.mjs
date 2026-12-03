// Isolated PostgreSQL for SQL integration tests. Starts a throwaway local cluster (unix socket only, no network, no
// Supabase, no production access), runs psql against it and removes everything afterwards.
// If PostgreSQL server binaries are not installed, `startCluster()` returns null and the caller must report the SQL
// suite as SKIPPED (not passed).
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync, chmodSync } from 'node:fs';
import { join } from 'node:path';

function findBinDir() {
  const base = '/usr/lib/postgresql';
  if (!existsSync(base)) return null;
  const versions = readdirSync(base).sort((a, b) => Number(b) - Number(a));
  for (const version of versions) {
    const dir = join(base, version, 'bin');
    if (existsSync(join(dir, 'initdb')) && existsSync(join(dir, 'pg_ctl'))) return dir;
  }
  return null;
}

export function startCluster() {
  const bin = findBinDir();
  if (!bin || !existsSync('/usr/bin/psql')) return null;
  const isRoot = typeof process.getuid === 'function' && process.getuid() === 0;
  const asServerUser = (command, args, options = {}) =>
    isRoot
      ? spawnSync('runuser', ['-u', 'postgres', '--', command, ...args], { encoding: 'utf8', ...options })
      : spawnSync(command, args, { encoding: 'utf8', ...options });
  const dir = mkdtempSync('/tmp/analytics-retention-pg-');
  chmodSync(dir, 0o755);
  if (isRoot) spawnSync('chown', ['-R', 'postgres', dir]);
  const data = join(dir, 'data');
  const port = String(20000 + Math.floor(Math.random() * 20000));
  const init = asServerUser(join(bin, 'initdb'), ['-D', data, '-A', 'trust', '-U', 'postgres', '--no-sync']);
  if (init.status !== 0) {
    rmSync(dir, { recursive: true, force: true });
    throw new Error(`initdb failed: ${init.stderr}`);
  }
  const start = asServerUser(join(bin, 'pg_ctl'), [
    '-D', data, '-o', `-p ${port} -c listen_addresses='' -k ${dir} -c fsync=off -c synchronous_commit=off`,
    '-l', join(dir, 'pg.log'), '-w', 'start',
  ]);
  if (start.status !== 0) {
    rmSync(dir, { recursive: true, force: true });
    throw new Error(`pg_ctl start failed: ${start.stderr}`);
  }
  const env = { ...process.env, PGHOST: dir, PGPORT: port, PGUSER: 'postgres' };

  function psql(database, script, extra = []) {
    return spawnSync('psql', ['-X', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1', '-d', database, ...extra], {
      input: script,
      encoding: 'utf8',
      env,
    });
  }

  const cluster = {
    version: spawnSync(join(bin, 'postgres'), ['--version'], { encoding: 'utf8' }).stdout.trim(),
    createDatabase(name, template) {
      const result = psql('postgres', `create database ${name}${template ? ` template ${template}` : ''};`);
      if (result.status !== 0) throw new Error(result.stderr);
    },
    dropDatabase(name) {
      psql('postgres', `drop database if exists ${name} with (force);`);
    },
    /** Run a file or text as the superuser; throws with the server message on failure. */
    run(database, text) {
      const result = psql(database, text);
      if (result.status !== 0) throw new Error(result.stderr.trim());
      return result.stdout;
    },
    /** Like run() but returns the failure instead of throwing. */
    tryRun(database, text) {
      const result = psql(database, `\\set VERBOSITY verbose\n${text}`);
      return { ok: result.status === 0, out: result.stdout, err: result.stderr };
    },
    /**
     * Execute `sql` as an API role. Returns { rows } for a single SELECT/WITH, or { error: { code, message } }.
     * Each call is its own transaction with the request JWT claims set (exactly what PostgREST does).
     */
    as(database, who, sql) {
      const claims = who && who.sub ? JSON.stringify({ sub: who.sub, role: who.role ?? 'authenticated', aal: who.aal ?? 'aal1' }) : '{}';
      const role = who ? who.role ?? 'authenticated' : 'anon';
      const wrapped = `\\set VERBOSITY verbose
begin;
set local role ${role};
select set_config('request.jwt.claims', '${claims.replace(/'/g, "''")}', true);
select coalesce(jsonb_agg(to_jsonb(t)), '[]'::jsonb) from (${sql.replace(/;\s*$/, '')}) t;
commit;`;
      const result = psql(database, wrapped);
      return parse(result);
    },
    /** Statement(s) without a result set (INSERT/UPDATE/DELETE/DO) as an API role. */
    asExec(database, who, sql) {
      const claims = who && who.sub ? JSON.stringify({ sub: who.sub, role: who.role ?? 'authenticated', aal: who.aal ?? 'aal1' }) : '{}';
      const role = who ? who.role ?? 'authenticated' : 'anon';
      const wrapped = `\\set VERBOSITY verbose
begin;
set local role ${role};
select set_config('request.jwt.claims', '${claims.replace(/'/g, "''")}', true);
${sql}
commit;`;
      const result = psql(database, wrapped);
      return parse(result, true);
    },
    stop() {
      asServerUser(join(bin, 'pg_ctl'), ['-D', data, '-m', 'immediate', '-w', 'stop']);
      rmSync(dir, { recursive: true, force: true });
    },
  };

  function parse(result, noRows = false) {
    if (result.status !== 0) {
      const match = /ERROR:\s+([0-9A-Z]{5}):\s+(.*)/.exec(result.stderr);
      return { error: { code: match ? match[1] : 'XX000', message: match ? match[2].trim() : result.stderr.trim() } };
    }
    if (noRows) return { rows: [] };
    const lines = result.stdout.split('\n').filter((line) => line.trim().startsWith('['));
    return { rows: lines.length ? JSON.parse(lines[lines.length - 1]) : [] };
  }

  writeFileSync(join(dir, 'READY'), 'ok');
  return cluster;
}
