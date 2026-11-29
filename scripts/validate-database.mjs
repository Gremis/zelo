import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { fileURLToPath } from "node:url";
import { baseArgument, checkMigrations } from "./check-migrations.mjs";

const root = resolve(import.meta.dirname, "..");
const manifest = join(root, "supabase/.temp/migration-validation.json");
const cli = join(root, "node_modules/.bin/supabase");
const label = "dev.zelo.validation";
const binding = "com.docker.network.bridge.host_binding_ipv4";
const controller = new AbortController();
let stopping = false;

export function localEnvironment(input = process.env) {
  return {
    ...Object.fromEntries(
      Object.entries(input).filter(
        ([key]) =>
          !/^(SUPABASE_|NEXT_PUBLIC_|PG|DATABASE_URL$|VERCEL_|GROQ_|GEMINI_|IA_)/.test(
            key,
          ),
      ),
    ),
    SUPABASE_TELEMETRY_DISABLED: "1",
  };
}

export function verifyBindings(containers, project, network) {
  for (const container of containers) {
    if (
      container.Config?.Labels?.["com.supabase.cli.project"] !== project ||
      !container.NetworkSettings?.Networks?.[network]
    )
      throw new Error(
        "Disposable database container ownership could not be verified.",
      );
    const ports = Object.values(container.HostConfig?.PortBindings ?? {})
      .flat()
      .filter(Boolean);
    const published = Object.values(container.NetworkSettings?.Ports ?? {})
      .flat()
      .filter(Boolean);
    if (
      ports.some(({ HostIp }) => !["", "127.0.0.1", "::1"].includes(HostIp)) ||
      published.some(({ HostIp }) => !["127.0.0.1", "::1"].includes(HostIp))
    )
      throw new Error(
        "Disposable database published a non-loopback port. Check Docker localhost defaults.",
      );
  }
}

export function requireLocalDockerHost(host) {
  if (typeof host !== "string" || !host.startsWith("unix:///"))
    throw new Error(
      "Database validation requires a local Docker Unix socket; remote Docker contexts are not supported.",
    );
}

async function verifyDockerEndpoint() {
  const host =
    process.env.DOCKER_HOST ||
    JSON.parse(
      await docker(
        ["context", "inspect", "--format", "{{json .Endpoints.docker.Host}}"],
        { quiet: true, signal: null },
      ),
    );
  requireLocalDockerHost(host);
}

function safeOutput(value) {
  return stripVTControlCharacters(String(value))
    .replace(/postgres(?:ql)?:\/\/[^\s"']+/gi, "[LOCAL_DATABASE_URL]")
    .replace(
      /\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g,
      "[LOCAL_TOKEN]",
    )
    .replace(/\bsb_(?:secret|publishable)_[A-Za-z0-9_-]+\b/g, "[LOCAL_KEY]")
    .split("\n")
    .filter(
      (line) =>
        !/\b(?:password|secret|token|anon.?key|service.?role|publishable.?key)\s*[:=]/i.test(
          line,
        ),
    )
    .join("\n")
    .replace(/::/g, ": :");
}

function execute(
  command,
  args,
  workdir,
  { quiet = false, signal = controller.signal } = {},
) {
  return new Promise((accept, reject) => {
    if (signal?.aborted) {
      reject(new Error("Database validation was interrupted."));
      return;
    }
    const child = spawn(command, args, {
      cwd: workdir,
      env: localEnvironment(),
      stdio: ["ignore", "pipe", "pipe"],
      detached: process.platform !== "win32",
    });
    let output = "";
    const capture = (chunk) => {
      output = (output + chunk.toString()).slice(-2_000_000);
    };
    child.stdout.on("data", capture);
    child.stderr.on("data", capture);
    const terminate = () => {
      try {
        process.kill(
          process.platform === "win32" ? child.pid : -child.pid,
          "SIGTERM",
        );
      } catch {
        return;
      }
    };
    const timeout = setTimeout(terminate, 300_000);
    signal?.addEventListener("abort", terminate, { once: true });
    child.on("error", () =>
      reject(
        new Error(
          `Could not execute ${command === "docker" ? "Docker" : "Supabase CLI"}.`,
        ),
      ),
    );
    child.on("close", (code) => {
      clearTimeout(timeout);
      signal?.removeEventListener("abort", terminate);
      if (code !== 0 || signal?.aborted) {
        if (!quiet && output.trim()) process.stderr.write(safeOutput(output));
        reject(
          new Error(
            `${command === "docker" ? "Docker" : "Supabase CLI"} command failed: ${args.slice(0, 2).join(" ")}.`,
          ),
        );
      } else accept(output);
    });
  });
}

function docker(args, options) {
  return execute("docker", args, root, options);
}
function supabase(args, state, options) {
  return execute(
    cli,
    [...args, "--workdir", state.workdir],
    state.workdir,
    options,
  );
}

function readState() {
  if (!existsSync(manifest)) return null;
  const state = JSON.parse(readFileSync(manifest, "utf8"));
  if (
    typeof state.started !== "boolean" ||
    !/^zelo-validation-[a-f0-9]{12}$/.test(state.project) ||
    state.network !== `${state.project}-loopback` ||
    dirname(state.workdir) !== tmpdir() ||
    !/^zelo-migrations-[a-zA-Z0-9]+$/.test(state.workdir.split(/[\\/]/).at(-1))
  )
    throw new Error(
      "Unrecognized validation manifest; no resources were changed.",
    );
  return state;
}

export async function cleanupValidation() {
  const state = readState();
  if (!state) return;
  await verifyDockerEndpoint();
  const ids = (
    await docker(
      [
        "ps",
        "-aq",
        "--filter",
        `label=com.supabase.cli.project=${state.project}`,
      ],
      { signal: null },
    )
  )
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (ids.length) {
    const containers = JSON.parse(
      await docker(["inspect", ...ids], { signal: null }),
    );
    if (
      containers.some(
        (item) =>
          item.Config?.Labels?.["com.supabase.cli.project"] !== state.project,
      )
    )
      throw new Error(
        "Refusing to clean containers with unexpected ownership.",
      );
  }
  if (state.started) {
    await supabase(["stop", "--no-backup"], state, {
      quiet: true,
      signal: null,
    });
  } else if (ids.length) {
    throw new Error(
      "Unexpected containers exist for a validation that never started; no containers were stopped.",
    );
  }
  const networks = (
    await docker(
      [
        "network",
        "ls",
        "--filter",
        `name=^${state.network}$`,
        "--format",
        "{{.ID}}",
      ],
      { signal: null },
    )
  ).trim();
  if (networks) {
    const [network] = JSON.parse(
      await docker(["network", "inspect", state.network], { signal: null }),
    );
    if (network.Labels?.[label] !== state.project)
      throw new Error("Refusing to remove an unrecognized Docker network.");
    await docker(["network", "rm", state.network], { signal: null });
  }
  rmSync(state.workdir, { recursive: true, force: true });
  rmSync(manifest);
  console.log("Disposable database resources removed.");
}

async function unusedPort() {
  return new Promise((accept, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const port = server.address().port;
      server.close((error) => (error ? reject(error) : accept(port)));
    });
  });
}

function replaceMigrations(state, migrations) {
  const directory = join(state.workdir, "supabase/migrations");
  rmSync(directory, { recursive: true, force: true });
  mkdirSync(directory, { recursive: true });
  for (const [name, sql] of migrations)
    writeFileSync(join(directory, name), sql);
}

function configuration(project, ports, major) {
  return `project_id = "${project}"
[api]
enabled = false
port = ${ports[0]}
[db]
port = ${ports[1]}
shadow_port = ${ports[2]}
major_version = ${major}
health_timeout = "2m"
[db.pooler]
enabled = false
[db.migrations]
enabled = true
schema_paths = []
[db.seed]
enabled = false
[realtime]
enabled = false
[studio]
enabled = false
[local_smtp]
enabled = false
[storage]
enabled = true
[auth]
enabled = true
[edge_runtime]
enabled = false
[analytics]
enabled = false
[experimental.pgdelta]
enabled = false
`;
}

async function validate(reference) {
  if (Number(process.versions.node.split(".")[0]) !== 24)
    throw new Error("Use the Node.js 24 version recorded in .nvmrc.");
  const plan = checkMigrations(root, reference);
  console.log(
    `Migration history validated: ${plan.names.length} files, ${plan.added.length} new.`,
  );
  if (existsSync(manifest))
    throw new Error(
      "Another validation exists. Finish it or run npm run db:validate:cleanup.",
    );
  const expectedVersion = JSON.parse(
    readFileSync(join(root, "package.json"), "utf8"),
  ).devDependencies.supabase;
  const version = await execute(cli, ["--version"], tmpdir(), { quiet: true });
  if (!version.split(/\r?\n/).some((line) => line.trim() === expectedVersion))
    throw new Error(
      "The installed Supabase CLI differs from the exact project version. Run npm ci.",
    );
  await verifyDockerEndpoint();
  await docker(["ps", "--format", "{{.Names}}"], { quiet: true });
  const project = `zelo-validation-${randomUUID().replaceAll("-", "").slice(0, 12)}`;
  const network = `${project}-loopback`;
  const existing = (
    await docker([
      "ps",
      "-aq",
      "--filter",
      `label=com.supabase.cli.project=${project}`,
    ])
  ).trim();
  const existingNetwork = (
    await docker([
      "network",
      "ls",
      "--filter",
      `name=^${network}$`,
      "--format",
      "{{.ID}}",
    ])
  ).trim();
  const existingVolumes = (
    await docker([
      "volume",
      "ls",
      "--filter",
      `label=com.supabase.cli.project=${project}`,
      "--format",
      "{{.Name}}",
    ])
  ).trim();
  if (existing || existingNetwork || existingVolumes)
    throw new Error(
      "Disposable project identifier is already in use; no resources were changed.",
    );
  const state = {
    project,
    network,
    started: false,
    workdir: mkdtempSync(join(tmpdir(), "zelo-migrations-")),
  };
  mkdirSync(dirname(manifest), { recursive: true });
  try {
    writeFileSync(manifest, JSON.stringify(state), { flag: "wx", mode: 0o600 });
  } catch (error) {
    rmSync(state.workdir, { recursive: true, force: true });
    throw error;
  }
  try {
    await docker([
      "network",
      "create",
      "--driver",
      "bridge",
      "--label",
      `${label}=${state.project}`,
      "--opt",
      `${binding}=127.0.0.1`,
      state.network,
    ]);
    const ports = new Set();
    while (ports.size < 3) ports.add(await unusedPort());
    const major = readFileSync(
      join(root, "supabase/config.toml"),
      "utf8",
    ).match(/^major_version\s*=\s*(\d+)$/m)?.[1];
    if (!major) throw new Error("Project PostgreSQL major version is missing.");
    mkdirSync(join(state.workdir, "supabase"));
    writeFileSync(
      join(state.workdir, "supabase/config.toml"),
      configuration(state.project, [...ports], major),
    );
    const tests = join(state.workdir, "supabase/tests/database");
    mkdirSync(tests, { recursive: true });
    for (const name of readdirSync(join(root, "supabase/tests/database")))
      if (name.endsWith(".sql"))
        copyFileSync(
          join(root, "supabase/tests/database", name),
          join(tests, name),
        );
    replaceMigrations(state, plan.baseline);
    console.log(
      "Starting an isolated Supabase database with destination-branch migrations.",
    );
    state.started = true;
    writeFileSync(manifest, JSON.stringify(state), { mode: 0o600 });
    await supabase(
      [
        "start",
        "--network-id",
        state.network,
        "--exclude",
        "gotrue,realtime,storage-api,imgproxy,kong,mailpit,postgrest,postgres-meta,studio,edge-runtime,logflare,vector,supavisor",
      ],
      state,
    );
    const ids = (
      await docker([
        "ps",
        "-aq",
        "--filter",
        `label=com.supabase.cli.project=${state.project}`,
      ])
    )
      .trim()
      .split(/\s+/)
      .filter(Boolean);
    if (!ids.length)
      throw new Error("Disposable database container is missing.");
    verifyBindings(
      JSON.parse(await docker(["inspect", ...ids])),
      state.project,
      state.network,
    );
    const database = `supabase_db_${state.project}`;
    const sql = async (path) => {
      const target = `/tmp/${path.split("/").at(-1)}`;
      await docker(["cp", join(root, path), `${database}:${target}`]);
      await docker([
        "exec",
        database,
        "psql",
        "-X",
        "-q",
        "-v",
        "ON_ERROR_STOP=1",
        "-U",
        "postgres",
        "-d",
        "postgres",
        "-f",
        target,
      ]);
    };
    if (plan.baseline.size)
      await sql("tests/db/migrations/upgrade-fixture.sql");
    replaceMigrations(
      state,
      new Map(
        plan.names.map((name) => [
          name,
          readFileSync(join(root, "supabase/migrations", name), "utf8"),
        ]),
      ),
    );
    console.log(
      "Validating upgrade from the destination branch with synthetic data.",
    );
    await supabase(["migration", "up", "--local"], state);
    if (plan.baseline.size) await sql("tests/db/migrations/upgrade-check.sql");
    process.stdout.write(
      safeOutput(
        await supabase(
          [
            "test",
            "db",
            "--local",
            "--network-id",
            state.network,
            "supabase/tests/database",
          ],
          state,
        ),
      ),
    );
    console.log("Validating a fresh installation and SQL tests.");
    await supabase(
      ["db", "reset", "--local", "--network-id", state.network],
      state,
    );
    verifyBindings(
      JSON.parse(await docker(["inspect", database])),
      state.project,
      state.network,
    );
    process.stdout.write(
      safeOutput(
        await supabase(
          [
            "test",
            "db",
            "--local",
            "--network-id",
            state.network,
            "supabase/tests/database",
          ],
          state,
        ),
      ),
    );
    console.log(
      "Database validation passed: upgrade, data preservation, fresh installation and SQL tests.",
    );
  } finally {
    await cleanupValidation();
  }
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const cancel = () => {
    if (!stopping) {
      stopping = true;
      controller.abort();
    }
  };
  process.once("SIGINT", cancel);
  process.once("SIGTERM", cancel);
  try {
    if (process.argv[2] === "--cleanup" && process.argv.length === 3)
      await cleanupValidation();
    else await validate(baseArgument());
  } catch (error) {
    console.error(
      error instanceof Error ? error.message : "Database validation failed.",
    );
    process.exitCode = stopping ? 130 : 1;
  }
}
