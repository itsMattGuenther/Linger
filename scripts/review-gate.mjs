#!/usr/bin/env node
// A fresh review before a pull request is marked ready or merges (#917).
//
// The agent that writes a change also writes its tests and answers
// docs/pr-questions.md, so all three share its blind spots, and most of what
// Greptile caught was exactly that (docs/review-catches.md). A reviewer that
// reads the change cold, without the plan behind it, finds much of it first.
// Claude Code's hook (.claude/settings.json) calls this before `gh pr ready`
// and `gh pr merge`, and it runs `/code-review` in a separate Claude process
// on the pull request's commits, with the questions docs/pr-questions.md asks
// of them. Nobody has to remember to start it. Opening a draft isn't gated
// (#981): a draft is cheap, and the review waits until the change is done.
//
//   node scripts/review-gate.mjs --hook ready|merge   the hook: its JSON on stdin
//   node scripts/review-gate.mjs                      review this branch now
//   node scripts/review-gate.mjs <number>             review pull request <number> now
//
// Each commit is reviewed once. With findings, the hook stops the command and
// hands them to the agent, and the same commit passes the next time: the agent
// fixes what's real and answers what isn't. A new commit gets a review of what
// it adds since the newest reviewed commit it still holds; the whole change
// when it holds none, or took in its base branch (#933). Docs-only changes aren't
// reviewed.
//
// LINGER_REVIEW_LEVEL picks /code-review's level (default high). Tests stand
// in for Claude and gh with LINGER_REVIEWER and LINGER_REVIEW_GH.

import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { partsOf } from "./pr-questions.mjs";

export const ACTIONS = ["ready", "merge"];
export const LEVELS = ["low", "medium", "high", "xhigh", "max"];
export const DEFAULT_LEVEL = "high";

/** Long enough for /code-review at high on a 5,000-line change; the hook's own limit is 40 minutes. */
export const REVIEW_MS = 25 * 60 * 1000;
export const NETWORK_MS = 2 * 60 * 1000;
/** A temporary copy older than this was left by a run that was killed. */
const STALE_MS = 2 * 60 * 60 * 1000;
export const WORKTREE_PREFIX = "linger-review-";
const MOST_QUESTIONS = 20_000;
/** A review's record is kept this long, then deleted, so the folder doesn't grow for ever. */
const KEEP_MS = 30 * 24 * 60 * 60 * 1000;
const HERE = dirname(fileURLToPath(import.meta.url));

/** What the reviewer may do: read the code and the history, never change either. */
export const REVIEWER_TOOLS = [
  "Read", "Grep", "Glob", "Agent",
  "Bash(git diff:*)", "Bash(git log:*)", "Bash(git show:*)", "Bash(git blame:*)",
  "Bash(git merge-base:*)", "Bash(git rev-parse:*)", "Bash(git status:*)",
];

// How the command is read, and what that's for. The gate reads commands
// roughly, on purpose (#981): split at the shell's operators with quotes
// respected, enough to find `gh pr ready` or `gh pr merge`, the pull request
// it names and the folder it runs in, as people and agents write them. It is
// not a sandbox, and never was: whoever means to get past it can as easily
// edit .claude/settings.json. #917's gate read every command as bash does
// (#925), in about 1,100 lines; it couldn't stop a determined agent, and it
// tripped up ordinary commands, so it went. What it still refuses is what
// could merge a commit the review never saw (a push in the same command,
// `--auto`, a merge that doesn't name its pull request, two in one command),
// and the command handed to something it doesn't follow (another program, a
// shell's `-c` text, a substitution). It never follows text into another
// shell: teaching it more bash is how the old reader grew (#981's review
// rounds), so a form it doesn't know either reads as no merge or is stopped.
// Known and accepted: a `cd` in a subshell, `(cd x); gh pr merge 5`, is taken
// as the merge's folder; `git --git-dir d push` isn't seen as a push.

/**
 * A command's simple commands: split at each `;`, `&&`, `||`, `|`, `&`,
 * bracket or line break outside quotes, each a list of words with quotes and
 * escapes taken off. A word is `{ text, plain }`: `plain` is false when a `$`
 * or a backtick outside single quotes leaves part of it to the shell. A
 * here-document's body is data, and skipped once its end line is found: it's
 * how a file gets written, and a pull request's text names these commands.
 * With no end line it wasn't one (a shift, `1<<2`), and what follows is read.
 * A body whose end word isn't quoted, with a substitution in it, comes back
 * as one word that isn't plain, since bash runs what's in it. Rough on
 * purpose: no text is followed into another shell.
 */
export function commandsIn(source) {
  const commands = [];
  let words = [];
  let word = null;
  let quote = null;
  const heredocs = [];
  const start = () => (word ??= { text: "", plain: true });
  const endWord = () => {
    if (word) words.push(word);
    word = null;
  };
  const endCommand = () => {
    endWord();
    if (words.length) commands.push(words);
    words = [];
  };
  for (let at = 0; at < source.length; at += 1) {
    const char = source[at];
    if (quote === "'") {
      if (char === "'") quote = null;
      else word.text += char;
    } else if (quote === '"') {
      if (char === '"') quote = null;
      else if (char === "\\" && '"\\$`'.includes(source[at + 1] ?? "\n")) word.text += source[(at += 1)];
      else {
        if (char === "$" || char === "`") word.plain = false;
        word.text += char;
      }
    } else if (char === "\\") {
      at += 1;
      if (at < source.length && source[at] !== "\n") start().text += source[at];
    } else if (char === "'" || char === '"') {
      start();
      quote = char;
    } else if (char === "#" && !word) {
      while (at + 1 < source.length && source[at + 1] !== "\n") at += 1;
    } else if (char === " " || char === "\t") {
      endWord();
    } else if (source.startsWith("<<<", at)) {
      // A here-string: the next word is its text, on this line.
      start().text += "<<<";
      at += 2;
    } else if (source.startsWith("<<", at)) {
      // A here-document opens: its body starts on the next line, up to the
      // line that is its end word alone (tabs before it allowed with `<<-`).
      const head = /^<<(-?)[ \t]*(?:'([^'\n]*)'|"([^"\n]*)"|(\\?[^\s;&|()<>]+))?/.exec(source.slice(at));
      const end = head[2] ?? head[3] ?? head[4]?.replace(/["'\\]/g, "");
      if (end !== undefined) heredocs.push({ end, tabs: head[1] === "-", runs: head[4] !== undefined && !/["'\\]/.test(head[4]) });
      endWord();
      at += head[0].length - 1;
    } else if (char === "\n") {
      endCommand();
      for (const { end, tabs, runs } of heredocs.splice(0)) {
        const body = [];
        let to = at;
        let closed = false;
        while (to < source.length && !closed) {
          const next = source.indexOf("\n", to + 1);
          const line = source.slice(to + 1, next === -1 ? source.length : next);
          to = next === -1 ? source.length : next;
          closed = (tabs ? line.replace(/^\t+/, "") : line) === end;
          if (!closed) body.push(line);
        }
        if (!closed) break;
        at = to;
        // Escaped, `\$(` and `` \` `` are text in the body; the rest runs.
        const live = body.join("\n").replace(/\\[\\$`]/g, "");
        if (runs && /\$\(|`/.test(live)) commands.push([{ text: live, plain: false }]);
      }
    } else if (char === "&" && (/[<>]$/.test(word?.text ?? "") || source[at + 1] === ">")) {
      // `2>&1` and `&>file` send output somewhere; they don't end the command.
      start().text += char;
    } else if (";&|()".includes(char)) {
      endCommand();
    } else {
      if (char === "$" || char === "`") start().plain = false;
      start().text += char;
    }
  }
  endCommand();
  return commands;
}

/** gh's flags that take a value, for each command it guards. */
const VALUED = {
  ready: ["-R", "--repo"],
  merge: ["-R", "--repo", "-b", "--body", "-F", "--body-file", "-t", "--subject", "-A", "--author-email", "--match-head-commit"],
};
/** Words before a command that run nothing of their own. */
const LEADING = new Set(["!", "{", "if", "elif", "then", "else", "while", "until", "do", "time", "command"]);
/** Shells, whose `-c` text runs as commands the gate doesn't follow. */
const SHELLS = new Set(["bash", "sh", "zsh", "dash", "ksh", "fish", "pwsh", "powershell"]);
/** A program's plain name, whatever folder it's run from, without `.exe`. */
const nameOf = (word) => word.text.split(/[/\\]/).pop().replace(/\.exe$/i, "");
const isGh = (word) => nameOf(word) === "gh";

/** git's subcommand: its first word that isn't an option, past `-C <dir>` and `-c <setting>`. */
function gitCommand(args) {
  for (let at = 0; at < args.length; at += 1) {
    const { text } = args[at];
    if (text === "-C" || text === "-c") at += 1;
    else if (!text.startsWith("-")) return text;
  }
  return null;
}
/** A setting before a command: `GH_REPO=o/r gh pr merge 5`. */
const SETTING = /^[A-Za-z_]\w*=/;
/** A redirection, its target joined on (`2>/dev/null`) or the next word (`> log`). */
const REDIRECT = /^\d*(?:&>>?|>>?|<<?<?|>&|<&|>\|)/;
/** Whether pflag reads a boolean flag's value, if it has one, as on. */
const on = (value) => value === null || !/^(?:false|f|0)$/i.test(value);

const stop = (why) => ({ fail: why });

/**
 * Whether a command, its program the word at `program`, hands
 * `gh pr <action>` to something the gate doesn't
 * read: another program (`timeout`, `xargs`), a substitution or a
 * here-document's body (one word the shell still expands), or a shell's
 * `-c` text. The gate never follows the text in, so it asks for the plain
 * form instead.
 */
function hides(words, program, action) {
  const named = new RegExp(`\\bgh(?:\\.exe)?\\s+pr\\s+${action}\\b`);
  const shell = words.findIndex((word) => SHELLS.has(nameOf(word)));
  return words.some((word, index) =>
    (index !== program && isGh(word) && words[index + 1]?.text === "pr" && words[index + 2]?.text === action)
    || (!word.plain && named.test(word.text))
    || (shell !== -1 && index > shell && /^-(?:[a-z]*c[a-z]*|command)$/i.test(words[index - 1].text) && named.test(word.text)));
}

/**
 * What a command asks of `gh pr <action>`: the folders it changes to first,
 * which pull request (`selector`; for ready, null means the branch's own) and
 * another repository if it names one. Null when it doesn't run that command,
 * or runs it in a way that changes nothing (`--help`, `ready --undo`);
 * `{ fail }` with why when the gate can't tell which pull request it is, or
 * the command could merge a commit the review never saw.
 */
export function readCommand(command, action) {
  if (!ACTIONS.includes(action)) throw new Error(`unknown action ${action}`);
  const dirs = [];
  let found = null;
  let pushes = false;
  let hidden = false;
  for (const words of commandsIn(command)) {
    const settings = new Map();
    let at = 0;
    for (; at < words.length; at += 1) {
      const { text, plain } = words[at];
      if (SETTING.test(text)) settings.set(text.slice(0, text.indexOf("=")), { text: text.slice(text.indexOf("=") + 1), plain });
      else if (!LEADING.has(text)) break;
    }
    const [program, ...args] = words.slice(at);
    hidden ||= hides(words, at, action);
    if (!program) continue;
    if (nameOf(program) === "git" && gitCommand(args) === "push") pushes = true;
    if (isGh(program) && args[0]?.text === "pr" && args[1]?.text === action) {
      if (found) return stop(`it runs \`gh pr ${action}\` more than once; run each on its own`);
      found = { settings, args: args.slice(2) };
    } else if (!found && program.text === "cd") {
      dirs.push(args[0] ?? { text: "~", plain: true });
    }
  }
  if (hidden) return stop(`\`gh pr ${action}\` is run by something the gate doesn't read (another program, a substitution or a shell's -c text); run it as a command of its own`);
  if (!found) return null;

  const positional = [];
  let repo = found.settings.get("GH_REPO") ?? null;
  let auto = false;
  let undo = false;
  let help = false;
  const { args } = found;
  for (let at = 0; at < args.length; at += 1) {
    const { text, plain } = args[at];
    const redirect = REDIRECT.exec(text);
    if (redirect) {
      if (redirect[0] === text) at += 1;
      continue;
    }
    const equals = text.startsWith("--") ? text.indexOf("=") : -1;
    const flag = equals > 0 ? text.slice(0, equals) : text;
    const inline = equals > 0 ? text.slice(equals + 1) : null;
    if (VALUED[action].includes(flag)) {
      const value = inline !== null ? { text: inline, plain } : args[(at += 1)] ?? { text: "", plain: false };
      if (flag === "-R" || flag === "--repo") repo = value;
    } else if (/^-[A-Za-z]./.test(text) && VALUED[action].includes(text.slice(0, 2))) {
      // A short flag with its value joined on: `-Ro/r`.
      if (text.startsWith("-R")) repo = { text: text.slice(2), plain };
    } else if (flag === "--auto") auto = on(inline);
    else if (flag === "--undo") undo = on(inline);
    else if (flag === "-h" || flag === "--help") help = on(inline);
    else if (!text.startsWith("-")) positional.push(args[at]);
  }
  if (help || (action === "ready" && undo)) return null;

  const unread = (word) => Boolean(word) && !word.plain;
  if (dirs.some(unread)) return stop("the folder it runs in can't be read");
  if (unread(repo) || repo?.text === "") return stop("which repository it names can't be read");
  if (positional.some(unread)) return stop(`which pull request \`gh pr ${action}\` is for can't be read`);
  if (positional.length > 1) return stop(`it names more than one pull request after \`gh pr ${action}\``);
  const selector = positional[0] ?? null;
  if (action === "merge") {
    if (auto) return stop("`--auto` merges commits pushed after the review");
    if (pushes) return stop("a push in the same command can change the pull request after the review; push first, on its own");
    // Named, so nothing earlier in the command (a `git switch`) changes which
    // pull request gh picks from the branch.
    if (selector === null) return stop("name the pull request: `gh pr merge <number>`");
  }
  const read = { action, dirs: dirs.map((word) => word.text), selector: selector?.text ?? null, repo: repo?.text ?? null };
  // A pull request's address names its repository too.
  const named = /github\.com\/([^/\s]+\/[^/\s]+)\/pull\/\d+/i.exec(read.selector ?? "");
  if (named) {
    if (read.repo && normalRepo(read.repo) !== normalRepo(named[1])) return stop("its pull request's address and `--repo` name different repositories");
    read.repo = named[1];
  }
  return read;
}

/** owner/name as gh takes it (`owner/name`, `github.com/owner/name`, an address), lowercased. */
const normalRepo = (repo) => repo.toLowerCase().replace(/^(?:https?:\/\/)?(?:www\.)?github\.com\//, "").replace(/\.git$/, "").replace(/\/+$/, "");

/**
 * The reviewer's last line says whether it found anything. Without that
 * line, only an answer that is nothing but `(none)` or an empty list of
 * findings is clean; anything else is read as findings.
 */
export function verdict(text) {
  const all = String(text ?? "").trim();
  const last = all.split("\n").pop() ?? "";
  const said = /^\W*REVIEW:\s*(clean|findings)\W*$/i.exec(last.trim());
  if (said) return said[1].toLowerCase() === "clean" ? "clean" : "findings";
  const bare = all.replace(/^```(?:json)?\s*|\s*```$/g, "").trim();
  return bare === "[]" || bare === "(none)" ? "clean" : "findings";
}

/** The owner/name a GitHub remote address names, or null. */
export function repoOf(url) {
  // The last two parts of the path, whatever the host: an SSH alias
  // (`git@github-work:owner/name`) names the same repository. A local path
  // names none.
  const match = /^(?:[\w+.-]+:\/\/[^/]+\/|[^/\s@:]+@[^/\s:]+:|[^/\s:]+:(?!\/\/))(?:[^\s]*\/)?([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/i.exec(url ?? "");
  return match ? `${match[1]}/${match[2]}`.toLowerCase() : null;
}

/** What the reviewer is told besides `/code-review`'s own recipe. */
export function instructions({ base, head, questions, since = null }) {
  return [
    since
      ? `You are reviewing the latest commits of a change before it is proposed or merged, for an agent that will fix what you find. The change so far (${base}...${since}) was reviewed already, and its findings were handed to the author. Review what ${since}...${head} changes, and what those changes do to code they didn't change (a new caller of an old function, say); don't report again what these commits neither touch nor affect.`
      : `You are reviewing a change to this repository before it is proposed or merged, for an agent that will fix what you find. The change is the commits ${base}...${head}; review only what they change.`,
    "Besides your own review, check the change against the project's questions below, which come from mistakes earlier reviews caught. Where the change fails one, that is a finding.",
    "End your final message with one line on its own: `REVIEW: clean` if you report no findings, or `REVIEW: findings` if you report any.",
    questions ? `\n${questions}` : "",
  ].join("\n");
}

export function reviewerArgs({ level, base, head, questions, since = null }) {
  return [
    "-p", `/code-review ${level} ${since ?? base}...${head}`,
    "--output-format", "json",
    "--no-session-persistence",
    // The user's own settings only, and no MCP servers: a pull request's
    // .claude/ mustn't add hooks, permissions or servers to its own review.
    "--setting-sources", "user",
    "--strict-mcp-config",
    "--permission-mode", "dontAsk",
    "--allowedTools", ...REVIEWER_TOOLS,
    "--append-system-prompt", instructions({ base, head, questions, since }),
  ];
}

const short = (sha) => sha.slice(0, 10);

function git(cwd, args, options = {}) {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], ...options }).trim();
}

/** Git's output, or null when it fails. Output can be empty on success: ask `gitOk` whether it worked. */
function tryGit(cwd, args, options) {
  try { return git(cwd, args, options); } catch { return null; }
}

const gitOk = (cwd, args, options) => tryGit(cwd, args, options) !== null;

/** The folder a command runs in: the hook's, then each `cd` in turn, as the shell would. */
export function folderOf(cwd, dirs, home = process.env.HOME ?? "") {
  return dirs.reduce((dir, next) => {
    const expanded = next === "~" ? home : next.startsWith("~/") ? join(home, next.slice(2)) : next;
    return isAbsolute(expanded) ? expanded : resolve(dir, expanded);
  }, cwd);
}

/**
 * Each remote and the GitHub repository it names. The addresses as
 * configured: `remote get-url` hands back what an insteadOf rewrites one
 * to, which needn't name the repository.
 */
function remotesOf(top) {
  const lines = (tryGit(top, ["config", "--get-regexp", String.raw`^remote\..*\.url$`]) ?? "").split("\n").filter(Boolean);
  return lines.map((line) => {
    const [key, url] = line.split(/\s+/, 2);
    return { name: key.slice("remote.".length, -".url".length), repo: repoOf(url) };
  });
}

/**
 * The change to review: its folder's repository, the remote its pull
 * request goes to, the head commit, the base branch and the pull request's
 * number when there is one. Null when there's nothing for this gate here:
 * another repository, or a pull request already merged or closed.
 */
function target(read, cwd) {
  const dir = folderOf(cwd, read.dirs);
  if (!existsSync(dir)) throw new Error(`the folder it runs in, ${dir}, isn't there`);
  const top = tryGit(dir, ["rev-parse", "--show-toplevel"]);
  if (!top) return null;
  // The gate is this repository's rule: a repository that doesn't carry it isn't gated.
  if (!existsSync(join(top, "scripts", "review-gate.mjs"))) return null;
  // This project is any repository a remote names, or one of the same name
  // (a fork of it, or it from a fork). Another project isn't gated.
  const remotes = remotesOf(top);
  const ours = (repo) => remotes.some((each) => each.repo && (each.repo === repo || each.repo.split("/")[1] === repo.split("/")[1]));
  // Where the pull request's commits are fetched from: the remote that names
  // its repository, or else the repository's address.
  const sourceOf = (repo) => remotes.find((each) => each.repo === repo)?.name ?? `https://github.com/${repo}.git`;
  if (read.action === "branch") {
    // By hand, before there's a pull request: the branch the folder is on,
    // against main where it would go, upstream's if there is one, as from a
    // fork, else origin's.
    const head = git(top, ["rev-parse", "HEAD"]);
    const source = remotes.some((each) => each.name === "upstream") ? "upstream" : "origin";
    return { top, source, head, base: "main", number: null };
  }
  if (read.repo && !ours(normalRepo(read.repo))) return null;
  const pr = viewPr(read, top);
  if (!/^[0-9a-f]{40}$/.test(pr.headRefOid ?? "") || !Number.isInteger(pr.number)) throw new Error("gh's answer about the pull request can't be read");
  // The repository from gh's own answer, so it's the one gh will act on,
  // whatever its default or the remotes' names.
  const named = /github\.com\/([^/\s]+\/[^/\s]+)\/pull\/\d+/i.exec(pr.url ?? "");
  if (!named) throw new Error("gh's answer doesn't say which repository the pull request is in");
  const repo = normalRepo(named[1]);
  if (!ours(repo)) return null;
  if (pr.state && pr.state !== "OPEN") return null;
  const source = sourceOf(repo);
  if (!gitOk(top, ["cat-file", "-e", `${pr.headRefOid}^{commit}`])) {
    tryGit(top, ["fetch", "--quiet", source, `refs/pull/${pr.number}/head`], { timeout: NETWORK_MS });
    if (!gitOk(top, ["cat-file", "-e", `${pr.headRefOid}^{commit}`])) throw new Error(`couldn't fetch pull request ${pr.number}'s commit ${short(pr.headRefOid)} from ${source}`);
  }
  return { top, source, head: pr.headRefOid, base: pr.baseRefName || "main", number: pr.number };
}

/** What gh says of the pull request a ready or merge is about. */
function viewPr(read, top) {
  const gh = process.env.LINGER_REVIEW_GH || "gh";
  const args = ["pr", "view", ...(read.selector ? [read.selector] : []), ...(read.repo ? ["--repo", read.repo] : []), "--json", "number,headRefOid,baseRefName,state,url"];
  try {
    return JSON.parse(execFileSync(gh, args, { cwd: top, encoding: "utf8", timeout: NETWORK_MS, stdio: ["ignore", "pipe", "pipe"] }));
  } catch (error) {
    throw new Error(`gh couldn't say which pull request this is (${String(error.stderr || error.message).trim().split("\n")[0]})`);
  }
}

/**
 * A review's record: one per head commit and base branch, since another
 * base is another change. Each character a file name might not hold is
 * spelled out (`%2f;`), `%` too, so two names never share a record.
 */
export function recordName(head, base) {
  return `${head}-${base.replace(/[^\w.-]/g, (character) => `%${character.codePointAt(0).toString(16)};`)}.json`;
}

function markerPath(top, head, base) {
  const common = git(top, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
  return join(common, "linger-review", recordName(head, base));
}

function saveMarker(path, record) {
  mkdirSync(join(path, ".."), { recursive: true });
  const temp = `${path}.${process.pid}.tmp`;
  writeFileSync(temp, `${JSON.stringify(record, null, 2)}\n`);
  renameSync(temp, path);
}

/**
 * The newest earlier review this change builds on: the change's own line of
 * commits (not a branch merged into it), newest first, until one has a
 * record for the same base branch, made from the same point on it, at this
 * level or a stricter one, and not past keeping. Null when there's none: a
 * rebase or an amend that left no reviewed commit, or a branch that took in
 * its base since, which no earlier review saw.
 */
function lastReviewed(top, records, { baseName, base, head, level }) {
  // Only this change's commits are looked up, so the records kept for every
  // other branch are never read.
  const mine = (tryGit(top, ["rev-list", "--first-parent", head, `^${base}`]) ?? "").split("\n").filter(Boolean);
  for (const commit of mine) {
    const path = join(records, recordName(commit, baseName));
    let record;
    try {
      if (Date.now() - statSync(path).mtimeMs > KEEP_MS) continue;
      record = JSON.parse(readFileSync(path, "utf8"));
    } catch { continue; }
    if (record?.head !== commit || record.base !== base) continue;
    // A lighter review than this one doesn't stand in for it.
    if (LEVELS.indexOf(record.level) < LEVELS.indexOf(level)) continue;
    return commit;
  }
  return null;
}

/** A path as git lists it: real (a Mac's /var is /private/var) and with / between its parts. */
const plain = (path) => {
  let real = path;
  try { real = realpathSync(path); } catch { /* gone */ }
  return real.replace(/\\/g, "/");
};

/** Copies a killed run left behind, which its own clean-up never reached, and records past keeping. */
function clearStale(top, records) {
  const temp = `${plain(tmpdir()).replace(/\/+$/, "")}/`;
  const list = tryGit(top, ["worktree", "list", "--porcelain"]) ?? "";
  for (const line of list.split("\n")) {
    if (!line.startsWith("worktree ")) continue;
    const path = line.slice("worktree ".length);
    if (!basename(path).startsWith(WORKTREE_PREFIX) || !plain(path).startsWith(temp)) continue;
    let old = true;
    try { old = Date.now() - statSync(path).mtimeMs > STALE_MS; } catch { /* gone: prune takes it */ }
    if (old) tryGit(top, ["worktree", "remove", "--force", path]);
  }
  tryGit(top, ["worktree", "prune"]);
  let names = [];
  try { names = readdirSync(records); } catch { /* none yet */ }
  for (const name of names) {
    try {
      if (Date.now() - statSync(join(records, name)).mtimeMs > KEEP_MS) rmSync(join(records, name), { force: true });
    } catch { /* gone meanwhile */ }
  }
}

/**
 * The questions docs/pr-questions.md asks of this change. The script is the
 * gate's own, run on the copy: a pull request's own scripts are never run,
 * since merging somebody's pull request mustn't run their code first.
 */
function questionsFor(dir, base) {
  const script = join(HERE, "pr-questions.mjs");
  let out;
  try {
    out = execFileSync(process.execPath, [script, base], { cwd: dir, encoding: "utf8", timeout: NETWORK_MS, stdio: ["ignore", "pipe", "pipe"] });
  } catch (error) {
    // A review without them would look like one with them: stop instead.
    throw new Error(`the project's questions couldn't be read (${String(error.stderr || error.message).trim().split("\n").pop()})`);
  }
  return out.length > MOST_QUESTIONS ? `${out.slice(0, MOST_QUESTIONS)}\n…` : out;
}

/**
 * The program that reviews: the Claude that's running, when it's Claude's
 * own program (installed through npm, CLAUDE_CODE_EXECPATH can be node), or
 * `claude`. Tests stand in for it with LINGER_REVIEWER.
 */
export function reviewerCommand(env = process.env) {
  const running = env.CLAUDE_CODE_EXECPATH;
  const name = running?.split(/[\\/]/).pop() ?? "";
  return env.LINGER_REVIEWER || (/^claude(?:\.exe)?$/i.test(name) ? running : "claude");
}

/** Runs the reviewer in `dir` and hands back its words, or throws why it couldn't. */
function runReviewer(dir, { level, base, head, since, questions }) {
  const command = reviewerCommand();
  const result = spawnSync(command, reviewerArgs({ level, base, head, since, questions }), {
    cwd: dir,
    encoding: "utf8",
    timeout: REVIEW_MS,
    maxBuffer: 64 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, LINGER_COLD_REVIEW: "1" },
  });
  if (result.error) throw new Error(result.error.code === "ETIMEDOUT" ? `it didn't finish in ${REVIEW_MS / 60000} minutes` : `\`${command}\` couldn't start (${result.error.message})`);
  if (result.status !== 0) throw new Error(`it stopped with status ${result.status}${result.stderr ? `: ${result.stderr.trim().split("\n").pop()}` : ""}`);
  let answer;
  try { answer = JSON.parse(result.stdout); } catch { throw new Error("its answer wasn't the JSON it was asked for"); }
  if (answer.is_error || typeof answer.result !== "string") throw new Error(`it reported an error (${answer.subtype ?? "no result"})`);
  return answer.result;
}

/**
 * Reviews `found` once per head commit. Answers `{ ran: false, why }` when
 * there was nothing to review or it was reviewed before, and
 * `{ ran: true, verdict, text, head, base, since }` after a review: `since`
 * is the earlier review's commit when only what came after it was
 * reviewed, null when the whole change was.
 */
export function review(found, { level = DEFAULT_LEVEL } = {}) {
  const marker = markerPath(found.top, found.head, found.base);
  if (existsSync(marker)) return { ran: false, why: "reviewed before", marker };
  // The base branch as it is where the pull request goes, fetched if it's
  // newer than what's here; offline, the last fetched copy of it.
  const listed = (tryGit(found.top, ["ls-remote", found.source, `refs/heads/${found.base}`], { timeout: NETWORK_MS }) ?? "").split(/\s/)[0];
  let baseRef = null;
  if (/^[0-9a-f]{40}$/.test(listed)) {
    if (!gitOk(found.top, ["cat-file", "-e", `${listed}^{commit}`])) tryGit(found.top, ["fetch", "--quiet", found.source, `refs/heads/${found.base}`], { timeout: NETWORK_MS });
    if (gitOk(found.top, ["cat-file", "-e", `${listed}^{commit}`])) baseRef = listed;
  }
  baseRef ??= [`${found.source}/${found.base}`, found.base].find((ref) => gitOk(found.top, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]));
  if (!baseRef) throw new Error(`couldn't find ${found.base} on ${found.source}`);
  const base = tryGit(found.top, ["merge-base", baseRef, found.head]);
  if (!base) throw new Error(`couldn't find where ${short(found.head)} left ${found.base}`);
  if (base === found.head) return { ran: false, why: "nothing to review" };
  // After the first review, a new commit is reviewed for what it adds
  // (#933). A fresh reviewer always finds something in a whole change: 84
  // whole-change reviews in a day all had findings, so rounds never ended.
  const since = lastReviewed(found.top, dirname(marker), { baseName: found.base, base, head: found.head, level });
  const from = since ?? base;
  // Each side of a rename, as ci-scope reads them: code moved into docs/
  // is still a code change.
  const paths = git(found.top, ["diff", "--name-only", "--no-renames", from, found.head]).split("\n").filter(Boolean);
  if (paths.every((path) => partsOf(path).length === 0)) return { ran: false, why: since ? "docs only since the last review" : "docs only" };

  // Always a clean copy of the commit, never the folder: what's uncommitted
  // there isn't in the pull request, and mustn't be reviewed as if it were.
  let copy = null;
  try {
    clearStale(found.top, dirname(marker));
    copy = mkdtempSync(join(tmpdir(), WORKTREE_PREFIX));
    git(found.top, ["worktree", "add", "--quiet", "--detach", copy, found.head]);
    // The whole change's questions: the reviewer is asked what new commits
    // do to the code they didn't change, too.
    const text = runReviewer(copy, { level, base, head: found.head, since, questions: questionsFor(copy, base) });
    const said = verdict(text);
    saveMarker(marker, { head: found.head, base, since, level, verdict: said, at: new Date().toISOString(), text });
    return { ran: true, verdict: said, text, head: found.head, base, since };
  } finally {
    if (copy) {
      tryGit(found.top, ["worktree", "remove", "--force", copy]);
      rmSync(copy, { recursive: true, force: true });
      tryGit(found.top, ["worktree", "prune"]);
    }
  }
}

function levelFromEnv() {
  const level = process.env.LINGER_REVIEW_LEVEL || DEFAULT_LEVEL;
  if (!LEVELS.includes(level)) throw new Error(`LINGER_REVIEW_LEVEL is ${level}; it can be ${LEVELS.join(", ")}`);
  return level;
}

const VERB = { ready: "is marked ready", merge: "merges" };

/** The hook: reads Claude Code's JSON, and answers 0 to let the command run or 2 with why to stop it. */
export function hook(action, input) {
  if (process.env.LINGER_COLD_REVIEW) return { code: 0 };
  const command = input?.tool_input?.command;
  if (typeof command !== "string") return { code: 0 };
  const read = readCommand(command, action);
  if (read === null) return { code: 0 };
  if (read.fail) {
    return {
      code: 2,
      message: `Stopped before review: ${read.fail}. A fresh review runs before a pull request ${VERB[action]} (#917, docs/handbook.md). Run it plainly, as in \`gh pr ${action} <number>\`, after any push.`,
    };
  }
  let found;
  let done;
  try {
    found = target(read, input.cwd ?? process.cwd());
    if (!found) return { code: 0 };
    done = review(found, { level: levelFromEnv() });
  } catch (error) {
    return {
      code: 2,
      message: `Stopped: the fresh review that runs before a pull request ${VERB[action]} couldn't run: ${error.message}. Nothing was reviewed. Try again; if it keeps failing, tell the person you're working for. \`node scripts/review-gate.mjs\` runs it by hand.`,
    };
  }
  if (!done.ran || done.verdict === "clean") {
    // A review takes minutes, and a push meanwhile would merge a commit it
    // never saw. Asked again now, the gap is the moment before gh runs.
    if (done.ran && found.number !== null) {
      let now;
      try { now = viewPr(read, found.top).headRefOid; } catch (error) {
        return { code: 2, message: `Stopped: after the review, ${error.message}. Run the command again.` };
      }
      if (now !== found.head) {
        return { code: 2, message: `Stopped: pull request ${found.number} changed during the review (${short(found.head)} was reviewed; it's at ${short(String(now))} now). Run the command again to review what's there.` };
      }
    }
    return done.ran ? { code: 0, note: `A fresh review of ${short(done.head)} found nothing.` } : { code: 0 };
  }
  return {
    code: 2,
    message: [
      `Stopped: a fresh review of ${short(done.head)} (the changes since ${short(done.since ?? done.base)}) found something before this pull request ${VERB[action]}.`,
      "Fix what's real and run the command again: a new commit gets a review of what it adds. This commit passes as it is, so a finding you judge wrong doesn't hold you up; say why in the pull request. Its Tests section says what the review found and what you did. After three rounds, only a real bug in what the pull request changes holds it up (docs/handbook.md).",
      "",
      done.text.trim(),
    ].join("\n"),
  };
}

function main(argv) {
  if (argv[0] === "--hook") {
    const action = argv[1];
    // A session started before #981 still runs the hook for `gh pr create`.
    // Opening a pull request isn't reviewed now, so it lets it through.
    if (action === "create") return;
    if (!ACTIONS.includes(action)) {
      process.stderr.write(`review-gate: --hook takes ${ACTIONS.join(", ")}\n`);
      process.exitCode = 2;
      return;
    }
    let input;
    try { input = JSON.parse(readFileSync(0, "utf8")); } catch {
      process.stderr.write("review-gate: the hook's input wasn't JSON, so the command was stopped.\n");
      process.exitCode = 2;
      return;
    }
    const answer = hook(action, input);
    if (answer.message) process.stderr.write(`${answer.message}\n`);
    if (answer.note) process.stdout.write(`${JSON.stringify({ systemMessage: answer.note })}\n`);
    process.exitCode = answer.code;
    return;
  }

  // By hand: this branch, or a pull request by number.
  const selector = argv[0];
  if (selector !== undefined && !/^\d+$/.test(selector)) {
    process.stderr.write("usage: node scripts/review-gate.mjs [<pull request number>]\n");
    process.exitCode = 2;
    return;
  }
  const read = selector ? { action: "merge", dirs: [], selector, repo: null } : { action: "branch", dirs: [], selector: null, repo: null };
  const found = target(read, process.cwd());
  if (!found) {
    console.log("Nothing to review here: not this repository, or the pull request isn't open.");
    return;
  }
  const done = review(found, { level: levelFromEnv() });
  if (!done.ran) {
    console.log(done.why === "reviewed before" ? `${short(found.head)} was reviewed before:\n\n${JSON.parse(readFileSync(done.marker, "utf8")).text}` : `Nothing to review: ${done.why}.`);
    return;
  }
  console.log(done.text.trim());
  process.exitCode = done.verdict === "clean" ? 0 : 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`review-gate: ${error.message}\n`);
    process.exitCode = 2;
  }
}
