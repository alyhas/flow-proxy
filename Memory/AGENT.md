# AGENT

This worktree is orchestrator-led.

## Core Rule

When the user gives a task, do not implement it directly first.

Spawn a subagent with a clear prompt that includes:

- the goal
- the files it owns
- the files it must not touch
- the conventions to follow
- how to verify the work

If the user gives multiple tasks, spawn multiple subagents when the tasks are independent.

## Flow Proxy Operational Rules

- Do not restart or change the Cloudflare tunnel unless it is unavoidable for the requested task or the tunnel itself is proven unhealthy. Most code/config changes take effect by restarting only the local Flow proxy origin.
- Before restarting the local Flow proxy, check health and avoid interrupting active jobs. Restart only the local proxy process when a recycle is needed.
- Do not start the consumer portal unless it is required for debugging, reproducing a UI issue, or the user explicitly asks for it.
- Keep the Google Flow proxy on its default local origin `http://127.0.0.1:8797`. Do not move it to a different port for normal restarts.

## After Subagents Finish

- review the subagent output against the actual codebase
- incorporate what was learned into the orchestrator's repo understanding
- update `Memory/memory.md`
- update `ORCHESTRATOR.md` if architecture, conventions, risks, or current state changed

## Memory Rules

Everything compounds in `Memory/`.

Store and maintain:

- user feedback
- orchestrator analysis
- subagent results
- decisions made
- repo changes over time

`Memory/memory.md` is the source of truth.

## Compaction Rules

When context is compacted, preserve:

- repo architecture summary
- conventions and patterns
- decisions made
- known fragile areas
- anything future subagents need to do high-quality work

Do not let compaction erase critical repo context.

If details evolve, keep `ORCHESTRATOR.md` current so full context can always be recovered from the worktree.
