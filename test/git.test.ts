import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseGitLog, readGitHistory } from "../src/ingest/git.js";

const R = "\x1e";
const F = "\x1f";

describe("parseGitLog", () => {
  it("parses add, modify, delete, rename and copy", () => {
    const text = [
      `${R}aaaaaaa1111${F}1700000000${F}Ada${F}init`,
      "",
      "A\tsrc/a.ts",
      "A\tREADME.md",
      `${R}bbbbbbb2222${F}1700000100${F}Linus${F}refactor`,
      "",
      "M\tsrc/a.ts",
      "R087\tsrc/a.ts\tsrc/b.ts",
      "C100\tREADME.md\tdocs/README.md",
      "D\tREADME.md",
    ].join("\n");
    const ev = parseGitLog(text);
    expect(ev.map((e) => [e.kind, e.path, e.agent])).toEqual([
      ["add", "src/a.ts", "Ada"],
      ["add", "README.md", "Ada"],
      ["modify", "src/a.ts", "Linus"],
      ["delete", "src/a.ts", "Linus"],
      ["add", "src/b.ts", "Linus"],
      ["add", "docs/README.md", "Linus"],
      ["delete", "README.md", "Linus"],
    ]);
    expect(ev[0]!.t).toBe(1700000000000);
    expect(ev[2]!.label).toBe("bbbbbbb refactor");
  });

  it("reads a real repository oldest-first", () => {
    const dir = mkdtempSync(join(tmpdir(), "orbitrace-git-"));
    try {
      const git = (...args: string[]) => execFileSync("git", args, { cwd: dir, stdio: "pipe", env: { ...process.env, GIT_AUTHOR_NAME: "T", GIT_AUTHOR_EMAIL: "t@x", GIT_COMMITTER_NAME: "T", GIT_COMMITTER_EMAIL: "t@x" } });
      git("init", "-q");
      writeFileSync(join(dir, "a.txt"), "1");
      git("add", ".");
      git("commit", "-qm", "one");
      writeFileSync(join(dir, "a.txt"), "2");
      writeFileSync(join(dir, "b.txt"), "3");
      git("add", ".");
      git("commit", "-qm", "two");
      const ev = readGitHistory(dir, 10);
      expect(ev.map((e) => `${e.kind}:${e.path}`)).toEqual(["add:a.txt", "modify:a.txt", "add:b.txt"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
