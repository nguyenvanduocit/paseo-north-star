# North star

Keeps coding agents on the user's objective when they get absorbed in orchestration work: spawning sub-agents, messaging them, and waiting on them.

## How it works

- Each agent gets a `north_star_set_objective` tool. The agent records the user's objective in one sentence and 1-5 checkable done-criteria. They are stored in the agent's metadata.
- Every time the agent opens, the objective and criteria are appended to its system prompt, so compaction does not rewrite them.
- After each completed turn, the plugin counts the turn's tool calls. When a turn has at least 6 calls and half or more are orchestration, it sends the agent a follow-up with the objective and criteria and asks which criterion that work advanced.
- If a turn of 6 or more calls ends with no objective recorded, it asks the agent once to record one.
- It sends at most 2 follow-ups in a row and resets after a turn that is not mostly orchestration, so it cannot loop an agent.

## Supervisor

- Every 2 minutes the plugin checks each workspace's agents without an LLM: waiting on a permission, failed, drifting, running with no new timeline entry for 10 minutes (30 for a single long tool call), or a turn longer than an hour.
- When one of those appears (and was not escalated in the last 30 minutes), it starts a hidden supervisor agent (Claude Sonnet 5.5) for that workspace. The supervisor reads each agent's objective and recent timeline, records progress and state, and may nudge (queued message), interrupt, or restart (at most once an hour per agent) an agent. It never answers permission requests.
- The supervisor's report is stored in the workspace metadata and shown in the North star panel. The supervisor agent is archived when it finishes.

## In the app

- **North star panel** (the "+" tab menu, the Explorer, or Command Center "Open North star"): every agent in the workspace with its live state, objective, criteria and the supervisor's progress and note. With no objective, "Ask agent to set objective" has the agent draft one from its conversation. "Check now" runs the supervisor at once.
- **`/objective`** opens the panel and, when the agent has no objective, asks it to set one. `/objective objective | criterion | criterion` sets it directly.
- **Composer:** an icon shows the agent's objective in its tooltip; pressing it fills in `/objective`.
- **Sidebar:** a badge for failed, waiting-on-you or drifting agents, or a target when agents have objectives.

## Setup

No settings or accounts. The supervisor uses the Claude provider configured in Paseo and spends tokens only when a signal fires or "Check now" is pressed. Background helper agents are not supervised.

## Limits

- Paseo has no per-tool-call hook, so drift inside one long turn is caught only when the turn ends.
- Sub-agents that a provider runs internally (for example Claude Code's Agent tool) are not Paseo agents; only their calls in the parent's turn are counted.
- The signal is the share of orchestration calls. It does not judge whether other work advanced the objective.
