import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const REPO_ROOT = join(import.meta.dirname, "../../..");
const WORKFLOW_PATH = join(REPO_ROOT, ".github/workflows/publish.yml");
const PUBLIC_REPOSITORY = "revenium/revenium-cli-node";
const TAG_GATE = "Require the tag to match a release version of the package and to be on main";
const CHECKSUM_GATE = "Require the package to have the checksum that was scanned";
const PACKAGE_FILE = "revenium-cli-2.3.0.tgz";
const REFUSED_PACKAGE = "is not the one clean file recorded in the scan report";
const ISOLATED_GIT_ENV = { GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };

type ScanVerdict = "clean" | "threat";

interface ScannedFile {
  path: string;
  size: number;
  sha256: string;
}

function workflowLines(): string[] {
  return readFileSync(WORKFLOW_PATH, "utf-8").split(/\r?\n/);
}

function indentOf(line: string): number {
  return line.length - line.trimStart().length;
}

function blockAfter(lines: string[], index: number): string[] {
  const parentIndent = indentOf(lines[index]);
  const end = lines.findIndex(
    (line, position) => position > index && line.trim() !== "" && indentOf(line) <= parentIndent,
  );
  return lines.slice(index + 1, end === -1 ? lines.length : end);
}

function jobLines(jobId: string): string[] {
  const lines = workflowLines();
  return blockAfter(lines, lines.indexOf(`  ${jobId}:`));
}

function stepNames(jobId: string): string[] {
  return jobLines(jobId).flatMap((line) => line.match(/^\s*- name: (.+)$/)?.slice(1) ?? []);
}

function stepLines(stepName: string): string[] {
  const lines = workflowLines();
  return blockAfter(
    lines,
    lines.findIndex((line) => line.trim() === `- name: ${stepName}`),
  );
}

function runScript(stepName: string): string {
  const lines = stepLines(stepName);
  const runIndex = lines.findIndex((line) => line.trim().startsWith("run: "));
  const inlineCommand = lines[runIndex].trim().slice("run: ".length);
  if (inlineCommand !== "|") {
    return inlineCommand;
  }
  const body = blockAfter(lines, runIndex);
  const indent = Math.min(...body.filter((line) => line.trim() !== "").map(indentOf));
  return body.map((line) => line.slice(indent)).join("\n");
}

function runStep(stepName: string, cwd: string, env: Record<string, string> = {}) {
  return spawnSync(
    "bash",
    ["--noprofile", "--norc", "-eo", "pipefail", "-c", runScript(stepName)],
    {
      cwd,
      env: { ...process.env, ...env },
      encoding: "utf-8",
    },
  );
}

function sha256Of(content: Buffer): string {
  return createHash("sha256").update(content).digest("hex");
}

function scannedFile(path: string, content: Buffer): ScannedFile {
  return { path, size: content.length, sha256: sha256Of(content) };
}

function scanReport(verdict: ScanVerdict, files: ScannedFile[]) {
  return {
    verdict,
    scannedAt: "2026-12-28T11:50:00Z",
    files,
    clamav: {
      result: verdict,
      version: "1.5.5",
      definitions: { version: "28224", date: "2026-12-28T06:25:39Z" },
      findings:
        verdict === "threat" ? [{ path: files[0].path, signature: "Eicar-Test-Signature" }] : [],
    },
    osvScanner: { result: "clean", version: "2.8.1", lockfiles: [] },
  };
}

let workDir: string;

beforeEach(() => {
  workDir = mkdtempSync(join(tmpdir(), "publish-workflow-"));
});

afterEach(() => {
  rmSync(workDir, { recursive: true, force: true });
});

describe("publish workflow job order", () => {
  it("scans the built package before the publish job can start, and publishes before the release", () => {
    expect(jobLines("scan")).toContain("    needs: build");
    expect(jobLines("publish")).toContain("    needs: scan");
    expect(jobLines("release")).toContain("    needs: publish");
  });

  it("publishes only on a tag push in the public repository", () => {
    expect(jobLines("publish")).toContain(
      `    if: github.event_name == 'push' && github.repository == '${PUBLIC_REPOSITORY}'`,
    );
  });

  it("scans the same release folder that the publish job uploads, with a pinned scanner", () => {
    const scanStep = stepLines("Scan the package and both dependency lists").map((line) =>
      line.trim(),
    );

    expect(
      scanStep.some((line) => /^uses: revenium\/\.github\/malware-scan@[0-9a-f]{40}$/.test(line)),
    ).toBe(true);
    expect(scanStep).toContain("path: release");
    expect(runScript("Publish with npm trusted publishing")).toBe(
      "npm publish --ignore-scripts --access public ./release/*.tgz",
    );
  });

  it("checks the scanned checksum before publishing", () => {
    const steps = stepNames("publish");

    expect(steps.indexOf(CHECKSUM_GATE)).toBeGreaterThan(-1);
    expect(steps.indexOf(CHECKSUM_GATE)).toBeLessThan(
      steps.indexOf("Publish with npm trusted publishing"),
    );
  });

  it("publishes with an OIDC token instead of a stored registry token", () => {
    const publishJob = jobLines("publish").join("\n");

    expect(publishJob).toContain("id-token: write");
    expect(publishJob).not.toMatch(/secrets\.|NODE_AUTH_TOKEN|NPM_TOKEN/);
  });

  it("writes the EICAR rehearsal file into the packaged folder before packing", () => {
    const steps = stepNames("build");
    const packagedGlobs: string[] = JSON.parse(
      readFileSync(join(REPO_ROOT, "package.json"), "utf-8"),
    ).files;

    expect(steps.indexOf("Add the EICAR test file")).toBeGreaterThan(-1);
    expect(steps.indexOf("Add the EICAR test file")).toBeLessThan(
      steps.indexOf("Pack the package"),
    );
    expect(stepLines("Add the EICAR test file").map((line) => line.trim())).toContain(
      "if: inputs.inject_eicar",
    );
    expect(runScript("Add the EICAR test file")).toMatch(/ dist\/eicar\.com$/);
    expect(packagedGlobs).toContain("dist/**/*");
  });
});

describe("publish workflow tag gate", () => {
  function git(...args: string[]): void {
    execFileSync(
      "git",
      [
        "-c",
        "user.name=Release",
        "-c",
        "user.email=release@example.com",
        "-c",
        "commit.gpgsign=false",
        ...args,
      ],
      { cwd: workDir, env: { ...process.env, ...ISOLATED_GIT_ENV }, stdio: "ignore" },
    );
  }

  function commitVersion(version: string): void {
    writeFileSync(
      join(workDir, "package.json"),
      JSON.stringify({ name: "@revenium/cli", version }),
    );
    git("add", "package.json");
    git("commit", "-m", version);
  }

  function repositoryOnMain(version: string): void {
    git("init", "-b", "main");
    commitVersion(version);
    git("update-ref", "refs/remotes/origin/main", "HEAD");
  }

  function runTagGate(tag: string) {
    return runStep(TAG_GATE, workDir, { ...ISOLATED_GIT_ENV, GITHUB_REF_NAME: tag });
  }

  it("accepts a tag that matches the release version of a commit on main", () => {
    repositoryOnMain("2.4.0");

    expect(runTagGate("v2.4.0").status).toBe(0);
  });

  it("refuses a tag that does not match the version in package.json", () => {
    repositoryOnMain("2.4.0");

    const result = runTagGate("v2.4.1");

    expect(result.status).toBe(1);
    expect(result.stdout).toContain("Tag v2.4.1 does not match version 2.4.0 in package.json");
  });

  it("refuses a prerelease version", () => {
    repositoryOnMain("2.4.0-beta.1");

    const result = runTagGate("v2.4.0-beta.1");

    expect(result.status).toBe(1);
    expect(result.stdout).toContain("Version 2.4.0-beta.1 is a prerelease");
  });

  it("refuses a tag on a commit that is not on main", () => {
    repositoryOnMain("2.3.0");
    git("checkout", "-b", "unreviewed");
    commitVersion("2.4.0");

    const result = runTagGate("v2.4.0");

    expect(result.status).toBe(1);
    expect(result.stdout).toContain("Tag v2.4.0 points at a commit that is not on main");
  });
});

describe("publish workflow checksum gate", () => {
  const packageContent = Buffer.from("packed @revenium/cli tarball bytes");

  function stagePublish(report: object): void {
    mkdirSync(join(workDir, "release"));
    mkdirSync(join(workDir, "scan-report"));
    writeFileSync(join(workDir, "release", PACKAGE_FILE), packageContent);
    writeFileSync(join(workDir, "scan-report", "report.json"), JSON.stringify(report));
  }

  it("lets through the package that the scan recorded as clean", () => {
    stagePublish(scanReport("clean", [scannedFile(PACKAGE_FILE, packageContent)]));

    const result = runStep(CHECKSUM_GATE, workDir);

    expect(result.status).toBe(0);
    expect(result.stdout).toContain(`${sha256Of(packageContent)} matches the scan report`);
  });

  it("stops a package that the scan found a threat in", () => {
    stagePublish(scanReport("threat", [scannedFile(PACKAGE_FILE, packageContent)]));

    const result = runStep(CHECKSUM_GATE, workDir);

    expect(result.status).toBe(1);
    expect(result.stdout).toContain(REFUSED_PACKAGE);
  });

  it("stops the release when the scanner could not complete", () => {
    stagePublish({ verdict: "error", error: "the ClamAV definitions could not be updated." });

    const result = runStep(CHECKSUM_GATE, workDir);

    expect(result.status).toBe(1);
    expect(result.stdout).toContain(REFUSED_PACKAGE);
  });

  it("stops a package that differs from the one that was scanned", () => {
    stagePublish(scanReport("clean", [scannedFile(PACKAGE_FILE, Buffer.from("another build"))]));

    const result = runStep(CHECKSUM_GATE, workDir);

    expect(result.status).toBe(1);
    expect(result.stdout).toContain(REFUSED_PACKAGE);
  });

  it("stops the release when the scan covered more than the one package", () => {
    stagePublish(
      scanReport("clean", [
        scannedFile(PACKAGE_FILE, packageContent),
        scannedFile("extra.tgz", Buffer.from("extra")),
      ]),
    );

    const result = runStep(CHECKSUM_GATE, workDir);

    expect(result.status).toBe(1);
    expect(result.stdout).toContain(REFUSED_PACKAGE);
  });
});
