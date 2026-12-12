import { describe, expect, it } from "vitest";
import { OUTSIDE } from "../src/core/types.js";
import { bashPaths, normalizePath } from "../src/ingest/paths.js";

const known = new Set(["src", "src/app.ts", "src/lib", "src/lib/x.ts", "test", "test/a.test.ts", "README.md", "package.json"]);
const ctx = { cwd: "/r", home: "/h", isKnown: (p: string) => known.has(p) };

describe("normalizePath", () => {
  it("makes paths repo-relative and buckets the rest", () => {
    expect(normalizePath("/r/src/app.ts", ctx)).toBe("src/app.ts");
    expect(normalizePath("./src/app.ts", ctx)).toBe("src/app.ts");
    expect(normalizePath("/r", ctx)).toBe(".");
    expect(normalizePath("/r/", ctx)).toBe(".");
    expect(normalizePath("~/.zshrc", ctx)).toBe(`${OUTSIDE}/h/.zshrc`);
    expect(normalizePath("/rx/file.ts", ctx)).toBe(`${OUTSIDE}/rx/file.ts`);
    expect(normalizePath("../other/a.ts", ctx)).toBe(`${OUTSIDE}/other/a.ts`);
  });
});

describe("bashPaths", () => {
  it("finds known files and directories, ignoring flags, urls, numbers and operators", () => {
    expect(bashPaths("cat README.md | grep -n foo && ls src 2>&1", ctx)).toEqual(["README.md", "src"]);
    expect(bashPaths("curl -s https://x.dev/a.json -o /tmp/a.json --retry 3", ctx)).toEqual([`${OUTSIDE}/tmp/a.json`]);
    expect(bashPaths("node -v; npm -v; echo 1.5", ctx)).toEqual([]);
  });

  it("follows cd and --opt=value forms", () => {
    expect(bashPaths("cd src && cat app.ts lib/x.ts", ctx)).toEqual(["src/app.ts", "src/lib/x.ts"]);
    expect(bashPaths("cd /r/test; vitest --config=../package.json a.test.ts", ctx)).toEqual(["package.json", "test/a.test.ts"]);
  });

  it("reduces globs to their directory and handles quotes", () => {
    expect(bashPaths(`rg "TODO" 'src/lib'/*.ts`, ctx)).toEqual(["src/lib"]);
    expect(bashPaths(`sed -n '1,5p' "src/app.ts"`, ctx)).toEqual(["src/app.ts"]);
  });

  it("without a known tree falls back to path-looking tokens", () => {
    expect(bashPaths("cat notes.md other", { cwd: "/r", home: "/h" })).toEqual(["notes.md"]);
  });

  it("never mistakes the command word for a file, but keeps scripts run by path", () => {
    const k = new Set(["test", "test/a.test.ts", "scripts", "scripts/run.sh", "cat"]);
    const c = { cwd: "/r", home: "/h", isKnown: (p: string) => k.has(p) };
    expect(bashPaths("cat test/a.test.ts", c)).toEqual(["test/a.test.ts"]);
    expect(bashPaths("FOO=1 ./scripts/run.sh && npm run build", c)).toEqual(["scripts/run.sh"]);
    expect(bashPaths("npm test -- test/a.test.ts; git -C . status", c)).toEqual(["test/a.test.ts"]);
  });

  it("caps the number of paths", () => {
    const cmd = Array.from({ length: 20 }, (_, i) => `f${i}.ts`).join(" ");
    expect(bashPaths(`cat ${cmd}`, { cwd: "/r", home: "/h" }, 4)).toHaveLength(4);
  });
});
