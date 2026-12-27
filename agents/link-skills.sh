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
# ~/.local/share/linger. Then links each skill into the skills folder of every
# agent you have: Claude Code (~/.claude), Codex (~/.codex), pi (~/.pi) and the
# shared ~/.agents folder.
# Nothing else is touched: a skill you copied or linked there yourself stays as
# it is. Running it again brings the newest skills and refreshes the links.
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
current=$source_dir
if [ -z "$source_dir" ]; then
  source_dir=$local_copy
  echo "Downloading the skills to $source_dir"
  # The project's whole archive (about 16 MB), keeping only the skills, so
  # there's no list of them here to fall behind. GitHub's API could list them,
  # but it refuses a shared address after 60 questions an hour.
  fresh=$(mktemp -d)
  trap 'rm -rf "$fresh"' EXIT
  curl -fsSL "$archive" | tar -xzf - -C "$fresh" --strip-components=2 Linger-main/agents/skills
  mkdir -p "$source_dir"
  cp -R "$fresh/skills/." "$source_dir/"
  current=$fresh/skills
fi

# The skills there are now: an older download can hold one dropped since.
skills=()
for skill in "$current"/*/SKILL.md; do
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
    # Only what this script put there is its to replace: a folder or a link
    # of somebody's own stays, whatever it is.
    there="$target/$skill"
    if [ -e "$there" ] || [ -L "$there" ]; then
      case "$(readlink "$there" || true)" in
        "/usr/share/linger/agents/skills/$skill" | "/usr/lib/Linger/agent_skills/$skill" | "$local_copy/$skill") ;;
        *)
          echo "left $there alone: this script didn't put it there. To use the current one, move yours away and run this again."
          continue
          ;;
      esac
    fi
    ln -sfn "$source_dir/$skill" "$there"
    echo "linked $there"
  done
done
echo "Done. Ask your agent for help with Linger, or to report a problem or make a theme."
