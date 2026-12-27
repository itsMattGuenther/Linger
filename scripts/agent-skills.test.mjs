// The agent skills go into every desktop package and no phone app, whole, so
// a skill added later needs no packaging change (#1120).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { SKILLS, filesIn, problems } from "./agent-skills.mjs";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const config = (name) => JSON.parse(readFileSync(join(ROOT, "client/src-tauri", name), "utf8"));

function scratch(t) {
  const dir = mkdtempSync(join(tmpdir(), "agent-skills-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("the desktop packages take agents/skills whole, and the phone apps don't take it", () => {
  assert.deepEqual(config("tauri.conf.json").bundle.resources, { "../../agents/skills": "agent_skills" });
  assert.equal(config("tauri.macos.conf.json").bundle.resources, undefined);
  // A platform's file is merged over the shared one, and null takes a key out.
  for (const phone of ["tauri.android.conf.json", "tauri.ios.conf.json"])
    assert.equal(config(phone).bundle.resources, null, phone);
});

test("a package's copy that is whole passes; one missing, changed or extra file doesn't", (t) => {
  const copy = join(scratch(t), "agent_skills");
  cpSync(SKILLS, copy, { recursive: true });
  assert.deepEqual(problems(copy), []);
  writeFileSync(join(copy, "README.md"), "something else");
  rmSync(join(copy, "linger-report/SKILL.md"));
  writeFileSync(join(copy, "old.md"), "");
  const found = problems(copy).join("\n");
  assert.match(found, /another README\.md/);
  assert.match(found, /no linger-report\/SKILL\.md/);
  assert.match(found, /has old\.md/);
  assert.equal(problems(join(copy, "nowhere")).length, 1);
});

test("a report asks where Linger was installed from in the bug form's own words (#1117)", () => {
  const form = readFileSync(join(ROOT, ".github/ISSUE_TEMPLATE/bug_report.yml"), "utf8");
  const options = /id: install\n[\s\S]*?options:\n((?: +- .*\n)+)/.exec(form)[1].trim().split("\n").map((line) => line.replace(/^ *- /, ""));
  const asked = /installed from <([^>]*)>/.exec(readFileSync(join(SKILLS, "linger-report/reporting.md"), "utf8"))[1].split(" | ");
  assert.ok(options.length > 10);
  assert.deepEqual(asked, options);
});

test("a skill is named for its folder, and what it links to is there (#1118)", () => {
  // A heading's address on GitHub: lower case, marks dropped, spaces to dashes.
  const headings = (path) => new Set([...readFileSync(path, "utf8").matchAll(/^#+ (.+)$/gm)].map((match) => match[1].toLowerCase().replace(/[^\w\s-]/g, "").trim().replace(/\s/g, "-")));
  const guide = join(ROOT, "docs/user-guide.md");
  const missing = [];
  let sections = 0;
  for (const file of filesIn(SKILLS).filter((name) => /^[^/]+\/.*\.md$/.test(name))) {
    const text = readFileSync(join(SKILLS, file), "utf8");
    if (file.endsWith("/SKILL.md")) assert.match(text, new RegExp(`^---\\nname: ${dirname(file)}\\ndescription: `), file);
    for (const [, target] of text.matchAll(/\]\((\.{0,2}[\w./-]+)\)/g))
      if (!target.startsWith("http") && !existsSync(join(SKILLS, dirname(file), target))) missing.push(`${file}: ${target}`);
    // A section by its whole address, or in a table as `#its-name`, which is the user guide's (a color isn't one).
    const named = [...text.matchAll(/blob\/[^/\s]+\/((?:docs\/)?[\w-]+\.md)#([\w-]+)/g)].map((match) => [join(ROOT, match[1]), match[2]]);
    for (const [, heading] of text.matchAll(/`#(?![0-9a-f]{6}`)([a-z][\w-]*)`/g)) named.push([guide, heading]);
    sections += named.length;
    for (const [path, heading] of named) if (!headings(path).has(heading)) missing.push(`${file}: #${heading}`);
  }
  assert.ok(sections > 10);
  assert.deepEqual(missing, []);
});

test("the Arch package packs the folder whole", () => {
  assert.match(readFileSync(join(ROOT, "packaging/arch/build-repo.sh"), "utf8"), /tar -C "\$root\/agents" -czf "\$work\/agent-skills\.tar\.gz" skills/);
  assert.doesNotMatch(readFileSync(join(ROOT, "packaging/arch/PKGBUILD"), "utf8"), /linger-report|linger-contribute/);
});

test("link-skills.sh links every skill in the project, by no list of its own, and leaves people's copies alone", { skip: process.platform === "win32" }, (t) => {
  // A package's own copy on this computer would be used instead.
  if (["/usr/share/linger/agents/skills", "/usr/lib/Linger/agent_skills"].some(existsSync)) return t.skip("Linger's package is installed here");
  const home = scratch(t);
  const bin = join(home, "bin");
  const upstream = join(home, "Linger-main/agents/skills");
  mkdirSync(bin);
  mkdirSync(join(home, ".claude/skills"), { recursive: true });
  // The project's archive: this branch's skills and one more.
  cpSync(SKILLS, upstream, { recursive: true });
  mkdirSync(join(upstream, "linger-new/more"), { recursive: true });
  writeFileSync(join(upstream, "linger-new/SKILL.md"), "new");
  writeFileSync(join(upstream, "linger-new/more/example.json"), "{}");
  writeFileSync(join(home, "Linger-main/other.txt"), "");
  writeFileSync(join(bin, "curl"), `#!/usr/bin/env bash\n[ -e "${home}/offline" ] && exit 22\ntar -C "${home}" -czf - Linger-main\n`);
  chmodSync(join(bin, "curl"), 0o755);
  const run = () => spawnSync("bash", [join(ROOT, "agents/link-skills.sh")], { env: { PATH: `${bin}:${process.env.PATH}`, HOME: home }, encoding: "utf8" });
  const local = join(home, ".local/share/linger/agents/skills");
  const linked = (folder) => readdirSync(join(home, folder)).sort();
  const skills = filesIn(upstream).filter((file) => /^[^/]+\/SKILL\.md$/.test(file)).map(dirname).sort();

  assert.equal(run().status, 0);
  assert.deepEqual(problems(local, upstream), []);
  for (const folder of [".claude/skills", ".agents/skills"]) {
    assert.deepEqual(linked(folder), skills);
    assert.equal(readlinkSync(join(home, folder, "linger-new")), join(local, "linger-new"));
  }

  // A download that fails keeps what was there.
  writeFileSync(join(home, "offline"), "");
  assert.notEqual(run().status, 0);
  assert.deepEqual(problems(local, upstream), []);
  rmSync(join(home, "offline"));

  // Somebody's own copy and own link stay theirs. A skill dropped since isn't linked again.
  const copy = join(home, ".claude/skills/linger-report");
  const own = join(home, ".claude/skills/linger-contribute");
  rmSync(copy);
  mkdirSync(copy);
  writeFileSync(join(copy, "SKILL.md"), "mine");
  rmSync(own);
  symlinkSync(home, own);
  rmSync(join(home, ".claude/skills/linger-new"));
  rmSync(join(upstream, "linger-new"), { recursive: true });
  writeFileSync(join(upstream, "linger-report/SKILL.md"), "newer");
  const again = run();
  assert.equal(again.status, 0, again.stderr);
  assert.match(again.stdout, /left .*linger-report alone/);
  assert.deepEqual(readdirSync(copy), ["SKILL.md"]);
  assert.equal(readlinkSync(own), home);
  assert.deepEqual(linked(".claude/skills"), skills.filter((skill) => skill !== "linger-new"));
  assert.equal(readFileSync(join(home, ".agents/skills/linger-report/SKILL.md"), "utf8"), "newer");
});

test("the user guide's AppImage command is the one package-check.yml runs", () => {
  const command = "--appimage-extract 'usr/lib/Linger/agent_skills/*'";
  for (const path of ["docs/user-guide.md", ".github/workflows/package-check.yml"])
    assert.ok(readFileSync(join(ROOT, path), "utf8").includes(command), path);
});
