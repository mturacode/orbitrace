import { posix } from "node:path";
import { OUTSIDE } from "../core/types.js";

export interface PathContext {
  cwd: string;
  home: string;
  /** true when a repo-relative path is a known file or directory */
  isKnown?: (rel: string) => boolean;
}

/** Maps any path an agent mentioned to a repo-relative path, "." for the root, or an OUTSIDE/… bucket. */
export function normalizePath(raw: string, ctx: PathContext, base = ctx.cwd): string {
  let p = raw.trim().replace(/^["'`]|["'`]$/g, "");
  if (p === "~" || p.startsWith("~/")) p = ctx.home + p.slice(1);
  const abs = posix.normalize(posix.isAbsolute(p) ? p : posix.join(base, p)).replace(/\/+$/, "") || "/";
  const root = ctx.cwd.replace(/\/+$/, "");
  if (abs === root) return ".";
  if (abs.startsWith(`${root}/`)) return abs.slice(root.length + 1);
  const parts = abs.split("/").filter(Boolean);
  return `${OUTSIDE}/${parts.slice(-2).join("/") || "/"}`;
}

const SHELL_SPLIT = /"((?:[^"\\]|\\.)*)"|'([^']*)'|([^\s"']+)/g;
const OPERATOR = /^(?:&&|\|\||[|;&<>]|>>|2>&1|2>|&>|\(|\))$/;
const EXT = /\.[A-Za-z0-9]{1,8}$/;
const SUBCOMMAND_TOOLS = new Set(["npm", "pnpm", "yarn", "bun", "npx", "git", "cargo", "go", "make", "docker", "uv", "pip", "dotnet", "gh", "rtk", "deno", "poetry"]);

/**
 * Pulls file and directory paths out of a shell command. Tracks `cd X &&` and `-C X`.
 * When `isKnown` is set, relative candidates must exist in the repo tree; absolute ones
 * outside the repo are kept only if they were written as explicit paths.
 */
export function bashPaths(command: string, ctx: PathContext, limit = 6, base = ctx.cwd): string[] {
  const tokens: string[] = [];
  for (const m of command.matchAll(SHELL_SPLIT)) {
    const tok = m[1] ?? m[2] ?? m[3] ?? "";
    for (const piece of tok.split(/(?<=[;|&])|(?=[;|&])/)) if (piece) tokens.push(piece);
  }
  const found: string[] = [];
  const seen = new Set<string>();
  let cwd = base;
  let commandStart = true;
  let skipSubcommand = false;
  for (let i = 0; i < tokens.length; i++) {
    let tok = tokens[i]!;
    if (OPERATOR.test(tok)) {
      if (!/^[<>]|^2?>|^&>/.test(tok)) commandStart = true;
      continue;
    }
    if (tok === "cd" && commandStart && tokens[i + 1] && !OPERATOR.test(tokens[i + 1]!)) {
      cwd = posix.normalize(posix.isAbsolute(expandHome(tokens[i + 1]!, ctx)) ? expandHome(tokens[i + 1]!, ctx) : posix.join(cwd, tokens[i + 1]!));
      i++;
      continue;
    }
    if (commandStart) {
      // the command word itself (npm, cat, git…) is not a path unless written as one (./run.sh)
      if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(tok)) continue;
      commandStart = false;
      skipSubcommand = SUBCOMMAND_TOOLS.has(tok);
      if (!tok.includes("/")) continue;
    } else if (skipSubcommand && !tok.startsWith("-")) {
      // `npm test`, `cargo build`: the subcommand is a verb, not the test/ or build/ folder
      skipSubcommand = false;
      continue;
    }
    const eq = tok.match(/^--?[\w-]+=(.+)$/);
    if (eq) tok = eq[1]!;
    else if (tok.startsWith("-")) continue;
    tok = tok.replace(/[;,)]+$/, "").replace(/^\(+/, "");
    if (!tok || tok.includes("://") || tok.includes("$") || /^\d+(?:\.\d+)*$/.test(tok)) continue;
    const glob = tok.search(/[*?[{]/);
    if (glob >= 0) {
      const cut = tok.slice(0, glob).lastIndexOf("/");
      if (cut <= 0) continue;
      tok = tok.slice(0, cut);
    }
    const explicit = tok.startsWith("/") || tok.startsWith("~");
    const looksLikePath = tok.includes("/") || EXT.test(tok);
    const rel = normalizePath(tok, ctx, cwd);
    const known = ctx.isKnown ? ctx.isKnown(rel) : looksLikePath;
    const keep = rel.startsWith(OUTSIDE) ? explicit && looksLikePath : known;
    if (!keep || rel === "." || seen.has(rel)) continue;
    seen.add(rel);
    found.push(rel);
    if (found.length >= limit) break;
  }
  return found;
}

function expandHome(p: string, ctx: PathContext): string {
  return p === "~" || p.startsWith("~/") ? ctx.home + p.slice(1) : p;
}
