import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

export function git(root, args) {
  return execFileSync("git", args, {
    cwd: root,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

export function migrationVersion(name) {
  if (!/^\d{14}_[a-z0-9]+(?:_[a-z0-9]+)*\.sql$/.test(name))
    throw new Error(`Invalid migration filename: ${name}`);
  const version = name.slice(0, 14);
  const date = new Date(
    `${version.slice(0, 4)}-${version.slice(4, 6)}-${version.slice(6, 8)}T${version.slice(8, 10)}:${version.slice(10, 12)}:${version.slice(12, 14)}Z`,
  );
  if (
    !Number.isFinite(date.getTime()) ||
    date.toISOString().replace(/\D/g, "").slice(0, 14) !== version
  )
    throw new Error(`Invalid migration timestamp: ${name}`);
  return version;
}

export function checkMigrations(root, reference = "origin/develop") {
  if (!reference || reference.startsWith("-") || /[\s\0]/.test(reference))
    throw new Error("Invalid migration base reference.");
  let base;
  try {
    base = git(root, ["rev-parse", "--verify", `${reference}^{commit}`]).trim();
  } catch {
    throw new Error(
      "Migration base is unavailable. Fetch the destination branch or supply --base=<commit-or-ref>.",
    );
  }
  const directory = resolve(root, "supabase/migrations");
  const names = readdirSync(directory)
    .filter((name) => name !== ".gitkeep")
    .sort();
  const versions = new Set();
  for (const name of names) {
    const version = migrationVersion(name);
    if (versions.has(version))
      throw new Error(`Duplicate migration identifier: ${version}`);
    versions.add(version);
    if (!readFileSync(resolve(directory, name), "utf8").trim())
      throw new Error(`Empty migration: ${name}`);
  }
  const paths = git(root, [
    "ls-tree",
    "-rz",
    "--name-only",
    base,
    "--",
    "supabase/migrations/",
  ])
    .split("\0")
    .filter((path) => path && !path.endsWith("/.gitkeep"));
  const baseline = new Map();
  for (const path of paths) {
    const name = path.slice("supabase/migrations/".length);
    migrationVersion(name);
    const sql = git(root, ["show", `${base}:${path}`]);
    if (
      !names.includes(name) ||
      readFileSync(resolve(root, path), "utf8") !== sql
    )
      throw new Error(`Existing migration must remain unchanged: ${name}`);
    baseline.set(name, sql);
  }
  const latest = [...baseline.keys()].sort().at(-1)?.slice(0, 14);
  const added = names.filter((name) => !baseline.has(name));
  for (const name of added)
    if (latest && name.slice(0, 14) <= latest)
      throw new Error(`New migration must follow destination history: ${name}`);
  return { base, baseline, names, added };
}

export function baseArgument(args = process.argv.slice(2)) {
  if (args.length > 1 || (args.length && !args[0].startsWith("--base=")))
    throw new Error("Usage: npm run db:validate -- --base=<commit-or-ref>");
  return (
    args[0]?.slice("--base=".length) ??
    process.env.MIGRATIONS_BASE_REF ??
    "origin/develop"
  );
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  try {
    const result = checkMigrations(
      resolve(import.meta.dirname, ".."),
      baseArgument(),
    );
    console.log(
      `Migration history validated: ${result.names.length} files, ${result.added.length} new.`,
    );
  } catch (error) {
    console.error(
      error instanceof Error ? error.message : "Migration validation failed.",
    );
    process.exitCode = 1;
  }
}
