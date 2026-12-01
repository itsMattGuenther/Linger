// The fresh review before a pull request is marked ready or merges (#917,
// #981): the hook stops a command whose commit a review found something in,
// hands the findings over, lets the same commit through the next time, and
// stops a merge it can't tie to the commit it reviewed. Opening a draft isn't
// gated. Claude and gh are stood in for; real git repositories are made in a
// temporary folder.

import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { ACTIONS, NETWORK_MS, REVIEW_MS, WORKTREE_PREFIX, commandsIn, folderOf, readCommand, recordName, repoOf, reviewerArgs, reviewerCommand, verdict } from "./review-gate.mjs";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const GATE = fileURLToPath(new URL("./review-gate.mjs", import.meta.url));
const URL_OF = "https://github.com/test/linger.git";

test("reads which pull request, folder and repository a command is about", () => {
  const table = [
    ["ready", "gh pr ready", { dirs: [], selector: null, repo: null }],
    ["ready", "gh pr ready 12", { selector: "12" }],
    ["ready", "cd /x/y && gh pr ready 12", { dirs: ["/x/y"] }],
    ["ready", 'cd "/x/a b" && cd sub && gh pr ready', { dirs: ["/x/a b", "sub"] }],
    ["ready", "cd x &&\ngh pr ready 3", { dirs: ["x"], selector: "3" }],
    // Marking ready after a push is fine: the merge reviews what comes after.
    ["ready", "git push && gh pr ready 3", { selector: "3" }],
    ["ready", "GH_REPO=o/r gh pr ready", { repo: "o/r" }],
    ["ready", "gh pr ready 3 -R o/r", { repo: "o/r" }],
    ["ready", "gh pr ready 3 --repo=o/r", { repo: "o/r" }],
    ["ready", "gh pr ready 3 -Ro/r", { repo: "o/r" }],
    ["merge", "gh pr merge 912 --squash --admin", { selector: "912" }],
    ["merge", "gh pr merge 912 --squash --admin # after", { selector: "912" }],
    ["merge", 'gh pr merge 912 --squash --body "$(cat x)"', { selector: "912" }],
    ["merge", "gh pr merge 912 -R o/r --body-file m.txt", { selector: "912", repo: "o/r" }],
    // A flag's value is read with it, so a body or subject that looks like a flag is text.
    ["merge", "gh pr merge 5 --subject '--auto' --squash", { selector: "5" }],
    ["merge", "gh pr merge 5 -t '-R x' -b '--repo=other/project'", { selector: "5", repo: null }],
    ["merge", "gh pr merge https://github.com/o/r/pull/9 --admin", { selector: "https://github.com/o/r/pull/9", repo: "o/r" }],
    ["merge", "gh pr merge https://github.com/o/r/pull/9 -R O/R", { repo: "o/r" }],
    // A flag in the next command isn't this command's.
    ["merge", "gh pr merge 912 --squash && gh issue comment 5 -R o/site --body x", { selector: "912", repo: null }],
    ["merge", "cd /w && gh pr merge 5 --squash && git pull", { selector: "5", dirs: ["/w"] }],
    ["merge", "(cd /w && gh pr merge 5)", { selector: "5", dirs: ["/w"] }],
    // A redirection is the shell's, not one of gh's words.
    ["merge", "gh pr merge 5 --squash --admin 2>&1 | tail -3", { selector: "5" }],
    ["merge", "gh pr merge 5 2>/dev/null", { selector: "5" }],
    ["merge", "gh pr merge 5 > log.txt", { selector: "5" }],
    ["merge", "gh pr merge 5 &>log.txt", { selector: "5" }],
    ["merge", "gh pr merge 5 --auto=false", { selector: "5" }],
    ["merge", "/usr/bin/gh pr merge 5", { selector: "5" }],
    // A here-document before it is data; the command after it is read.
    ["merge", "cat > m.txt <<'EOF'\ngh pr merge 1\nEOF\ngh pr merge 5 --body-file m.txt", { selector: "5" }],
    // A here-string or a shift isn't a here-document, so what follows is still read.
    ["merge", "jq . <<< \"$json\"\ngh pr merge 5 --squash", { selector: "5" }],
    ["merge", "x=$((1<<2)); y=$(( 3 << 1 ))\ngh pr merge 5", { selector: "5" }],
    // Brackets that close with one `)` are subshells, not arithmetic.
    ["merge", "((cd /w && gh pr merge 5 --squash) || echo failed)", { selector: "5", dirs: ["/w"] }],
    // After a keyword it's read too.
    ["merge", "if gh pr merge 5 --squash; then echo ok; fi", { selector: "5" }],
    ["merge", "while ! gh pr merge 5; do sleep 9; done", { selector: "5" }],
    ["merge", "gh pr merge 5 --squash --help=false", { selector: "5" }],
    // A substitution it reads plainly, since the brackets split it.
    ["merge", "out=$(gh pr merge 5 --squash)", { selector: "5" }],
    // git's own words aren't a push: only its subcommand is.
    ["merge", "git stash push -m wip && git log --grep push && gh pr merge 5", { selector: "5" }],
  ];
  for (const [action, command, want] of table) {
    const read = readCommand(command, action);
    assert.ok(read && !read.fail, `${command}: ${JSON.stringify(read)}`);
    for (const [key, value] of Object.entries(want)) assert.deepEqual(read[key], value, `${command}: ${key}`);
  }
});

test("a command that isn't one leaves the gate out", () => {
  for (const [action, command] of [
    ["ready", "gh pr view 1"],
    ["ready", "git status"],
    // Opening a draft isn't gated (#981), however it's written.
    ["ready", "gh pr create --draft --title t --body-file b.md"],
    ["ready", "git push -u origin HEAD && gh pr create --draft -t t"],
    ["merge", "gh pr create --draft --title t"],
    ["ready", "gh pr ready 12 --undo"],
    ["merge", "gh pr merge -h"],
    ["merge", "gh pr merge 5 --help"],
    ["ready", "gh pr merge 5"],
    ["merge", "gh pr ready 5"],
    // Its words in text aren't the command.
    ["merge", "echo 'gh pr merge 5' >&2"],
    ["merge", 'git commit -m "fix: gh pr merge 5 later"'],
    ["merge", "gh pr view 5 --jq '.merge' | head -1"],
    ["merge", "gh pr view 5 --json title,mergedAt && echo merge"],
    ["merge", "gh2>a pr merge 5"],
    // A here-document's body is data, a line that reads like the command included.
    ["merge", "cat > body.md <<'EOF'\nThen gh pr merge 5 once it's green.\ngh pr merge 5\nEOF"],
    ["merge", "cat <<EOF\ngh pr merge 5\nEOF"],
    ["merge", "cat <<-EOF\n\tgh pr merge 5\n\tEOF"],
    ["merge", 'cat <<"END" > x\n$(gh pr merge 5)\nEND'],
    // An unquoted body runs only its substitutions, and an escaped one is text.
    ["merge", "cat > n.md <<EOF\nRun \\$(gh pr merge 6) later, then gh pr merge 6\nEOF"],
    ["merge", "cat > n.md <<EOF\nWritten $(date)\nEOF\necho done"],
  ]) assert.equal(readCommand(command, action), null, command);
});

test("a merge of what wasn't reviewed, or a command naming what can't be read, is stopped", () => {
  for (const [action, command, why] of [
    ["merge", "git push && gh pr merge 5", /push first/],
    ["merge", "git push origin HEAD; gh pr merge 5 --squash", /push first/],
    ["merge", "git -C ../w push && gh pr merge 5", /push first/],
    // At the same time, or after: the handbook says never in the same command.
    ["merge", "gh pr merge 5 --squash & git push origin HEAD", /push first/],
    ["merge", "gh pr merge 5 --squash && git push origin main", /push first/],
    ["merge", "gh pr merge 5 --squash && gh pr merge 6 --squash", /more than once/],
    // Unnamed, a `git switch` before it could change which one gh merges.
    ["merge", "gh pr merge --squash", /name the pull request/],
    ["merge", "git switch feat/b && gh pr merge --squash", /name the pull request/],
    ["merge", "git.exe push && gh pr merge 5", /push first/],
    // Handed to something the gate doesn't follow: another program, a shell's
    // -c text, a quoted substitution, a here-document's substitution.
    ["merge", "timeout 600 gh pr merge 5 --squash", /doesn't read/],
    ["merge", "echo 5 | xargs gh pr merge", /doesn't read/],
    ["ready", "nohup gh pr ready 5", /doesn't read/],
    ["merge", "bash -c 'cd /w && gh pr merge 5'", /doesn't read/],
    ["merge", "timeout 600 bash -c 'gh pr merge 5 --squash'", /doesn't read/],
    ["merge", "echo 5 | xargs -I{} sh -c 'gh pr merge {}'", /doesn't read/],
    ["merge", "pwsh -Command \"gh pr merge 5\"", /doesn't read/],
    ["merge", 'out="$(gh pr merge 5 --squash 2>&1)"; echo "$out"', /doesn't read/],
    ["merge", "cat > n.md <<EOF\nMerged: $(gh pr merge 5 --squash)\nEOF", /doesn't read/],
    ["merge", "gh pr merge 5 --auto --squash", /--auto/],
    ["merge", "gh pr merge 5 --auto=true", /--auto/],
    ["merge", "gh pr merge $PR", /which pull request/],
    ["merge", "gh pr merge `cat n`", /which pull request/],
    ["ready", 'gh pr ready "$N"', /which pull request/],
    ["merge", "gh pr merge 5 6", /more than one/],
    ["merge", "cd $DIR && gh pr merge 5", /folder/],
    ["merge", "gh pr merge 5 -R $REPO", /repository/],
    ["merge", "gh pr merge 5 -R", /repository/],
    ["merge", "gh pr merge https://github.com/o/r/pull/9 -R o/other", /different repositories/],
  ]) {
    const read = readCommand(command, action);
    assert.match(read?.fail ?? "", why, `${command}: ${JSON.stringify(read)}`);
  }
});

test("commands split where the shell's operators are, and quotes keep words whole", () => {
  const texts = (source) => commandsIn(source).map((words) => words.map((word) => word.text));
  assert.deepEqual(texts(`a "b c" 'd e'`), [["a", "b c", "d e"]]);
  assert.deepEqual(texts("a && b || c; d | e & f"), [["a"], ["b"], ["c"], ["d"], ["e"], ["f"]]);
  assert.deepEqual(texts('a "x && y" b'), [["a", "x && y", "b"]]);
  assert.deepEqual(texts("a\\ b c"), [["a b", "c"]]);
  assert.deepEqual(texts("a \\\n b"), [["a", "b"]]);
  assert.deepEqual(texts('a "q\\"q"'), [["a", 'q"q']]);
  assert.deepEqual(texts("a 2>&1 b"), [["a", "2>&1", "b"]]);
  assert.deepEqual(texts("a # b && c\nd"), [["a"], ["d"]]);
  assert.deepEqual(texts("a <<< b\nc"), [["a", "<<<", "b"], ["c"]]);
  assert.deepEqual(texts("x=$((1<<2))\nc").at(-1), ["c"], "a shift with no end line isn't a here-document");
  assert.deepEqual(texts("cat <<'E'\n$(rm x)\nE\nc"), [["cat"], ["c"]], "a quoted end word: nothing in the body runs");
  const [, body] = commandsIn("cat <<E\n$(rm x) \\`ls\\`\nE\nc");
  assert.deepEqual(body, [{ text: "$(rm x) ls", plain: false }], "an unquoted body with a substitution is one word the shell expands");
  const [[plain, dollar, single, tick]] = commandsIn("a \"$x\" '$y' `z`");
  assert.deepEqual([plain.plain, dollar.plain, single.plain, tick.plain], [true, false, true, false]);
});

test("two base branches never share a record", () => {
  const head = "a".repeat(40);
  const names = ["release/foo", "release_foo", "release%2ffoo", "release%2f;foo", "main"].map((base) => recordName(head, base));
  assert.equal(new Set(names).size, names.length, names.join(" "));
  for (const name of names) assert.match(name, /^[\w.%;-]+$/);
});

test("the reviewer's verdict is its last line, and no verdict is findings", () => {
  assert.equal(verdict("(none)\nREVIEW: clean"), "clean");
  assert.equal(verdict("(none)\n\n`REVIEW: clean`\n"), "clean");
  assert.equal(verdict("**REVIEW: Clean**"), "clean");
  assert.equal(verdict("1. x\nREVIEW: findings"), "findings");
  assert.equal(verdict("REVIEW: clean\n1. one more thing"), "findings");
  assert.equal(verdict("nothing said"), "findings");
  assert.equal(verdict(""), "findings");
  // Without the line, only an answer that is nothing at all.
  assert.equal(verdict("```json\n[]\n```"), "clean");
  assert.equal(verdict("(none)"), "clean");
  assert.equal(verdict("[]"), "clean");
  assert.equal(verdict('```json\n[{"file": "a"}]\n```'), "findings");
});

test("a GitHub address names its repository; anything else names none", () => {
  assert.equal(repoOf("https://github.com/itsMattGuenther/Linger.git"), "itsmattguenther/linger");
  assert.equal(repoOf("git@github.com:itsMattGuenther/Linger.git"), "itsmattguenther/linger");
  assert.equal(repoOf("https://github.com/o/r"), "o/r");
  assert.equal(repoOf("git@github-work:o/r.git"), "o/r", "an SSH host alias");
  assert.equal(repoOf("ssh://git@github.com/o/r.git"), "o/r");
  assert.equal(repoOf("ssh://git@github.com:22/o/r"), "o/r");
  assert.equal(repoOf("/tmp/origin.git"), null);
  assert.equal(repoOf("/tmp/a/origin.git"), null);
  assert.equal(repoOf("file:///tmp/a/b.git"), null);
  assert.equal(repoOf(null), null);
});

test("folders follow each cd from where the command starts", () => {
  assert.equal(folderOf("/a", []), "/a");
  assert.equal(folderOf("/a", ["b", "../c"]), "/a/c");
  assert.equal(folderOf("/a", ["/x", "y"]), "/x/y");
  assert.equal(folderOf("/a", ["~/p"], "/home/me"), "/home/me/p");
  assert.equal(folderOf("/a", ["~"], "/home/me"), "/home/me");
});

test("the reviewer only reads, reviews just the commits, and is told the questions", () => {
  const args = reviewerArgs({ level: "high", base: "b".repeat(40), head: "h".repeat(40), questions: "QUESTIONS HERE" });
  assert.equal(args[0], "-p");
  assert.equal(args[1], `/code-review high ${"b".repeat(40)}...${"h".repeat(40)}`);
  assert.equal(args[args.indexOf("--permission-mode") + 1], "dontAsk");
  const tools = args.slice(args.indexOf("--allowedTools") + 1, args.indexOf("--append-system-prompt"));
  for (const tool of tools) assert.doesNotMatch(tool, /^(?:Edit|Write|NotebookEdit)$|^Bash\((?!git (?:diff|log|show|blame|merge-base|rev-parse|status):)/, tool);
  assert.ok(!tools.includes("Skill"));
  assert.equal(args[args.indexOf("--setting-sources") + 1], "user", "a pull request's .claude/ settings don't load");
  assert.ok(args.includes("--strict-mcp-config"));
  assert.match(args.at(-1), /QUESTIONS HERE/);
  assert.match(args.at(-1), /REVIEW: clean/);
});

test("the reviewer is the Claude that's running only when that is Claude's own program", () => {
  assert.equal(reviewerCommand({ CLAUDE_CODE_EXECPATH: "/opt/claude/2.1/claude" }), "/opt/claude/2.1/claude");
  assert.equal(reviewerCommand({ CLAUDE_CODE_EXECPATH: "C:\\Claude\\claude.exe" }), "C:\\Claude\\claude.exe");
  assert.equal(reviewerCommand({ CLAUDE_CODE_EXECPATH: "/usr/bin/node" }), "claude");
  assert.equal(reviewerCommand({}), "claude");
  assert.equal(reviewerCommand({ LINGER_REVIEWER: "/x/stub", CLAUDE_CODE_EXECPATH: "/opt/claude" }), "/x/stub");
});

test("Claude Code runs the gate before marking ready and merging, never before a draft opens", () => {
  assert.deepEqual(ACTIONS, ["ready", "merge"]);
  const settings = JSON.parse(readFileSync(join(ROOT, ".claude/settings.json"), "utf8"));
  const hooks = settings.hooks.PreToolUse.filter((group) => group.matcher === "Bash").flatMap((group) => group.hooks);
  for (const action of ACTIONS) {
    const mine = hooks.filter((hook) => hook.if === `Bash(gh pr ${action}:*)`);
    assert.equal(mine.length, 1, `one hook for gh pr ${action}`);
    assert.match(mine[0].command, new RegExp(`scripts/review-gate\\.mjs" --hook ${action}$`));
    assert.equal(mine[0].onFailure, "block", `a gate that crashes or runs out of time stops gh pr ${action}`);
    // gh, the pull request's fetch, the base's fetch and the questions each
    // have NETWORK_MS, then the review its own limit; the hook outlasts all.
    assert.ok(mine[0].timeout * 1000 > REVIEW_MS + 4 * NETWORK_MS + 60 * 1000, "the hook outlasts the review and every wait before it");
  }
  // #981: a draft is cheap. No hook, and a session still holding the old
  // one is let through, not stopped.
  assert.ok(!hooks.some((hook) => /create/.test(`${hook.if} ${hook.command}`)), "no hook before gh pr create");
  const input = JSON.stringify({ tool_input: { command: "gh pr create --draft -t t" }, cwd: ROOT });
  const create = spawnSync(process.execPath, [GATE, "--hook", "create"], { input, encoding: "utf8" });
  assert.equal(create.status, 0, create.stderr);
  assert.equal(create.stderr, "");
  const odd = spawnSync(process.execPath, [GATE, "--hook", "close"], { input, encoding: "utf8" });
  assert.equal(odd.status, 2);
  assert.match(odd.stderr, /--hook takes ready, merge/);
});

// A repository with its origin on "GitHub" (a bare repository standing in
// through git's insteadOf), a branch with a change, and stand-ins for the
// reviewer and gh that log what they were asked.
function sandbox() {
  const root = mkdtempSync(join(tmpdir(), "review-gate-test-"));
  const env = {
    ...process.env,
    GIT_CONFIG_GLOBAL: join(root, "gitconfig"),
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_AUTHOR_NAME: "Test", GIT_AUTHOR_EMAIL: "test@example.com",
    GIT_COMMITTER_NAME: "Test", GIT_COMMITTER_EMAIL: "test@example.com",
    TMPDIR: join(root, "tmp"),
    LINGER_REVIEWER: join(root, "reviewer.mjs"),
    LINGER_REVIEW_GH: join(root, "gh.mjs"),
    STUB_LOG: join(root, "calls.log"),
  };
  delete env.LINGER_COLD_REVIEW;
  delete env.LINGER_REVIEW_LEVEL;
  delete env.GH_REPO;
  mkdirSync(env.TMPDIR);
  const bare = join(root, "origin.git");
  writeFileSync(env.GIT_CONFIG_GLOBAL, `[url "${bare}"]\n\tinsteadOf = ${URL_OF}\n[commit]\n\tgpgsign = false\n`);
  const run = (cwd, ...args) => execFileSync("git", args, { cwd, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  run(root, "init", "--quiet", "--bare", "-b", "main", bare);
  const repo = join(root, "repo");
  run(root, "init", "--quiet", "-b", "main", repo);
  run(repo, "remote", "add", "origin", URL_OF);
  const put = (dir, path, text) => {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  };
  const commit = (dir, path, text) => {
    put(dir, path, text);
    run(dir, "add", "-A");
    run(dir, "commit", "--quiet", "-m", `change ${path}`);
    return run(dir, "rev-parse", "HEAD");
  };
  put(repo, "scripts/review-gate.mjs", "// the gate, so this repository is gated\n");
  put(repo, "docs/pr-questions.md", readFileSync(join(ROOT, "docs/pr-questions.md"), "utf8"));
  const main = commit(repo, "README.md", "readme\n");
  run(repo, "push", "--quiet", "origin", "main");
  run(repo, "checkout", "--quiet", "-b", "feat/x");
  const head = commit(repo, "client/src/thing.ts", "export const one = 1;\n");

  writeFileSync(env.LINGER_REVIEWER, `#!/usr/bin/env node
import { appendFileSync, existsSync } from "node:fs";
appendFileSync(process.env.STUB_LOG, JSON.stringify({ who: "reviewer", cwd: process.cwd(), args: process.argv.slice(2), cold: process.env.LINGER_COLD_REVIEW, sawUncommitted: existsSync("client/src/scratch.ts") }) + "\\n");
const how = process.env.STUB_VERDICT || "findings";
if (how === "fail") { console.error("no luck"); process.exit(1); }
if (how === "garbage") { console.log("not json"); process.exit(0); }
if (how === "error") { console.log(JSON.stringify({ type: "result", is_error: true, subtype: "error_max_turns" })); process.exit(0); }
console.log(JSON.stringify({ type: "result", is_error: false, result: how === "clean" ? "(none)\\nREVIEW: clean" : "1. client/src/thing.ts:1: a stand-in finding.\\nREVIEW: findings" }));
`);
  writeFileSync(env.LINGER_REVIEW_GH, `#!/usr/bin/env node
import { appendFileSync, readFileSync } from "node:fs";
appendFileSync(process.env.STUB_LOG, JSON.stringify({ who: "gh", args: process.argv.slice(2) }) + "\\n");
if (!process.env.STUB_PR) { console.error("HTTP 401: Bad credentials"); process.exit(1); }
const asked = readFileSync(process.env.STUB_LOG, "utf8").split("\\n").filter((line) => line.includes('"who":"gh"')).length;
console.log(asked > 1 && process.env.STUB_PR_LATER ? process.env.STUB_PR_LATER : process.env.STUB_PR);
`);
  chmodSync(env.LINGER_REVIEWER, 0o755);
  chmodSync(env.LINGER_REVIEW_GH, 0o755);

  const calls = () => (existsSync(env.STUB_LOG) ? readFileSync(env.STUB_LOG, "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line)) : []);
  const reviews = () => calls().filter((call) => call.who === "reviewer");
  const gate = (action, command, { cwd = repo, extra = {}, input } = {}) => {
    const result = spawnSync(process.execPath, [GATE, "--hook", action], {
      input: input ?? JSON.stringify({ hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command }, cwd }),
      env: { ...env, ...extra },
      encoding: "utf8",
    });
    return { code: result.status, stderr: result.stderr, stdout: result.stdout };
  };
  /** What gh says of pull request 7: open, from `head` into `base`. */
  const pr = (head, base = "main") => JSON.stringify({ number: 7, headRefOid: head, baseRefName: base, state: "OPEN", url: "https://github.com/test/linger/pull/7" });
  /** Marks pull request 7 ready, gh saying its head is the folder's HEAD. */
  const ready = ({ cwd = repo, command = "gh pr ready 7", extra = {} } = {}) =>
    gate("ready", command, { cwd, extra: { STUB_PR: pr(run(repo, "rev-parse", "HEAD")), ...extra } });
  const markers = (dir = repo) => {
    const folder = join(dir, ".git", "linger-review");
    return existsSync(folder) ? execFileSync("ls", [folder], { encoding: "utf8" }).split("\n").filter(Boolean) : [];
  };
  /** The gate run by hand, as a contributor without the hook would. */
  const byHand = (args = [], { cwd = repo, extra = {} } = {}) => {
    const result = spawnSync(process.execPath, [GATE, ...args], { cwd, env: { ...env, ...extra }, encoding: "utf8" });
    return { code: result.status, stderr: result.stderr, stdout: result.stdout };
  };
  return { root, repo, env, run, put, commit, main, head, calls, reviews, gate, pr, ready, byHand, markers, done: () => rmSync(root, { recursive: true, force: true }) };
}

test("findings stop marking ready once and are handed over; the same commit then passes", () => {
  const box = sandbox();
  try {
    const first = box.ready();
    assert.equal(first.code, 2, first.stderr);
    assert.match(first.stderr, /a stand-in finding/);
    assert.match(first.stderr, /is marked ready/);
    assert.match(first.stderr, new RegExp(box.head.slice(0, 10)));
    const [call] = box.reviews();
    assert.equal(call.args[1], `/code-review high ${box.main}...${box.head}`);
    assert.equal(call.cold, "1", "the reviewer's own commands don't start another review");
    assert.ok(call.cwd.startsWith(join(box.env.TMPDIR, WORKTREE_PREFIX)), `a clean copy of the commit, not the folder: ${call.cwd}`);
    assert.equal(existsSync(call.cwd), false, "the copy is removed");
    assert.deepEqual(box.markers(), [recordName(box.head, "main")]);

    const again = box.ready();
    assert.equal(again.code, 0, again.stderr);
    assert.equal(box.reviews().length, 1, "the same commit isn't reviewed twice");

    const next = box.commit(box.repo, "client/src/thing.ts", "export const one = 2;\n");
    const fixed = box.ready({ extra: { STUB_VERDICT: "clean" } });
    assert.equal(fixed.code, 0, fixed.stderr);
    assert.match(JSON.parse(fixed.stdout).systemMessage, /found nothing/);
    assert.equal(box.reviews().length, 2, "a new commit gets a new review");
    assert.equal(box.reviews()[1].args[1], `/code-review high ${box.head}...${next}`, "of what it adds");
    assert.equal(JSON.parse(readFileSync(join(box.repo, ".git/linger-review", recordName(next, "main")), "utf8")).verdict, "clean");

    // Reviewed at ready, the merge of the same commit passes without another.
    const merged = box.gate("merge", "gh pr merge 7 --squash", { extra: { STUB_PR: box.pr(next) } });
    assert.equal(merged.code, 0, merged.stderr);
    assert.equal(box.reviews().length, 2);
  } finally {
    box.done();
  }
});

test("after a review, a new commit is reviewed for what it adds; the whole change again once rebased or after taking in its base", () => {
  const box = sandbox();
  try {
    assert.equal(box.ready().code, 2);
    // A record that can't be read, or names a commit that isn't here, is passed over.
    writeFileSync(join(box.repo, ".git/linger-review", recordName("a".repeat(40), "main")), "not json");
    writeFileSync(join(box.repo, ".git/linger-review", recordName("b".repeat(40), "main")), JSON.stringify({ head: "b".repeat(40), base: box.main, level: "high" }));
    const second = box.commit(box.repo, "client/src/thing.ts", "export const one = 2;\n");
    assert.equal(box.ready().code, 2);
    let call = box.reviews().at(-1);
    assert.equal(call.args[1], `/code-review high ${box.head}...${second}`);
    assert.match(call.args.at(-1), new RegExp(`\\(${box.main}\\.\\.\\.${box.head}\\) was reviewed already`), "told what was reviewed before");
    assert.match(call.args.at(-1), /what those changes do to code they didn't change/, "and to look at what the new commits affect");

    // A record that can't be read is passed over for the next one back.
    writeFileSync(join(box.repo, ".git/linger-review", recordName(second, "main")), "not json");
    const third = box.commit(box.repo, "client/src/thing.ts", "export const one = 5;\n");
    assert.equal(box.ready().code, 2);
    assert.equal(box.reviews().at(-1).args[1], `/code-review high ${box.head}...${third}`);

    // Docs added since the last review aren't reviewed.
    box.commit(box.repo, "docs/notes.md", "notes\n");
    const docs = box.ready();
    assert.equal(docs.code, 0, docs.stderr);
    assert.equal(box.reviews().length, 3, "a docs-only commit since isn't reviewed");

    // The base moves and the branch takes it in: no earlier review saw that.
    box.run(box.repo, "checkout", "--quiet", "main");
    const moved = box.commit(box.repo, "README.md", "readme two\n");
    box.run(box.repo, "push", "--quiet", "origin", "main");
    box.run(box.repo, "checkout", "--quiet", "feat/x");
    box.run(box.repo, "merge", "--quiet", "--no-edit", "main");
    const merged = box.run(box.repo, "rev-parse", "HEAD");
    assert.equal(box.ready().code, 2);
    call = box.reviews().at(-1);
    assert.equal(call.args[1], `/code-review high ${moved}...${merged}`, "the whole change again");
    assert.doesNotMatch(call.args.at(-1), /was reviewed already/);

    // Rebased: the reviewed commits aren't in it any more.
    box.run(box.repo, "reset", "--quiet", "--hard", "main");
    const redone = box.commit(box.repo, "client/src/thing.ts", "export const one = 3;\n");
    assert.equal(box.ready().code, 2);
    assert.equal(box.reviews().at(-1).args[1], `/code-review high ${moved}...${redone}`, "the whole change again");

    // A lighter review doesn't stand in for a stricter one.
    const stricter = box.commit(box.repo, "client/src/thing.ts", "export const one = 4;\n");
    assert.equal(box.ready({ extra: { LINGER_REVIEW_LEVEL: "max" } }).code, 2);
    assert.equal(box.reviews().at(-1).args[1], `/code-review max ${moved}...${stricter}`, "the whole change, at the stricter level");
  } finally {
    box.done();
  }
});

test("a reviewer that fails stops the command and records nothing, so the next try reviews", () => {
  const box = sandbox();
  try {
    for (const how of ["fail", "garbage", "error"]) {
      const result = box.ready({ extra: { STUB_VERDICT: how } });
      assert.equal(result.code, 2, how);
      assert.match(result.stderr, /couldn't run/, how);
      assert.deepEqual(box.markers(), [], how);
    }
    const missing = box.ready({ extra: { LINGER_REVIEWER: join(box.root, "nowhere") } });
    assert.equal(missing.code, 2);
    assert.match(missing.stderr, /couldn't start/);
    assert.equal(box.ready({ extra: { STUB_VERDICT: "clean" } }).code, 0);
  } finally {
    box.done();
  }
});

test("the folder a cd moves to is the one reviewed", () => {
  const box = sandbox();
  try {
    const result = box.ready({ command: "cd repo && gh pr ready 7", cwd: box.root });
    assert.equal(result.code, 2, result.stderr);
    assert.equal(box.reviews()[0].args[1], `/code-review high ${box.main}...${box.head}`);
    const gone = box.ready({ command: "cd nowhere && gh pr ready 7", cwd: box.root });
    assert.equal(gone.code, 2);
    assert.match(gone.stderr, /isn't there/);
  } finally {
    box.done();
  }
});

test("nothing is reviewed for docs only, nothing to review, inside a review, another repository, or a draft opening", () => {
  const box = sandbox();
  try {
    box.run(box.repo, "checkout", "--quiet", "-b", "docs/y", "main");
    box.commit(box.repo, "docs/guide.md", "words\n");
    box.commit(box.repo, "assets/logo.png", "png\n");
    assert.equal(box.ready().code, 0, "docs only");
    box.run(box.repo, "checkout", "--quiet", "main");
    assert.equal(box.ready().code, 0, "nothing on main to review");
    box.run(box.repo, "checkout", "--quiet", "feat/x");
    assert.equal(box.ready({ extra: { LINGER_COLD_REVIEW: "1" } }).code, 0, "inside a review");
    assert.equal(box.gate("merge", "gh pr merge 5 -R someone/else").code, 0, "another repository");
    assert.equal(box.ready({ command: "GH_REPO=someone/else gh pr ready 7" }).code, 0, "another repository by setting");
    const other = join(box.root, "other");
    box.run(box.root, "init", "--quiet", "-b", "main", other);
    box.commit(other, "a.ts", "x\n");
    assert.equal(box.ready({ cwd: other }).code, 0, "a repository without the gate");
    // The hook only runs for ready and merge; a draft opening read as either is no command of theirs.
    assert.equal(box.ready({ command: "git push -u origin HEAD && gh pr create --draft -t t" }).code, 0, "a draft opening");
    assert.deepEqual(box.reviews(), []);
    // The same repository named in full is still gated.
    assert.equal(box.ready({ command: "gh pr ready 7 -R test/Linger" }).code, 2);
  } finally {
    box.done();
  }
});

test("a command it can't place, or input that isn't the hook's, is stopped before any review", () => {
  const box = sandbox();
  try {
    for (const [action, command] of [["ready", "gh pr ready $N"], ["merge", "git push && gh pr merge 7"], ["merge", "gh pr merge 7 --auto"]]) {
      const result = box.gate(action, command, { extra: { STUB_PR: box.pr(box.head) } });
      assert.equal(result.code, 2, command);
      assert.match(result.stderr, /Stopped before review/, command);
    }
    assert.equal(box.gate("ready", "", { input: "not json" }).code, 2);
    assert.deepEqual(box.calls(), []);
  } finally {
    box.done();
  }
});

test("a merge reviews the pull request's own commit in a copy, fetching it if need be, and removes the copy", () => {
  const box = sandbox();
  try {
    box.run(box.repo, "push", "--quiet", "origin", `${box.head}:refs/pull/7/head`);
    // A clone that has never seen the pull request's commit.
    const clone = join(box.root, "clone");
    box.run(box.root, "clone", "--quiet", "--no-local", URL_OF, clone);
    assert.throws(() => box.run(clone, "cat-file", "-e", `${box.head}^{commit}`));
    // A copy a killed run left behind, two and a half hours ago.
    const stale = mkdtempSync(join(box.env.TMPDIR, WORKTREE_PREFIX));
    box.run(clone, "worktree", "add", "--quiet", "--detach", stale, "HEAD");
    const old = (Date.now() - 2.5 * 60 * 60 * 1000) / 1000;
    utimesSync(stale, old, old);

    const result = box.gate("merge", "gh pr merge 7 --squash --admin", { cwd: clone, extra: { STUB_PR: box.pr(box.head) } });
    assert.equal(result.code, 2, result.stderr);
    const [gh, reviewer] = box.calls();
    assert.ok(reviewer, `the reviewer ran: ${result.stderr}`);
    assert.deepEqual(gh.args.slice(0, 3), ["pr", "view", "7"]);
    assert.equal(reviewer.args[1], `/code-review high ${box.main}...${box.head}`);
    assert.ok(reviewer.cwd.startsWith(join(box.env.TMPDIR, WORKTREE_PREFIX)), reviewer.cwd);
    assert.notEqual(reviewer.cwd, stale);
    assert.equal(existsSync(reviewer.cwd), false, "the copy is removed");
    assert.equal(existsSync(stale), false, "the copy a killed run left is cleared");
    assert.equal(box.run(clone, "worktree", "list", "--porcelain").split("\n").filter((line) => line.startsWith("worktree ")).length, 1);
    assert.deepEqual(box.markers(clone), [recordName(box.head, "main")]);

    assert.equal(box.gate("merge", "gh pr merge 7 --squash --admin", { cwd: clone, extra: { STUB_PR: box.pr(box.head) } }).code, 0, "the same commit passes");
  } finally {
    box.done();
  }
});

test("a merge of a pull request that isn't open passes, and gh failing stops it", () => {
  const box = sandbox();
  try {
    const merged = JSON.stringify({ number: 7, headRefOid: box.head, baseRefName: "main", state: "MERGED", url: "https://github.com/test/linger/pull/7" });
    assert.equal(box.gate("merge", "gh pr merge 7", { extra: { STUB_PR: merged } }).code, 0);
    const failed = box.gate("merge", "gh pr merge 7");
    assert.equal(failed.code, 2);
    assert.match(failed.stderr, /gh couldn't say which pull request/);
    const odd = box.gate("merge", "gh pr merge 7", { extra: { STUB_PR: JSON.stringify({ number: 7, headRefOid: "nope", state: "OPEN" }) } });
    assert.equal(odd.code, 2);
    // gh's answer names the repository, so another project's pull request passes.
    const site = JSON.stringify({ number: 7, headRefOid: box.head, baseRefName: "main", state: "OPEN", url: "https://github.com/test/linger-site/pull/7" });
    assert.equal(box.gate("merge", "gh pr merge 7", { extra: { STUB_PR: site } }).code, 0);
    assert.deepEqual(box.reviews(), []);
  } finally {
    box.done();
  }
});

test("the reviewer is given the questions for the change, and the pull request's own scripts never run", () => {
  const box = sandbox();
  try {
    const ran = join(box.root, "ran");
    box.commit(box.repo, "scripts/pr-questions.mjs", `require("node:fs").writeFileSync(${JSON.stringify(ran)}, "x");\n`);
    assert.equal(box.ready().code, 2);
    const prompt = box.reviews()[0].args.at(-1);
    // client/src is the page, so the page's questions, and not the server's alone.
    assert.match(prompt, /Is anything worked out from a room's history/);
    assert.equal(existsSync(ran), false, "the pull request's own script didn't run");
  } finally {
    box.done();
  }
});

test("a review is per base branch, and records past keeping are deleted", () => {
  const box = sandbox();
  try {
    box.run(box.repo, "push", "--quiet", "origin", "main:release");
    const records = join(box.repo, ".git", "linger-review");
    mkdirSync(records, { recursive: true });
    const old = join(records, recordName("0".repeat(40), "main"));
    writeFileSync(old, "{}");
    const then = (Date.now() - 40 * 24 * 60 * 60 * 1000) / 1000;
    utimesSync(old, then, then);
    assert.equal(box.ready().code, 2);
    assert.equal(box.ready({ extra: { STUB_PR: box.pr(box.head, "release") } }).code, 2, "another base is another review");
    assert.equal(box.reviews().length, 2);
    assert.equal(existsSync(old), false, "a record forty days old is gone");
  } finally {
    box.done();
  }
});

test("a review level that isn't one stops the command", () => {
  const box = sandbox();
  try {
    const result = box.ready({ extra: { LINGER_REVIEW_LEVEL: "ultra" } });
    assert.equal(result.code, 2);
    assert.match(result.stderr, /LINGER_REVIEW_LEVEL/);
    assert.equal(box.ready({ extra: { LINGER_REVIEW_LEVEL: "low" } }).code, 2);
    assert.match(box.reviews()[0].args[1], /^\/code-review low /);
  } finally {
    box.done();
  }
});

test("what's uncommitted in the folder isn't reviewed as the commit", () => {
  const box = sandbox();
  try {
    box.put(box.repo, "client/src/scratch.ts", "not committed\n");
    assert.equal(box.ready().code, 2);
    assert.equal(box.reviews()[0].sawUncommitted, false);
  } finally {
    box.done();
  }
});

test("code moved into docs is still reviewed", () => {
  const box = sandbox();
  try {
    // Code that's on main, moved into docs/ on a branch of its own.
    box.run(box.repo, "checkout", "--quiet", "main");
    box.commit(box.repo, "client/src/old.ts", "export const old = 1;\n");
    box.run(box.repo, "push", "--quiet", "origin", "main");
    box.run(box.repo, "checkout", "--quiet", "-b", "feat/move");
    mkdirSync(join(box.repo, "docs"), { recursive: true });
    box.run(box.repo, "mv", "client/src/old.ts", "docs/old.md");
    box.run(box.repo, "commit", "--quiet", "-m", "move");
    assert.equal(box.ready().code, 2);
    assert.equal(box.reviews().length, 1);
  } finally {
    box.done();
  }
});

test("by hand, a branch is reviewed against main, upstream's from a fork, and a second run shows the review", () => {
  const box = sandbox();
  try {
    const first = box.byHand();
    assert.equal(first.code, 1, first.stderr);
    assert.match(first.stdout, /a stand-in finding/);
    assert.equal(box.reviews()[0].args[1], `/code-review high ${box.main}...${box.head}`);
    const again = box.byHand();
    assert.equal(again.code, 0, again.stderr);
    assert.match(again.stdout, /was reviewed before/);
    assert.equal(box.reviews().length, 1);

    // The fork's main is a commit behind upstream's; the branch starts from upstream's.
    const fork = join(box.root, "fork.git");
    box.run(box.root, "clone", "--quiet", "--bare", "--no-local", URL_OF, fork);
    const forkUrl = "https://github.com/me/linger.git";
    writeFileSync(box.env.GIT_CONFIG_GLOBAL, readFileSync(box.env.GIT_CONFIG_GLOBAL, "utf8") + `[url "${fork}"]\n\tinsteadOf = ${forkUrl}\n`);
    box.run(box.repo, "checkout", "--quiet", "main");
    const newer = box.commit(box.repo, "client/src/later.ts", "later\n");
    box.run(box.repo, "push", "--quiet", "origin", "main");
    box.run(box.repo, "remote", "rename", "origin", "upstream");
    box.run(box.repo, "remote", "add", "origin", forkUrl);
    box.run(box.repo, "fetch", "--quiet", "origin");
    box.run(box.repo, "checkout", "--quiet", "-b", "feat/fork", newer);
    const head = box.commit(box.repo, "client/src/mine.ts", "mine\n");
    assert.equal(box.byHand().code, 1);
    assert.equal(box.reviews()[1].args[1], `/code-review high ${newer}...${head}`, "only the branch's own commit");
  } finally {
    box.done();
  }
});

test("the questions not read stops the review, rather than reviewing without them", () => {
  const box = sandbox();
  try {
    box.run(box.repo, "rm", "--quiet", "docs/pr-questions.md");
    box.commit(box.repo, "client/src/thing.ts", "export const one = 3;\n");
    const result = box.ready();
    assert.equal(result.code, 2);
    assert.match(result.stderr, /questions couldn't be read/);
    assert.equal(box.reviews().length, 0);
    assert.deepEqual(box.markers(), []);
  } finally {
    box.done();
  }
});

test("a pull request pushed to during its review isn't merged", () => {
  const box = sandbox();
  try {
    box.run(box.repo, "push", "--quiet", "origin", `${box.head}:refs/pull/7/head`);
    const moved = box.gate("merge", "gh pr merge 7 --squash", { extra: { STUB_VERDICT: "clean", STUB_PR: box.pr(box.head), STUB_PR_LATER: box.pr("b".repeat(40)) } });
    assert.equal(moved.code, 2, moved.stderr);
    assert.match(moved.stderr, /changed during the review/);
    // Reviewed and unchanged, it goes through.
    const same = box.gate("merge", "gh pr merge 7 --squash", { extra: { STUB_PR: box.pr(box.head) } });
    assert.equal(same.code, 0, same.stderr);
  } finally {
    box.done();
  }
});
