import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, it } from "node:test";

const SCRIPTS = resolve(import.meta.dirname, "..");

/**
 * Runs the script beside a `.env` with this text (none when empty); `shell` is what the caller's shell exports.
 *
 * On Windows `bash` can be WSL. It expands `$` in its arguments, so the commands go in on stdin; and it keeps the
 * directory it was started in open for a while, so bash makes and removes the temporary directory itself.
 */
function storagePath(
  dotenv: string,
  shell = "unset FILES_STORAGE_PATH_HOST",
): { status: number | null; out: string; err: string } {
  const commands = [
    // Without a temporary directory to enter, stop: the `.env` below must never land in the checkout.
    "set -eu",
    shell,
    'script="$PWD/files-storage-path.sh"',
    "work=$(mktemp -d)",
    "trap 'rm -rf \"$work\"' EXIT",
    'cd "${work:?}"',
    ...(dotenv ? [`cat > .env <<'DOTENV'\n${dotenv}DOTENV`] : []),
    'bash "$script" < /dev/null',
    "",
  ].join("\n");
  const run = spawnSync("bash", ["-s"], {
    cwd: SCRIPTS,
    input: commands,
    encoding: "utf8",
  });
  return { status: run.status, out: run.stdout.trim(), err: run.stderr };
}

describe("files-storage-path.sh", () => {
  it("reads .env when the shell has no value, as under cron and systemd", () => {
    const env = "# files\nAPP=x\nFILES_STORAGE_PATH_HOST=/srv/openwind/files\n";
    assert.equal(storagePath(env).out, "/srv/openwind/files");
  });

  it("lets the shell win over .env, as Compose does", () => {
    const run = storagePath(
      "FILES_STORAGE_PATH_HOST=/from/dotenv\n",
      "export FILES_STORAGE_PATH_HOST=/from/shell",
    );
    assert.equal(run.out, "/from/shell");
    const empty = storagePath(
      "FILES_STORAGE_PATH_HOST=/from/dotenv\n",
      "export FILES_STORAGE_PATH_HOST=",
    );
    assert.equal(empty.out, "../openwind-files");
  });

  it("uses the default with no .env, no such line, or an empty value", () => {
    for (const env of ["", "APP=x\n", "FILES_STORAGE_PATH_HOST=\n"]) {
      assert.equal(storagePath(env).out, "../openwind-files", env);
    }
  });

  it("understands quotes, comments, spaces, CRLF and a repeated line", () => {
    for (const [line, expected] of [
      ['FILES_STORAGE_PATH_HOST="/srv/my files" # note\n', "/srv/my files"],
      ["FILES_STORAGE_PATH_HOST='/srv/files'\n", "/srv/files"],
      ["FILES_STORAGE_PATH_HOST=/srv/files  # note\n", "/srv/files"],
      ["FILES_STORAGE_PATH_HOST=/srv/files\r\n", "/srv/files"],
      ["export FILES_STORAGE_PATH_HOST=/srv/files\n", "/srv/files"],
      ["FILES_STORAGE_PATH_HOST: /srv/files\n", "/srv/files"],
      ["FILES_STORAGE_PATH_HOST=/old\nFILES_STORAGE_PATH_HOST=/new\n", "/new"],
      ["#FILES_STORAGE_PATH_HOST=/srv/off\n", "../openwind-files"],
    ] as const) {
      assert.equal(storagePath(line).out, expected, line);
    }
  });

  it("stops on a value that refers to another variable instead of guessing", () => {
    const run = storagePath("FILES_STORAGE_PATH_HOST=${DATA}/files\n");
    assert.equal(run.status, 1);
    assert.equal(run.out, "");
    assert.match(run.err, /refers to another variable/);
  });

  it("is what backup.sh uses", () => {
    assert.match(
      readFileSync(join(SCRIPTS, "backup.sh"), "utf8"),
      /^FILES_STORAGE_PATH_HOST="\$\(bash scripts\/files-storage-path\.sh\)"\r?$/m,
    );
  });
});
