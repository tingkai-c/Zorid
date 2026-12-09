import assert from "node:assert/strict";
import { closeSync, openSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const repo = fileURLToPath(new URL("../", import.meta.url));
const temp = await mkdtemp(join(tmpdir(), "zorid-restore-"));
const pg = (tool: string) => process.env.ZORID_PG_BIN ? join(process.env.ZORID_PG_BIN, tool) : tool;
const weed = process.env.ZORID_WEED_BINARY || "weed";
const server = join(temp, "zoridd");
const bucket = "zorid-restore";
const accessKey = "test-restore-access";
const secretKey = "test-restore-secret";
const environment = { ...process.env };
const original = join(temp, "original");
const restored = join(temp, "restored");
const backup = join(temp, "backup");
const dump = join(backup, "database.dump");
const children = new Set<ReturnType<typeof Bun.spawn>>();

function sync(args: string[], env = environment, quiet = false) {
  const result = Bun.spawnSync(args, { cwd: repo, env, stdout: "pipe", stderr: "pipe" });
  if (!result.success) throw Error(`${args[0]} exited ${result.exitCode}\n${result.stderr.toString()}`);
  const output = result.stdout.toString();
  if (!quiet && output.trim()) console.log(output.trim());
  return output;
}

function start(name: string, args: string[], env = environment) {
  const log = join(temp, `${name}.log`);
  const fd = openSync(log, "w");
  try {
    const child = Bun.spawn(args, { cwd: repo, env, stdout: fd, stderr: fd });
    children.add(child);
    return { child, log };
  } finally {
    closeSync(fd);
  }
}

async function stop(child: ReturnType<typeof Bun.spawn>) {
  child.kill("SIGTERM");
  const force = setTimeout(() => child.kill("SIGKILL"), 4_000);
  try { await child.exited; } finally { clearTimeout(force); children.delete(child); }
}

async function reservePorts(count: number) {
  const sockets = Array.from({ length: count }, () => createServer());
  try {
    return await Promise.all(sockets.map(socket => new Promise<number>((resolve, reject) => {
      socket.once("error", reject);
      socket.listen(0, "127.0.0.1", () => {
        const address = socket.address();
        assert.ok(address && typeof address !== "string");
        resolve(address.port);
      });
    })));
  } finally {
    await Promise.all(sockets.map(socket => new Promise(resolve => socket.close(resolve))));
  }
}

async function until(service: ReturnType<typeof start>, ready: () => boolean | Promise<boolean>) {
  const deadline = Date.now() + 15_000;
  while (service.child.exitCode === null && Date.now() < deadline) {
    if (await ready()) return;
    await Bun.sleep(100);
  }
  throw Error(`Fixture failed to start\n${await readFile(service.log, "utf8")}`);
}

async function reachable(url: string, requireSuccess = false) {
  try {
    const result = await fetch(url, { signal: AbortSignal.timeout(500) });
    return !requireSuccess || result.ok;
  } catch { return false; }
}

const [databasePort, apiPort, webPort, s3Port, masterPort, filerPort, volumePort, adminPort,
  s3Grpc, masterGrpc, filerGrpc, volumeGrpc, adminGrpc] = await reservePorts(13);
const address = (port: number) => `127.0.0.1:${port}`;
const api = `http://${address(apiPort)}`;
const web = `http://${address(webPort)}`;
const endpoint = `http://${address(s3Port)}`;
const originals = new Bun.S3Client({ endpoint, bucket, accessKeyId: accessKey, secretAccessKey: secretKey, region: "us-east-1" });

Object.assign(environment, {
  ZORID_ADDR: address(apiPort), ZORID_API_ORIGIN: api, ZORID_API_URL: api, ZORID_WEB_URL: web,
  ZORID_CLI: join(temp, "zorid"), ZORID_WORKSPACE: "restore-main", ZORID_OTHER_WORKSPACE: "restore-private",
  ZORID_S3_ENDPOINT: endpoint, ZORID_S3_BUCKET: bucket, ZORID_S3_REGION: "us-east-1",
  ZORID_S3_ACCESS_KEY_ID: accessKey, ZORID_S3_SECRET_ACCESS_KEY: secretKey,
  ZORID_SEARCH_WORKER: "off",
  ZORID_DOCUMENT_HELPER: join(repo, "cli/document.ts"),
  ZORID_RESTORE_FIXTURE: join(temp, "expected.json"),
});

async function storage(directory: string) {
  await mkdir(join(directory, "storage"));
  const service = start(`${directory === original ? "original" : "restored"}-storage`, [weed, "mini",
    `-dir=${join(directory, "storage")}`, "-ip=127.0.0.1", "-ip.bind=127.0.0.1", `-s3.port=${s3Port}`,
    `-master.port=${masterPort}`, `-filer.port=${filerPort}`, `-volume.port=${volumePort}`, `-admin.port=${adminPort}`,
    `-s3.port.grpc=${s3Grpc}`, `-master.port.grpc=${masterGrpc}`, `-filer.port.grpc=${filerGrpc}`,
    `-volume.port.grpc=${volumeGrpc}`, `-admin.port.grpc=${adminGrpc}`,
    "-admin.port.legacy=0", "-s3.port.iceberg=0", "-s3.port.lance=0", "-mq.broker=false", "-vector=false",
    "-webdav=false", "-master.telemetry=false", `-bucket=${bucket}`], {
    ...environment, AWS_ACCESS_KEY_ID: accessKey, AWS_SECRET_ACCESS_KEY: secretKey,
  });
  await until(service, async () => {
    if (!await reachable(`${endpoint}/readyz`, true)) return false;
    try {
      await originals.list({ maxKeys: 1 });
      return true;
    } catch { return false; }
  });
  return service.child;
}

async function database(directory: string) {
  await mkdir(directory);
  const dsn = `postgres://zorid@/postgres?host=${encodeURIComponent(directory)}&port=${databasePort}&sslmode=disable`;
  environment.ZORID_DATABASE_URL = dsn;
  sync([pg("initdb"), "-D", join(directory, "postgres"), "--username=zorid", "--auth=trust", "--locale=C", "--encoding=UTF8"], environment, true);
  const service = start(`${directory === original ? "original" : "restored"}-postgres`, [pg("postgres"),
    "-D", join(directory, "postgres"), "-k", directory, "-p", String(databasePort), "-h", "", "-c", "shared_buffers=16MB"]);
  await until(service, () => Bun.spawnSync([pg("pg_isready"), "-d", dsn], { stdout: "ignore", stderr: "ignore" }).success);
  return { process: service.child, dsn };
}

async function backend(name: string) {
  const service = start(name, [server, "serve"]);
  await until(service, () => reachable(api));
  return service.child;
}

function token(workspace: string, actor: string, role: string, kind: string) {
  return JSON.parse(sync([server, "provision", "-workspace", workspace, "-actor", actor,
    "-kind", kind, "-role", role], environment, true)).token as string;
}

async function archiveOriginals() {
  const keys: string[] = [];
  let continuationToken: string | undefined;
  do {
    const result = await originals.list({ continuationToken });
    for (const entry of result.contents ?? []) {
      await Bun.write(join(backup, `${keys.length}.blob`), await originals.file(entry.key).arrayBuffer());
      keys.push(entry.key);
    }
    continuationToken = result.nextContinuationToken;
  } while (continuationToken);
  assert.ok(keys.length >= 2, "Backup must contain both independently uploaded PDFs");
  await Bun.write(join(backup, "originals.json"), JSON.stringify(keys));
}

async function restoreOriginals() {
  const empty = await originals.list();
  assert.equal(empty.contents?.length ?? 0, 0, "Restore bucket must start empty");
  const keys: string[] = await Bun.file(join(backup, "originals.json")).json();
  for (const [i, key] of keys.entries()) await originals.write(key, Bun.file(join(backup, `${i}.blob`)));
}

function scenario(phase: string) {
  sync(["bun", "run", "--cwd", "e2e", "search-restore.ts", phase]);
}

function indexCount(dsn: string) {
  return Number(sync([pg("psql"), "-XAt", "-v", "ON_ERROR_STOP=1", dsn,
    "-c", "SELECT count(*) FROM search_sources"], environment, true).trim());
}

try {
  console.log(`Restore fixture: ${temp}`);
  const embedding = (process.env.ZORID_EMBEDDING_URL || "http://127.0.0.1:8274").replace(/\/+$/, "");
  assert.ok(await reachable(`${embedding}/health`, true), "Start the Zorid embedding service before running restore acceptance");
  sync(["go", "build", "-o", server, "./backend"]);
  sync(["go", "build", "-o", environment.ZORID_CLI!, "./cli"]);
  sync(["bun", "run", "--cwd", "web", "--bun", "vite", "build", "--outDir", join(temp, "web")], environment, true);
  const ui = start("web", ["bun", "run", "--cwd", "web", "--bun", "vite", "preview", "--host", "127.0.0.1",
    "--port", String(webPort), "--strictPort", "--outDir", join(temp, "web")]);
  await until(ui, () => reachable(web, true));
  const sourceDB = await database(original);
  const sourceStorage = await storage(original);
  sync([server, "migrate"]);
  environment.ZORID_USER_TOKEN = token(environment.ZORID_WORKSPACE!, "reader", "reader", "user");
  environment.ZORID_AGENT_TOKEN = token(environment.ZORID_WORKSPACE!, "writer", "writer", "agent");
  environment.ZORID_OTHER_WORKSPACE_TOKEN = token(environment.ZORID_OTHER_WORKSPACE!, "owner", "writer", "agent");
  const sourceAPI = await backend("original-api");
  const sourceWorker = start("original-indexer", [server, "search-worker"]);
  scenario("seed");
  await Promise.all([stop(sourceAPI), stop(sourceWorker.child)]);
  assert.ok(indexCount(sourceDB.dsn) > 0, "Source archive must contain a populated search index");
  await mkdir(backup);
  sync([pg("pg_dump"), "-Fc", "--file", dump, "--dbname", sourceDB.dsn]);
  await archiveOriginals();
  await Promise.all([stop(sourceDB.process), stop(sourceStorage)]);

  const targetDB = await database(restored);
  await storage(restored);
  sync([pg("pg_restore"), "--exit-on-error", "--dbname", targetDB.dsn, dump]);
  await restoreOriginals();
  sync([pg("psql"), "-XAt", "-v", "ON_ERROR_STOP=1", targetDB.dsn,
    "-c", "TRUNCATE search_sources, search_passages, search_embedding_cache"]);
  assert.equal(indexCount(targetDB.dsn), 0, "Rebuild must start with an empty derived index");
  sync([server, "search-rebuild"]);
  await backend("restored-api");
  start("restored-indexer", [server, "search-worker"]);
  scenario("verify");
} finally {
  await Promise.all([...children].map(stop));
  if (process.env.ZORID_KEEP_RESTORE_FIXTURE !== "1") await rm(temp, { recursive: true, force: true });
}
