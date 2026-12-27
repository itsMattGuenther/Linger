// The agent skills as a package installed them (#1120): every file in
// agents/skills/ is there, unchanged, and nothing else is.
//
//   node scripts/agent-skills.mjs <the package's agent_skills folder>...
//
// The packages take the folder whole (`bundle.resources` in
// client/src-tauri/tauri.conf.json), so a new skill needs no packaging
// change, and this no list of them.
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

export const SKILLS = fileURLToPath(new URL("../agents/skills/", import.meta.url));

/** Every file under a folder, by its path inside it, with `/` on every system. */
export function filesIn(folder) {
  return readdirSync(folder, { recursive: true })
    .map((name) => join(folder, name))
    .filter((path) => statSync(path).isFile())
    .map((path) => relative(folder, path).split(sep).join("/"))
    .sort();
}

/** What is wrong with a package's copy of the skills, a line each; none when it's right. */
export function problems(installed, skills = SKILLS) {
  let there;
  try {
    there = new Set(filesIn(installed));
  } catch (error) {
    return [`${installed} can't be read: ${error.message}`];
  }
  const wanted = filesIn(skills);
  const found = [];
  for (const file of wanted) {
    if (!there.has(file)) found.push(`${installed} has no ${file}`);
    else if (!readFileSync(join(installed, file)).equals(readFileSync(join(skills, file)))) found.push(`${installed} has another ${file}`);
    there.delete(file);
  }
  for (const file of there) found.push(`${installed} has ${file}, which isn't in agents/skills`);
  if (!wanted.length) found.push(`${skills} is empty`);
  return found;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const folders = process.argv.slice(2);
  if (!folders.length) {
    console.error("usage: node scripts/agent-skills.mjs <agent_skills folder>...");
    process.exit(2);
  }
  const found = folders.flatMap((folder) => problems(folder));
  for (const line of found) console.error(line);
  if (found.length) process.exit(1);
  console.log(`PASS ${filesIn(SKILLS).length} agent skill files in ${folders.join(", ")}`);
}
