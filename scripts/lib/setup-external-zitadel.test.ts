/**
 * Runs the real setup.sh and scripts/setup.ps1 in a temporary copy, with a fake `docker` first on
 * PATH that records its calls. DOCKER_HOST points at a closed port, so even a real docker that got
 * called by mistake could not reach an engine.
 *
 * setup.ps1 is the Windows entry point (setup.bat calls Windows PowerShell). Elsewhere its half runs
 * in PowerShell 7 (`pwsh`), and is reported as skipped where that is not installed.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";

const ROOT = resolve(import.meta.dirname, "..", "..");
const URL = "https://my-instance.zitadel.cloud";
const TOKEN = "not-a-real-token-only-for-this-test";
const EXTERNAL = {
  ZITADEL_DEPLOYMENT: "external",
  ZITADEL_URL: URL,
  ZITADEL_SETUP_PAT: TOKEN,
};
// With a character outside ASCII, as in the real file: Windows PowerShell can damage those.
const COMPOSE_ENV =
  "# ─── Ports\nZITADEL_HOST_PORT=8080\nZITADEL_URL=http://host.docker.internal:8080\nAPP_URL=\n";
const DEMO_LOGIN = /owAdmin \/ /;
const ADMIN_LOGIN = /owZitadelAdmin@/;

// Records what docker was asked, and writes the token file the real PAT generator would write.
const FAKE_DOCKER = `
import { appendFileSync, existsSync, writeFileSync } from "node:fs";
const args = process.argv.slice(2);
const { FAKE_DOCKER_LOG: log, FAKE_NETWORK_EXISTS: network, FAKE_VOLUME_EXISTS: volume, ...env } = process.env;
appendFileSync(log, JSON.stringify({
  args,
  project: env.COMPOSE_PROJECT_NAME ?? "",
  zitadelUrl: env.ZITADEL_URL ?? "",
  deployment: env.ZITADEL_DEPLOYMENT ?? "",
  demoUsers: env.BOOTSTRAP_DEMO_USERS ?? "",
  token: env.ZITADEL_SETUP_PAT ?? "",
}) + "\\n");
if (args.includes("ow-zita-setup")) writeFileSync("output/pat.txt", "generated-local-pat");
if (args.at(-1) === "bootstrap" && env.FAKE_BOOTSTRAP_FAILS) process.exit(1);
if (args.join(" ") === "compose up -d" && env.FAKE_ZITADEL_FAILS) process.exit(1);
if (args[0] === "volume" && args[1] === "inspect") process.exit(volume ? 0 : 1);
if (args[0] === "network" && args[1] === "inspect") process.exit(network ? 0 : 1);
`;

interface DockerCall {
  args: string[];
  project: string;
  zitadelUrl: string;
  deployment: string;
  demoUsers: string;
  token: string;
}

interface Result {
  status: number | null;
  out: string;
  calls: DockerCall[];
  /** Each call's arguments as one line. */
  lines: string[];
}

let parent = "";
let checkout = "";

function setup(command: string[], settings: Record<string, string>): Result {
  const log = join(parent, "docker.log");
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env)) {
    // Settings of the machine running the test must not leak in. Windows calls PATH "Path".
    if (
      !/^(ZITADEL_|BOOTSTRAP_|COMPOSE_|DOCKER_|APP_URL$|ADMIN_UI_|PATH$)/i.test(
        key,
      )
    )
      env[key] = value;
  }
  const run = spawnSync(command[0] ?? "", command.slice(1), {
    cwd: checkout,
    encoding: "utf8",
    env: {
      ...env,
      PATH: `${join(parent, "bin")}${delimiter}${process.env["PATH"] ?? ""}`,
      DOCKER_HOST: "tcp://127.0.0.1:1",
      FAKE_DOCKER_LOG: log,
      ...settings,
    },
  });
  const calls = existsSync(log)
    ? readFileSync(log, "utf8")
        .trim()
        .split("\n")
        // The fake docker above writes exactly this shape.
        .map((line) => JSON.parse(line) as DockerCall)
    : [];
  return {
    status: run.status,
    out: `${run.stdout}${run.stderr}`,
    calls,
    lines: calls.map((c) => c.args.join(" ")),
  };
}

function writeEnvLocal(...lines: string[]): void {
  writeFileSync(join(checkout, ".env.local"), `${lines.join("\n")}\n`);
}

function bootstrapCall(result: Result): DockerCall {
  const call = result.calls.find((c) => c.args.includes("bootstrap"));
  assert.ok(call, result.out);
  return call;
}

beforeEach(() => {
  parent = mkdtempSync(join(tmpdir(), "setup-zitadel-"));
  checkout = join(parent, "openwind");
  mkdirSync(join(checkout, "scripts"), { recursive: true });
  for (const file of [
    "setup.sh",
    "scripts/setup.ps1",
    "scripts/zitadel-compose-template.yml",
  ])
    copyFileSync(join(ROOT, file), join(checkout, file));
  writeFileSync(
    join(checkout, ".env.example"),
    "ZITADEL_URL=http://localhost:8080\nZITADEL_KEY_JSON=\n",
  );

  writeFileSync(join(checkout, ".env"), COMPOSE_ENV);

  const bin = join(parent, "bin");
  mkdirSync(bin);
  const fake = join(bin, "fake-docker.mjs");
  writeFileSync(fake, FAKE_DOCKER);
  const node = process.execPath.replaceAll("\\", "/");
  writeFileSync(
    join(bin, "docker"),
    `#!/usr/bin/env bash\nexec "${node}" "${fake.replaceAll("\\", "/")}" "$@"\n`,
  );
  chmodSync(join(bin, "docker"), 0o755);
  writeFileSync(
    join(bin, "docker.cmd"),
    `@"${process.execPath}" "${fake}" %*\r\n`,
  );
});

afterEach(() => {
  rmSync(parent, { recursive: true, force: true });
});

const WINDOWS = process.platform === "win32";
const HAS_POWERSHELL =
  WINDOWS || spawnSync("pwsh", ["-NoProfile", "-Version"]).status === 0;

const SCRIPTS: Array<{
  name: string;
  command: string[];
  skip: false | string;
}> = [
  { name: "setup.sh", command: ["bash", "setup.sh"], skip: false },
  {
    name: "scripts/setup.ps1",
    command: [
      WINDOWS ? "powershell" : "pwsh",
      "-NoProfile",
      "-ExecutionPolicy",
      "Bypass",
      "-File",
      "scripts/setup.ps1",
    ],
    skip: HAS_POWERSHELL ? false : "needs PowerShell",
  },
];

for (const { name, command, skip } of SCRIPTS) {
  const run = (settings: Record<string, string> = {}): Result =>
    setup(command, settings);

  describe(name, { skip }, () => {
    it("starts the local Zitadel and prints its logins by default", () => {
      const result = run();
      assert.equal(result.status, 0, result.out);
      assert.equal(result.lines[1], "compose up -d");
      assert.match(result.lines[2] ?? "", /ow-zita-setup$/);
      assert.deepEqual(bootstrapCall(result).args, [
        ..."compose --profile bootstrap run --build -e".split(" "),
        "ZITADEL_SETUP_PAT=generated-local-pat",
        "--rm",
        "bootstrap",
      ]);
      assert.ok(existsSync(join(parent, "zitadel", "docker-compose.yml")));
      assert.match(
        readFileSync(join(checkout, ".env.local"), "utf8"),
        /^ZITADEL_MASTERKEY=.{32}$/m,
      );
      assert.match(result.out, /Zitadel: {3}http:\/\/localhost:8080/);
      assert.match(result.out, ADMIN_LOGIN);
      assert.match(result.out, DEMO_LOGIN);
    });

    it("stops and keeps the Zitadel volume when .env.local has no key for it", () => {
      const result = run({ FAKE_VOLUME_EXISTS: "1" });
      assert.equal(result.status, 1, result.out);
      // The complete list: nothing is removed and nothing is started.
      assert.equal(result.lines.length, 1, result.out);
      const volume = /^volume inspect (zitadel-\w+_zitadel_db_data)$/.exec(
        result.lines[0] ?? "",
      )?.[1];
      assert.ok(volume, result.lines[0]);
      assert.ok(result.out.includes(`The Zitadel volume ${volume} exists`));
      assert.match(result.out, /restore \.env\.local/);
      assert.ok(result.out.includes(`docker volume rm ${volume}`));
      // A key saved now would make the next run start on a volume it does not fit.
      assert.equal(existsSync(join(checkout, ".env.local")), false);
      assert.equal(existsSync(join(parent, "zitadel")), false);
    });

    it("can be repeated with the same key after Zitadel failed to start", () => {
      const saved = (): string[] =>
        readFileSync(join(checkout, ".env.local"), "utf8")
          .split(/\r?\n/)
          .filter((l) => /^ZITADEL_(MASTERKEY|ADMIN_PASSWORD)=./.test(l));
      if (name === "scripts/setup.ps1") writeEnvLocal("ZITADEL_MASTERKEY=");
      const failed = run({ FAKE_ZITADEL_FAILS: "1" });
      assert.notEqual(failed.status, 0, failed.out);
      const keys = saved();
      assert.equal(keys.length, 2, failed.out);

      const repeated = run({ FAKE_VOLUME_EXISTS: "1" });
      assert.equal(repeated.status, 0, repeated.out);
      assert.deepEqual(saved(), keys);
    });

    it("treats an empty ZITADEL_DEPLOYMENT as local", () => {
      const result = run({ ZITADEL_DEPLOYMENT: "" });
      assert.equal(result.status, 0, result.out);
      assert.equal(result.lines[1], "compose up -d");
    });

    it("hides the demo logins for a local Zitadel without demo users", () => {
      const result = run({ BOOTSTRAP_DEMO_USERS: "false" });
      assert.equal(result.status, 0, result.out);
      assert.equal(bootstrapCall(result).demoUsers, "false");
      assert.ok(bootstrapCall(result).args.includes("BOOTSTRAP_DEMO_USERS"));
      assert.match(result.out, ADMIN_LOGIN);
      assert.doesNotMatch(result.out, DEMO_LOGIN);
    });

    it("runs bootstrap against an external Zitadel without touching a local one", () => {
      const result = run({ ...EXTERNAL, ZITADEL_URL: `${URL}/` });
      assert.equal(result.status, 0, result.out);
      // Labelled as the local Zitadel's own, so a later switch to local can start with it.
      const zitadelProject = result.calls
        .find((c) => c.args[0] === "compose")
        ?.project.replace(/^openwind-/, "zitadel-");
      // The complete list: no volume command, no plain `up`, no PAT generator.
      assert.deepEqual(result.lines, [
        "network inspect openwind_zitadel",
        `network create --label com.docker.compose.network=openwind_zitadel --label com.docker.compose.project=${zitadelProject} openwind_zitadel`,
        "compose up -d postgres pgbouncer redis",
        "compose --profile bootstrap run --build -e ZITADEL_DEPLOYMENT -e ZITADEL_URL -e ZITADEL_SETUP_PAT --rm bootstrap",
        "compose up -d --force-recreate ow-backend ow-frontend",
      ]);
      const composeCalls = result.calls.filter((c) => c.args[0] === "compose");
      for (const call of composeCalls) {
        assert.equal(call.zitadelUrl, URL);
        assert.match(call.project, /^openwind-/);
      }
      assert.equal(existsSync(join(parent, "zitadel")), false);
      assert.doesNotMatch(
        readFileSync(join(checkout, ".env.local"), "utf8"),
        /MASTERKEY|ADMIN_PASSWORD/,
      );
      assert.ok(result.out.includes(`Zitadel:   ${URL}`), result.out);
      assert.doesNotMatch(result.out, ADMIN_LOGIN);
      assert.doesNotMatch(result.out, DEMO_LOGIN);
      assert.match(result.out, /"admin" role on the OpenWind project/);
    });

    it("gives the token to bootstrap only, never in output, arguments or files", () => {
      const result = run(EXTERNAL);
      assert.equal(result.status, 0, result.out);
      assert.equal(bootstrapCall(result).token, TOKEN);
      assert.equal(result.calls.at(-1)?.token, "");
      assert.ok(!result.out.includes(TOKEN));
      assert.ok(!result.lines.join("\n").includes(TOKEN));
      assert.ok(
        !readFileSync(join(checkout, ".env.local"), "utf8").includes(TOKEN),
      );
    });

    const composeEnv = (): string =>
      readFileSync(join(checkout, ".env"), "utf8");

    it("saves the external address in .env, where docker compose reads it", () => {
      const expected = COMPOSE_ENV.replace(
        "ZITADEL_URL=http://host.docker.internal:8080",
        `# before external setup: ZITADEL_URL=http://host.docker.internal:8080\nZITADEL_URL=${URL}`,
      );
      for (const runNumber of [1, 2]) {
        const result = run(EXTERNAL);
        assert.equal(result.status, 0, result.out);
        assert.equal(composeEnv(), expected, `run ${runNumber}`);
      }
      const moved = run({
        ...EXTERNAL,
        ZITADEL_URL: "https://new.example.com",
      });
      assert.equal(moved.status, 0, moved.out);
      assert.equal(
        composeEnv(),
        expected.replace(URL, "https://new.example.com"),
      );
    });

    it("puts .env back when setup goes back to the local Zitadel", () => {
      assert.equal(run(EXTERNAL).status, 0);
      assert.notEqual(composeEnv(), COMPOSE_ENV);
      const result = run({ ZITADEL_DEPLOYMENT: "local" });
      assert.equal(result.status, 0, result.out);
      assert.equal(composeEnv(), COMPOSE_ENV);
    });

    it("drops an external address left in the shell when it goes back to local", () => {
      assert.equal(run(EXTERNAL).status, 0);
      const result = run({
        ZITADEL_DEPLOYMENT: "local",
        ZITADEL_URL: `${URL}/`,
      });
      assert.equal(result.status, 0, result.out);
      assert.equal(result.calls.at(-1)?.zitadelUrl, "");
      assert.match(result.out, /terminal .*has ZITADEL_URL set/);
    });

    it("keeps another ZITADEL_URL from the shell in local mode", () => {
      assert.equal(run(EXTERNAL).status, 0);
      const own = "http://192.168.1.5:8080";
      const result = run({ ZITADEL_DEPLOYMENT: "local", ZITADEL_URL: own });
      assert.equal(result.status, 0, result.out);
      assert.equal(result.calls.at(-1)?.zitadelUrl, own);
    });

    it("leaves .env alone in local mode", () => {
      assert.equal(run().status, 0);
      assert.equal(composeEnv(), COMPOSE_ENV);
    });

    it("writes .env when there is none", () => {
      rmSync(join(checkout, ".env"));
      const result = run(EXTERNAL);
      assert.equal(result.status, 0, result.out);
      assert.match(composeEnv(), new RegExp(`^ZITADEL_URL=${URL}$`, "m"));
      assert.equal(run({ ZITADEL_DEPLOYMENT: "local" }).status, 0);
      assert.equal(composeEnv(), "ZITADEL_URL=\n");
    });

    it("leaves .env alone when bootstrap fails", () => {
      const result = run({ ...EXTERNAL, FAKE_BOOTSTRAP_FAILS: "1" });
      assert.equal(result.status, 1, result.out);
      assert.equal(composeEnv(), COMPOSE_ENV);
    });

    it("keeps an existing Docker network", () => {
      const result = run({ ...EXTERNAL, FAKE_NETWORK_EXISTS: "1" });
      assert.equal(result.status, 0, result.out);
      assert.ok(!result.lines.some((l) => l.startsWith("network create")));
    });

    it("prints the demo logins for an external Zitadel when they are enabled", () => {
      const result = run({ ...EXTERNAL, BOOTSTRAP_DEMO_USERS: "true" });
      assert.equal(result.status, 0, result.out);
      assert.equal(bootstrapCall(result).demoUsers, "true");
      assert.match(result.out, DEMO_LOGIN);
      assert.doesNotMatch(result.out, ADMIN_LOGIN);
    });

    it("reads the settings from .env.local and needs no token once the key is saved", () => {
      writeEnvLocal(
        "ZITADEL_DEPLOYMENT=external",
        `ZITADEL_URL="${URL}"`,
        "ZITADEL_KEY_JSON=c2F2ZWQ=",
      );
      const result = run();
      assert.equal(result.status, 0, result.out);
      const call = bootstrapCall(result);
      assert.equal(call.zitadelUrl, URL);
      assert.ok(!call.args.includes("ZITADEL_SETUP_PAT"));
    });

    it("lets the environment win over .env.local", () => {
      writeEnvLocal("ZITADEL_DEPLOYMENT=external", `ZITADEL_URL=${URL}`);
      const result = run({ ZITADEL_DEPLOYMENT: "local" });
      assert.equal(result.status, 0, result.out);
      assert.equal(result.lines[1], "compose up -d");
      assert.equal(bootstrapCall(result).deployment, "local");
    });

    const refused: Array<[string, Record<string, string>, RegExp]> = [
      [
        "an unknown ZITADEL_DEPLOYMENT",
        { ZITADEL_DEPLOYMENT: "cloud" },
        /ZITADEL_DEPLOYMENT must be/,
      ],
      [
        "an unknown BOOTSTRAP_DEMO_USERS",
        { BOOTSTRAP_DEMO_USERS: "yes" },
        /BOOTSTRAP_DEMO_USERS must be/,
      ],
      ["a missing URL", { ...EXTERNAL, ZITADEL_URL: "" }, /needs ZITADEL_URL/],
      [
        "an http:// URL",
        { ...EXTERNAL, ZITADEL_URL: "http://my-instance.zitadel.cloud" },
        /ZITADEL_URL must be an https/,
      ],
      [
        "a URL without a host",
        { ...EXTERNAL, ZITADEL_URL: "https://" },
        /ZITADEL_URL must be an https/,
      ],
      [
        "a URL with a path",
        { ...EXTERNAL, ZITADEL_URL: `${URL}/ui/console` },
        /ZITADEL_URL must be an https/,
      ],
      [
        "a first external run without a token",
        { ...EXTERNAL, ZITADEL_SETUP_PAT: "" },
        /needs ZITADEL_SETUP_PAT/,
      ],
    ];
    for (const [what, settings, message] of refused) {
      it(`stops before any docker call for ${what}`, () => {
        const result = run(settings);
        assert.equal(result.status, 1, result.out);
        assert.match(result.out, message);
        assert.deepEqual(result.lines, []);
        assert.equal(existsSync(join(parent, "zitadel")), false);
        assert.equal(existsSync(join(checkout, ".env.local")), false);
      });
    }
  });
}
