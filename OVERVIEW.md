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
- The supervisor runs in Claude's default permission mode. Its only tools are North star's own (`north_star_tick_criteria`, `north_star_fleet_report`, `north_star_fleet_act`), which are pre-approved and each refuse agents outside its workspace. Any other tool call raises a normal permission prompt for you; it never bypasses prompts.
- The supervisor's report is stored in the workspace metadata and shown in the North star panel. Each workspace keeps one supervisor agent, which you can open from the panel; it is created again if you archive it or it fails.
- **Criteria check:** after each turn of an agent that has an objective with unmet criteria, the supervisor reads the agent's recent timeline and ticks the criteria it shows concrete proof for (command output, a passing check, a file written, the user confirming), with one line of evidence each. Met criteria show their evidence in the panel.

## In the app

- **North star panel** (the "+" tab menu, the Explorer, or Command Center "Open North star"): every agent in the workspace with its live state, objective, criteria and the supervisor's progress and note. With no objective, "Ask agent to set objective" has the agent draft one from its conversation. "Check now" runs the supervisor at once.
- **Header button:** a target button in every workspace header opens the North star panel.
- **New workspace:** when the project has agents with unfinished objectives or open decisions, a picker lists them. Picking one creates a workspace with the screen's settings and starts an agent on that work.
- **`/objective`** opens the panel and, when the agent has no objective, asks it to set one. `/objective objective | criterion | criterion` sets it directly.
- **Composer:** an icon shows the agent's objective in its tooltip; pressing it fills in `/objective`.
- **Sidebar:** a badge for failed, waiting-on-you or drifting agents, or a target when agents have objectives.

## Setup

No settings or accounts. The supervisor uses the Claude provider configured in Paseo. It spends tokens when a signal fires, when "Check now" is pressed, and after each turn of an agent with unmet criteria. Background helper agents are not supervised.

## Data

The supervisor is a regular agent on your configured Claude provider. Its prompts contain each agent's objective, criteria and recent timeline, including tool names, shell commands with clipped output, file paths and edit snippets. Everything else stays in Paseo agent and workspace metadata.

## Limits

- Paseo has no per-tool-call hook, so drift inside one long turn is caught only when the turn ends.
- Sub-agents that a provider runs internally (for example Claude Code's Agent tool) are not Paseo agents; only their calls in the parent's turn are counted.
- The signal is the share of orchestration calls. It does not judge whether other work advanced the objective.
