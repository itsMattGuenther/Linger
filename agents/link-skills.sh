#!/usr/bin/env bash
# Put Linger's agent skills where your coding agents look for them (#147).
#
#   curl -fsSL https://raw.githubusercontent.com/itsMattGuenther/Linger/main/agents/link-skills.sh | bash
#
# Or, with the Arch/Omarchy package installed: linger-agent-skills
#
# Uses the copies that came with Linger if a package put them on this computer
# (Arch: /usr/share/linger/agents/skills; .deb and .rpm:
# /usr/lib/Linger/agent_skills); otherwise downloads every skill there is into
# ~/.local/share/linger. Then
# links each skill into the skills folder of every agent you have: Claude Code
# (~/.claude), Codex (~/.codex), pi (~/.pi) and the shared ~/.agents folder.
# Nothing else is touched, and running it again just refreshes the links.
# Undo: delete the links it lists.
set -euo pipefail

raw=https://raw.githubusercontent.com/itsMattGuenther/Linger/main/agents/skills
listing='https://api.github.com/repos/itsMattGuenther/Linger/git/trees/main:agents/skills?recursive=1'
local_copy="${XDG_DATA_HOME:-$HOME/.local/share}/linger/agents/skills"

source_dir=
for packaged in /usr/share/linger/agents/skills /usr/lib/Linger/agent_skills; do
  if [ -f "$packaged/linger-report/SKILL.md" ]; then
    source_dir=$packaged
    break
  fi
done
if [ -z "$source_dir" ]; then
  source_dir=$local_copy
  echo "Downloading the skills to $source_dir"
  # GitHub's list of the folder, so a new skill needs nothing here. A skill's
  # files all have an extension; the listing's other paths are folders.
  files=$(curl -fsSL "$listing" | grep -oE '"path": *"([A-Za-z0-9_-]+/)*[A-Za-z0-9_-]+\.[A-Za-z0-9]+"' | cut -d'"' -f4)
  for file in $files; do
    mkdir -p "$source_dir/$(dirname "$file")"
    curl -fsSL "$raw/$file" -o "$source_dir/$file"
  done
fi

skills=()
for skill in "$source_dir"/*/SKILL.md; do
  skills+=("$(basename "$(dirname "$skill")")")
done

# Each agent's skills folder, if that agent is on this computer.
targets=()
[ -d "$HOME/.claude" ] && targets+=("$HOME/.claude/skills")
[ -d "$HOME/.codex" ] && targets+=("$HOME/.codex/skills")
[ -d "$HOME/.pi" ] && targets+=("$HOME/.pi/agent/skills")
# The shared folder several agents read, and the fallback when none is found.
targets+=("$HOME/.agents/skills")

for target in "${targets[@]}"; do
  mkdir -p "$target"
  for skill in "${skills[@]}"; do
    ln -sfn "$source_dir/$skill" "$target/$skill"
    echo "linked $target/$skill"
  done
done
echo "Done. Ask your agent to report a Linger problem, or to fix one and open a PR."
