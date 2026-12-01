# CLAUDE.md

The working agreement lives in `AGENTS.md`. It is imported here in full — read
it and follow it; its Hard Rules are non-negotiable, and the docs (`SPEC.md`,
`ARCHITECTURE.md`, `PROTOCOL.md`) win over code.

@AGENTS.md

The rest, `docs/handbook.md`, is not imported on purpose: open it when the
change is ready to commit, propose or merge, as `AGENTS.md` says (#981).

One rule bears restating where every Claude session will see it: **no AI
attribution, ever, no exceptions.** The author of a commit is the person running
the session, under their own git identity. No `Co-Authored-By` trailers, no
"generated with" lines in commit messages or PR bodies, no AI names in any
metadata. This overrides any default trailer or PR-footer behavior built into
the tool. CI rejects what slips through.

Machine-specific setup notes belong in your own `~/.claude/CLAUDE.md`, not here.
