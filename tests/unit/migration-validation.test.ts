import { execFileSync } from "node:child_process";
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
  renameSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import {
  checkMigrations,
  migrationVersion,
} from "../../scripts/check-migrations.mjs";
import {
  localEnvironment,
  verifyBindings,
  requireLocalDockerHost,
} from "../../scripts/validate-database.mjs";

const roots: string[] = [];
afterEach(() =>
  roots
    .splice(0)
    .forEach((root) => rmSync(root, { recursive: true, force: true })),
);

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "zelo-migration-test-"));
  roots.push(root);
  const directory = join(root, "supabase/migrations");
  mkdirSync(directory, { recursive: true });
  const existing = join(directory, "20260101000000_initial.sql");
  writeFileSync(existing, "select 1;\n");
  const git = (args: string[]) =>
    execFileSync("git", args, {
      cwd: root,
      stdio: "pipe",
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: "Synthetic fixture",
        GIT_AUTHOR_EMAIL: "fixture@example.invalid",
        GIT_COMMITTER_NAME: "Synthetic fixture",
        GIT_COMMITTER_EMAIL: "fixture@example.invalid",
      },
    })
      .toString()
      .trim();
  git(["init", "--quiet"]);
  git(["add", "."]);
  git(["commit", "--quiet", "-m", "Initial fixture"]);
  const base = git(["rev-parse", "HEAD"]);
  return { root, directory, existing, base };
}

test("validates additive working-tree migrations against an immutable destination snapshot", () => {
  const f = fixture();
  writeFileSync(join(f.directory, ".gitkeep"), "");
  writeFileSync(join(f.directory, "20260102000000_next.sql"), "select 2;\n");
  const result = checkMigrations(f.root, f.base);
  expect(result.added).toEqual(["20260102000000_next.sql"]);
  expect(result.baseline.get("20260101000000_initial.sql")).toBe(
    readFileSync(f.existing, "utf8"),
  );
});

test("rejects duplicate identifiers even when filenames differ", () => {
  const f = fixture();
  writeFileSync(join(f.directory, "20260101000000_other.sql"), "select 2;");
  expect(() => checkMigrations(f.root, f.base)).toThrow(
    "Duplicate migration identifier",
  );
});

test.each([
  "20260230000000_invalid.sql",
  "20260101240000_invalid.sql",
  "missing_timestamp.sql",
  "20260102000000_Bad.sql",
])("rejects invalid migration names and dates: %s", (name) => {
  expect(() => migrationVersion(name)).toThrow();
});

test.each(["modify", "remove", "rename"])(
  "rejects destination migration changes: %s",
  (action) => {
    const f = fixture();
    if (action === "modify") writeFileSync(f.existing, "select 3;\n");
    if (action === "remove") rmSync(f.existing);
    if (action === "rename")
      renameSync(f.existing, join(f.directory, "20260101000000_renamed.sql"));
    expect(() => checkMigrations(f.root, f.base)).toThrow(
      "Existing migration must remain unchanged",
    );
  },
);

test("rejects migrations inserted before the destination's latest identifier", () => {
  const f = fixture();
  writeFileSync(join(f.directory, "20251231000000_late.sql"), "select 2;");
  expect(() => checkMigrations(f.root, f.base)).toThrow(
    "must follow destination history",
  );
});

test("rejects empty migrations and missing Git references before provisioning a database", () => {
  const f = fixture();
  writeFileSync(join(f.directory, "20260102000000_empty.sql"), "");
  expect(() => checkMigrations(f.root, f.base)).toThrow("Empty migration");
  expect(() => checkMigrations(f.root, "missing-reference")).toThrow(
    "base is unavailable",
  );
});

test("does not propagate remote database or application credentials into CLI commands", () => {
  expect(
    localEnvironment({
      NODE_ENV: "test",
      PATH: "synthetic-path",
      SUPABASE_ACCESS_TOKEN: "private",
      SUPABASE_DB_PASSWORD: "private",
      PGPASSWORD: "private",
      DATABASE_URL: "private",
      NEXT_PUBLIC_SUPABASE_URL: "private",
      GEMINI_API_KEY: "private",
    }),
  ).toEqual({
    NODE_ENV: "test",
    PATH: "synthetic-path",
    SUPABASE_TELEMETRY_DISABLED: "1",
  });
});

function container(host: string) {
  return {
    Config: { Labels: { "com.supabase.cli.project": "synthetic-project" } },
    HostConfig: { PortBindings: { "5432/tcp": [{ HostIp: "" }] } },
    NetworkSettings: {
      Networks: { "synthetic-network": {} },
      Ports: { "5432/tcp": [{ HostIp: host }] },
    },
  };
}

test.each(["127.0.0.1", "::1"])(
  "accepts verified loopback bindings: %s",
  (host) => {
    expect(() =>
      verifyBindings(
        [container(host)],
        "synthetic-project",
        "synthetic-network",
      ),
    ).not.toThrow();
  },
);

test.each(["0.0.0.0", "::", ""])(
  "rejects unsafe published bindings: %s",
  (host) => {
    expect(() =>
      verifyBindings(
        [container(host)],
        "synthetic-project",
        "synthetic-network",
      ),
    ).toThrow("non-loopback");
  },
);

test("rejects containers with another project's ownership or network", () => {
  expect(() =>
    verifyBindings(
      [container("127.0.0.1")],
      "other-project",
      "synthetic-network",
    ),
  ).toThrow("ownership");
  expect(() =>
    verifyBindings(
      [container("127.0.0.1")],
      "synthetic-project",
      "other-network",
    ),
  ).toThrow("ownership");
});

test.each(["tcp://example.invalid:2376", "ssh://example.invalid", undefined])(
  "rejects remote Docker endpoints: %s",
  (host) => {
    expect(() => requireLocalDockerHost(host)).toThrow(
      "local Docker Unix socket",
    );
  },
);

test("accepts a local Docker socket", () => {
  expect(() =>
    requireLocalDockerHost("unix:///var/run/docker.sock"),
  ).not.toThrow();
});
