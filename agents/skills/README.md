# Linger's agent skills

These folders are skills for an AI agent you run on this computer, such as
Claude Code or Codex. They teach it how to help with Linger. Each folder is
one skill, and the first lines of its `SKILL.md` say what it's for.

Linger never runs them and doesn't need them. If you don't use an AI agent,
ignore this folder.

## Installing one

Copy the skill's whole folder into your agent's skills folder. Make that
folder if it isn't there. Below, `~` is your home folder: `C:\Users\<you>` on
Windows.

| Agent | Skills folder |
|---|---|
| Claude Code | `~/.claude/skills` |
| Codex, and other agents that share its folder | `~/.agents/skills` |

So Claude Code finds the first one at `~/.claude/skills/linger-report/SKILL.md`.
Another agent's own guide says where it looks. Then start a new session with
your agent and ask in plain words, such as "Linger has no sound, can you look
into it?"

An update to Linger brings newer skills here, but not to copies you made, so
copy them again now and then.

More about them: https://github.com/itsMattGuenther/Linger/tree/main/agents
