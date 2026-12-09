import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { checkBootstrapDockerfile } from "./check-bootstrap-image.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const REAL = readFileSync(
  resolve(HERE, "../../../Dockerfile.bootstrap"),
  "utf8",
);

const GOOD = `
FROM node:22-alpine
RUN corepack enable
ENV PATH="/app/node_modules/.bin:\${PATH}"
RUN pnpm install --frozen-lockfile
`;

describe("Dockerfile.bootstrap tooling is pinned (ADR-023 OQ-8)", () => {
  it("the real file follows the rules", () => {
    expect(checkBootstrapDockerfile(REAL)).toEqual([]);
  });

  it("refuses a tool fetched outside the lockfile: npx, pnpm dlx, yarn dlx (#1311)", () => {
    for (const run of [
      "RUN npx tsx scripts/bootstrap.ts",
      "RUN pnpm dlx turbo build",
      "RUN yarn dlx something",
      "RUN pnpm install --frozen-lockfile && npx prisma generate",
    ]) {
      const problems = checkBootstrapDockerfile(`${GOOD}\n${run}\n`);
      expect(problems.join("\n"), run).toContain(
        "fetches a tool outside the lockfile",
      );
    }
  });

  it("refuses an @latest version, as in corepack prepare pnpm@latest (#1311)", () => {
    const problems = checkBootstrapDockerfile(
      `${GOOD}\nRUN corepack prepare pnpm@latest --activate\n`,
    );
    expect(problems.join("\n")).toContain("an unpinned @latest version");
  });

  it("does not mistake a path or word that merely contains npx for the command", () => {
    expect(checkBootstrapDockerfile(`${GOOD}\nRUN ls /app/inpx_dir\n`)).toEqual(
      [],
    );
  });

  it("accepts a minimal good file", () => {
    expect(checkBootstrapDockerfile(GOOD)).toEqual([]);
  });

  it("refuses the file as it was before: unpinned global tools and a non-frozen install", () => {
    const before = `
FROM node:22-alpine
RUN npm install -g pnpm tsx turbo
RUN pnpm install --no-frozen-lockfile
`;
    const problems = checkBootstrapDockerfile(before);
    expect(problems.some((p) => p.includes("unpinned global install"))).toBe(
      true,
    );
    expect(problems.some((p) => p.includes("--frozen-lockfile"))).toBe(true);
    expect(problems.some((p) => p.includes("corepack"))).toBe(true);
    expect(problems.some((p) => p.includes("PATH"))).toBe(true);
  });

  it.each([
    "RUN npm install -g tsx@4.22.4",
    "RUN npm i --global turbo",
    "RUN npm install tsx -g",
    "RUN pnpm add -g turbo",
    "RUN corepack enable && npm install -g tsx",
  ])("refuses a global install: %s", (line) => {
    const problems = checkBootstrapDockerfile(`${GOOD}\n${line}\n`);
    expect(problems.some((p) => p.includes("unpinned global install"))).toBe(
      true,
    );
  });

  it("refuses an install that is not frozen, however it is written", () => {
    for (const install of [
      "pnpm install",
      "pnpm install --no-frozen-lockfile",
      "pnpm install --prod",
    ]) {
      const text = GOOD.replace("pnpm install --frozen-lockfile", install);
      expect(
        checkBootstrapDockerfile(text).some((p) =>
          p.includes("--frozen-lockfile"),
        ),
      ).toBe(true);
    }
  });

  it("sees a command split over several lines", () => {
    const split = `${GOOD}\nRUN npm install \\\n  -g tsx\n`;
    expect(
      checkBootstrapDockerfile(split).some((p) =>
        p.includes("unpinned global install"),
      ),
    ).toBe(true);
  });

  it("ignores comments that mention the forbidden command", () => {
    const text = `${GOOD}\n# never run: npm install -g tsx\n`;
    expect(checkBootstrapDockerfile(text)).toEqual([]);
  });

  it("wants corepack and the PATH entry", () => {
    expect(
      checkBootstrapDockerfile(GOOD.replace("RUN corepack enable\n", "")),
    ).toContain("pnpm must come from corepack (`RUN corepack enable`)");
    expect(
      checkBootstrapDockerfile(GOOD.replace(/ENV PATH.*\n/, "")),
    ).toContain("the workspace node_modules/.bin must be on PATH");
  });
});
