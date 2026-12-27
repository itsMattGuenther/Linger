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

archive=https://codeload.github.com/itsMattGuenther/Linger/tar.gz/refs/heads/main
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
  # The project's whole archive (about 16 MB), keeping only the skills, so
  # there's no list of them here to fall behind. GitHub's API could list them,
  # but it refuses a shared address after 60 questions an hour. The old copy
  # goes only once the new one is whole, and a skill that was dropped goes
  # with it.
  mkdir -p "$(dirname "$source_dir")"
  fresh=$(mktemp -d "$(dirname "$source_dir")/.skills.XXXXXX")
  trap 'rm -rf "$fresh"' EXIT
  curl -fsSL "$archive" | tar -xzf - -C "$fresh" --strip-components=2 Linger-main/agents/skills
  rm -rf "$source_dir"
  mv "$fresh/skills" "$source_dir"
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
  # Links this script made to a skill that's gone since.
  for link in "$target"/*; do
    if [ -L "$link" ] && [ ! -e "$link" ] && [[ "$(readlink "$link")" == "$source_dir"/* ]]; then
      rm "$link"
      echo "removed $link: that skill is gone"
    fi
  done
  for skill in "${skills[@]}"; do
    # A folder somebody copied there is theirs: a link would land inside it.
    if [ -e "$target/$skill" ] && [ ! -L "$target/$skill" ]; then
      echo "skipped $target/$skill: it's a copy, not a link. Delete it and run this again to link the current one."
      continue
    fi
    ln -sfn "$source_dir/$skill" "$target/$skill"
    echo "linked $target/$skill"
  done
done
echo "Done. Ask your agent to report a Linger problem, or to fix one and open a PR."
