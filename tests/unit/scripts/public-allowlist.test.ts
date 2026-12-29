import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { basename, join } from "node:path";

const REPO_ROOT = join(import.meta.dirname, "../../..");
const ALLOWLIST_PATH = join(REPO_ROOT, "public-allowlist-node.txt");
const INCLUDE_ENTRY = /^[^\s#!+-]\S*$/;

const entries = readFileSync(ALLOWLIST_PATH, "utf-8")
  .split(/\r?\n/)
  .filter((line) => line.trim() !== "");

describe("public allowlist", () => {
  it("holds only single-token include entries", () => {
    expect(entries.filter((entry) => !INCLUDE_ENTRY.test(entry))).toEqual([]);
  });

  it("lists itself so it ships wherever this test ships", () => {
    expect(entries).toContain(basename(ALLOWLIST_PATH));
  });
});
