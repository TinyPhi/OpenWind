import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { describe, it } from "node:test";

const SCRIPTS = resolve(import.meta.dirname, "..");

/**
 * Runs `steps` in a throwaway checkout holding the real backup scripts. `docker` is a stand-in: it writes its
 * arguments to docker.log, answers pg_dump with text, and fails when the arguments contain $FAIL_ON.
 * bash makes and removes the directory itself, as in files-storage-path.test.ts.
 */
function run(steps: string): { status: number | null; out: string } {
  const commands = [
    "set -eu",
    'src="$PWD"',
    "work=$(mktemp -d)",
    "trap 'rm -rf \"$work\"' EXIT",
    'cd "${work:?}"',
    "git init -q .",
    "mkdir -p scripts bin files",
    'cp "$src"/backup.sh "$src"/backup-offsite.sh "$src"/files-storage-path.sh scripts/',
    "echo hello > files/a.txt",
    "cat > bin/docker <<'DOCKER'",
    "#!/usr/bin/env bash",
    'echo "$*" >> "$DOCKER_LOG"',
    'if [ -n "${FAIL_ON:-}" ]; then case "$*" in *"$FAIL_ON"*) exit 1 ;; esac; fi',
    'case "$*" in *pg_dump*) echo "dump: $*" ;; esac',
    "DOCKER",
    "chmod +x bin/docker scripts/*.sh",
    'export PATH="$PWD/bin:$PATH" DOCKER_LOG="$PWD/docker.log" FILES_STORAGE_PATH_HOST="$PWD/files"',
    "unset BACKUP_DIR ZITADEL_BACKUP ZITADEL_DB_CONTAINER OPENBAO_SNAPSHOT_FILE OFFSITE_ENV_FILE FAIL_ON",
    "git add scripts",
    "git -c user.name=t -c user.email=t@example.invalid -c commit.gpgsign=false commit -qm one",
    "printf 'RESTIC_REPOSITORY=s3:https://s3.example.invalid/b\\nRESTIC_PASSWORD=pw-do-not-log\\n' > offsite.env",
    "chmod 600 offsite.env",
    steps,
    "",
  ].join("\n");
  const result = spawnSync("bash", ["-s"], {
    cwd: SCRIPTS,
    input: commands,
    encoding: "utf8",
  });
  return { status: result.status, out: result.stdout + result.stderr };
}

describe("backup.sh", () => {
  it("saves both databases, the files, the OpenBao snapshot and what belongs together", () => {
    const { status, out } = run(
      "echo snap > bao-0102.snap; OPENBAO_SNAPSHOT_FILE=bao-0102.snap scripts/backup.sh; cd backups/*Z; ls; cat files/a.txt manifest.txt zitadel.dump",
    );
    assert.equal(status, 0, out);
    for (const part of [
      "postgres-platform.dump",
      "zitadel.dump",
      "openbao.snap",
      "manifest.txt",
    ]) {
      assert.match(out, new RegExp(`^${part}$`, "m"));
    }
    assert.match(out, /^hello$/m);
    assert.match(out, /^openbao=openbao\.snap, from bao-0102\.snap$/m);
    assert.match(out, /^openwind_commit=[0-9a-f]{40}$/m);
    assert.match(
      out,
      /^dump: exec zitadel-db pg_dump -U zitadel -d zitadel --format=custom$/m,
    );
  });

  it("is readable by its owner only", () => {
    assert.match(
      run("scripts/backup.sh >/dev/null 2>&1; ls -ld backups/*Z").out,
      /^drwx------/,
    );
  });

  it("leaves a set that failed under a name that is not a backup", () => {
    const { status, out } = run(
      "FAIL_ON=zitadel-db scripts/backup.sh || { ls backups; exit 7; }",
    );
    assert.equal(status, 7, out);
    assert.match(out, /^\d{8}T\d{6}Z\.partial$/m);
    assert.match(out, /ZITADEL_BACKUP=external/);
    assert.doesNotMatch(out, /Backup complete/);
  });

  it("skips Zitadel only when told that someone else backs it up", () => {
    const { status, out } = run(
      "ZITADEL_BACKUP=external scripts/backup.sh; cat backups/*Z/manifest.txt; cat docker.log",
    );
    assert.equal(status, 0, out);
    assert.match(out, /^zitadel=external, not in this set$/m);
    assert.doesNotMatch(out, /zitadel-db/);
    assert.notEqual(run("ZITADEL_BACKUP=no scripts/backup.sh").status, 0);
  });

  it("warns without an OpenBao snapshot, and refuses one that is missing, empty or old", () => {
    const without = run("scripts/backup.sh; cat backups/*Z/manifest.txt");
    assert.equal(without.status, 0, without.out);
    assert.match(without.out, /WARNING: .*cannot be restored/);
    assert.match(without.out, /^openbao=none given$/m);
    for (const make of [":", ": > s", "echo x > s; touch -t 202001010000 s"]) {
      const { status, out } = run(
        `${make}; OPENBAO_SNAPSHOT_FILE=s scripts/backup.sh`,
      );
      assert.notEqual(status, 0, make);
      assert.match(out, /missing, empty or more than 25 hours old/);
    }
  });
});

describe("backup-offsite.sh", () => {
  const OFFSITE = "OFFSITE_ENV_FILE=offsite.env scripts/backup-offsite.sh";

  it("backs up, copies, prunes and checks, in that order, without the password on a command line", () => {
    const { status, out } = run(`${OFFSITE} > out.txt 2>&1; cat docker.log`);
    assert.equal(status, 0, out);
    const order = [
      "cat config",
      "pg_dump",
      " backup /backup --host openwind",
      " forget --host openwind --group-by host --keep-daily 7 --keep-weekly 4 --prune",
      " check",
    ].map((step) => out.indexOf(step));
    assert.ok(!order.includes(-1), out);
    assert.deepEqual(
      order,
      [...order].sort((a, b) => a - b),
    );
    assert.doesNotMatch(out, /pw-do-not-log/);
  });

  it("deletes old local sets only after the copy succeeded, and nothing else", () => {
    const old =
      "mkdir -p backups/20200101T000000Z backups/20200102T000000Z.partial backups/keep-me; touch -t 202001010000 backups/*";
    const good = run(`${old}; ${OFFSITE} > /dev/null 2>&1; ls backups`);
    assert.equal(good.status, 0, good.out);
    assert.doesNotMatch(good.out, /2020/);
    assert.match(good.out, /^keep-me$/m);

    const failed = run(
      `${old}; export FAIL_ON="backup /backup"; ${OFFSITE} > /dev/null 2>&1 || { ls backups; exit 7; }`,
    );
    assert.equal(failed.status, 7, failed.out);
    assert.match(failed.out, /^20200101T000000Z$/m);
  });

  it("stops before the dump when the repository cannot be opened", () => {
    const { status, out } = run(
      `export FAIL_ON="cat config"; ${OFFSITE} || { cat docker.log; exit 7; }`,
    );
    assert.equal(status, 7, out);
    assert.match(out, /The first time, run: .* init/);
    assert.doesNotMatch(out, /pg_dump/);
  });

  for (const [name, setup, message] of [
    ["others can read", "chmod 644 offsite.env", /can be read by others/],
    [
      "has no password",
      "echo RESTIC_REPOSITORY=x > offsite.env",
      /no RESTIC_PASSWORD/,
    ],
    [
      "has no repository",
      "echo RESTIC_PASSWORD=x > offsite.env",
      /no RESTIC_REPOSITORY/,
    ],
    [
      "names a disk that is not mounted",
      "printf 'RESTIC_REPOSITORY=/no/such/disk\\nRESTIC_PASSWORD=x\\n' > offsite.env",
      /Is the disk or share mounted/,
    ],
  ] as const) {
    it(`refuses a settings file that ${name}`, () => {
      const { status, out } = run(`${setup}; ${OFFSITE}`);
      assert.notEqual(status, 0);
      assert.match(out, message);
    });
  }

  it("refuses a retention of 0 and a restore over an existing directory", () => {
    assert.match(run(`KEEP_DAILY=0 ${OFFSITE}`).out, /whole numbers above 0/);
    assert.match(run(`${OFFSITE} restore latest files`).out, /exists already/);
  });
});
