# Linger skills for coding agents

Plain-text instruction files for AI coding agents such as Claude Code or
Codex, if you use one. They let your agent help with Linger the way the
project needs:

- **`linger-help`**: when something doesn't work, or you wonder how to do
  something, your agent answers from the user guide for the version you have,
  and tries to fix it with you. It asks before it changes anything.
- **`linger-report`**: when it turns out to be a bug, on a computer or a phone,
  your agent collects what a report needs, looks
  for an existing issue, and drafts a GitHub issue with nothing private in it.
  It shows you every word and files nothing unless you say yes.
- **`linger-theme`**: your agent makes a color theme from a description, a
  picture, another app's colors or your desktop's theme, and says how to open
  it. Linger shows you how it looks before you keep it.
- **`linger-contribute`**: with a clone of this repository, your agent makes a
  fix and opens a pull request the way [`AGENTS.md`](../AGENTS.md) and
  [the handbook](../docs/handbook.md) require.

These are documents for tools you run yourself, on your own computer, under
your own GitHub account. Linger itself never runs them, and nothing here
sends anything anywhere on its own.

## Getting them

They come with Linger on a computer, in a folder called `agent_skills` inside
the folder Linger is installed in. The
[user guide](../docs/user-guide.md#if-you-use-an-ai-agent) says where that is
on each system. Copy a skill's folder into your agent's skills folder, and
that's it.

On Arch or Omarchy, they're in `/usr/share/linger/agents/skills`, and one
command links them into every agent you have:

```bash
linger-agent-skills
```

On any Linux or Mac, with or without Linger installed, this does the same:

```bash
curl -fsSL https://raw.githubusercontent.com/itsMattGuenther/Linger/main/agents/link-skills.sh | bash
```

Either way the script links the skills into the skills folder of each agent it
finds (`~/.claude/skills`, `~/.codex/skills`, `~/.pi/agent/skills`) and into
the shared `~/.agents/skills`. Nothing else is changed, and a skill you copied
or linked there yourself stays as it is. If you work inside a clone of this
repository, you can also point your agent straight at `agents/skills/`.

Then ask in plain words: "Linger keeps crashing when I open it, can you look
into it and help me report it?"

## The rules they carry

The skills make the agent keep Linger's promises:

- **Your messages stay yours**: no skill reads, sends or sums them up.
- **Nothing on your computer changes without your yes.**
- **Nothing private goes into an issue**: no message text, other people's
  names, server addresses, invite links, or which windows or apps anybody has
  open.
- **Nothing is filed without your yes**, and only if `gh` is already logged
  in. Otherwise you get the finished text to submit yourself.
- **Search first**, including closed issues, so a returning bug is reported as
  a regression rather than a duplicate.
- **No AI attribution** on any issue, comment, commit or pull request.
