// The agent skills go into every desktop package and no phone app, whole, so
// a skill added later needs no packaging change (#1120).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, rmSync, writeFileSync } from "node:fs";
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

test("the Arch package packs the folder whole", () => {
  assert.match(readFileSync(join(ROOT, "packaging/arch/build-repo.sh"), "utf8"), /tar -C "\$root\/agents" -czf "\$work\/agent-skills\.tar\.gz" skills/);
  assert.doesNotMatch(readFileSync(join(ROOT, "packaging/arch/PKGBUILD"), "utf8"), /linger-report|linger-contribute/);
});

test("link-skills.sh downloads and links every skill GitHub lists, by no list of its own", { skip: process.platform === "win32" }, (t) => {
  // A package's own copy on this computer would be used instead.
  if (["/usr/share/linger/agents/skills", "/usr/lib/Linger/agent_skills"].some(existsSync)) return t.skip("Linger's package is installed here");
  const home = scratch(t);
  const bin = join(home, "bin");
  mkdirSync(bin);
  // GitHub's answer, folders and all, for this branch's skills and one more.
  const files = [...filesIn(SKILLS), "linger-new/SKILL.md", "linger-new/more/notes.md"];
  const paths = new Set(files.flatMap((file) => [file, dirname(file)]).filter((path) => path !== "."));
  writeFileSync(join(home, "listing.json"), JSON.stringify({ tree: [...paths].map((path) => ({ path, type: files.includes(path) ? "blob" : "tree" })) }, null, 2));
  // curl: the listing on its own, or a file with -o, saying which it was.
  writeFileSync(join(bin, "curl"), `#!/usr/bin/env bash
if [ "$3" = -o ]; then echo "$2" > "$4"; else cat "${home}/listing.json"; fi
`);
  chmodSync(join(bin, "curl"), 0o755);
  mkdirSync(join(home, ".claude"));
  execFileSync("bash", [join(ROOT, "agents/link-skills.sh")], { env: { PATH: `${bin}:${process.env.PATH}`, HOME: home }, stdio: "pipe" });
  const local = join(home, ".local/share/linger/agents/skills");
  assert.deepEqual(filesIn(local), files.sort());
  assert.match(readFileSync(join(local, "linger-new/more/notes.md"), "utf8"), /agents\/skills\/linger-new\/more\/notes\.md$/m);
  const skills = files.filter((file) => /^[^/]+\/SKILL\.md$/.test(file)).map(dirname).sort();
  for (const folder of [".claude/skills", ".agents/skills"]) {
    assert.deepEqual(readdirSync(join(home, folder)).sort(), skills);
    assert.equal(readlinkSync(join(home, folder, "linger-new")), join(local, "linger-new"));
  }
});
