#!/usr/bin/env bun
/**
 * Leak check: scans every file tracked by git for private data that must not
 * be published (owner's chat ids, local paths, private names, tokens).
 *
 *   bun scripts/leak-check.ts            exit 0 = clean, 1 = matches (CI fails)
 *   LEAK_CHECK_EXTRA=file bun scripts/leak-check.ts
 *       also checks the literal strings in `file` (one per line, # comments),
 *       e.g. your real chat ids; the file stays outside the repo.
 *
 * Matches are printed as file:line and the rule name, never the matched text,
 * so a found token does not end up in CI logs. Word lists are base64 so this
 * file does not match itself; ALLOW holds the public strings that are fine.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";

const b = (s: string) => Buffer.from(s, "base64").toString("utf-8");

/** Public on purpose: author attribution and the repository address. */
const ALLOW: string[] = ["github.com/devladpopov", "@devladpopov", "Vladislav Popov", "-1001234567890"];

const WORDS = ["cG9wb3Y=", "c3RhZGlrYQ==", "c3R1ZHlxYQ==", "Z2VuaWVib3g=", "LmNyZWRz"].map(b);
const PATHS = ["QzpcVXNlcnNcVmxhZA==", "QzovVXNlcnMvVmxhZA==", "L2MvVXNlcnMvVmxhZA==", "XFxVc2Vyc1xcVmxhZA=="].map(b);

interface Rule {
  name: string;
  re: RegExp;
}

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const RULES: Rule[] = [
  { name: "private name", re: new RegExp(WORDS.map(esc).join("|"), "gi") },
  { name: "owner home path", re: new RegExp(PATHS.map(esc).join("|"), "gi") },
  { name: "supergroup id", re: /-100\d{10}\b/g },
  { name: "Telegram bot token", re: /\b\d{8,10}:AA[A-Za-z0-9_-]{33}\b/g },
  { name: "Anthropic key", re: /sk-ant-[A-Za-z0-9_-]{20,}/g },
  { name: "GitHub token", re: /\b(ghp|gho|ghs|ghu|github_pat)_[A-Za-z0-9_]{20,}/g },
];

const extraFile = process.env.LEAK_CHECK_EXTRA;
if (extraFile) {
  if (!existsSync(extraFile)) {
    console.error(`LEAK_CHECK_EXTRA: ${extraFile} not found`);
    process.exit(2);
  }
  const lits = readFileSync(extraFile, "utf-8").split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith("#"));
  if (lits.length) RULES.push({ name: "extra list", re: new RegExp(lits.map(esc).join("|"), "gi") });
}

const SELF = "scripts/leak-check.ts";
const files = execFileSync("git", ["ls-files", "-z"], { encoding: "utf-8" }).split("\0").filter(Boolean);
let hits = 0;
for (const f of files) {
  if (f === SELF || /(^|\/)bun\.lockb?$/.test(f)) continue;
  let buf: Buffer;
  try {
    buf = readFileSync(f);
  } catch {
    continue; // deleted in the working tree
  }
  if (buf.subarray(0, 8000).includes(0)) continue; // binary
  const lines = buf.toString("utf-8").split(/\r?\n/);
  lines.forEach((raw, i) => {
    let line = raw;
    for (const a of ALLOW) line = line.split(a).join(" ");
    for (const r of RULES) {
      r.re.lastIndex = 0;
      if (r.re.test(line)) {
        hits++;
        console.log(`${f}:${i + 1}: ${r.name}`);
      }
    }
  });
}
console.log(hits ? `leak-check: ${hits} match(es) in ${files.length} tracked files` : `leak-check: clean (${files.length} tracked files)`);
process.exit(hits ? 1 : 0);
