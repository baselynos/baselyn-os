# The phone's model chip: what is possible, and what was built

Asked 2026-11-27: show in the phone app which model and effort each agent runs on, and change them from the
phone. This note records what the pieces allow today. Hermes references are to v0.23.2 (`ae2a81ccc0`), read
from an installed copy; plug-in and line references are to the app repo (`hermes-plugin/`, `home/`).

**Built:** the read side (`server/app-line/brain.ts`, `agents.card` → `brain`), and since 2026-11-27 the change from
the phone for one talk (part 5). It needs the app repo's plug-in and line service from branch `agent-control`; until
both are installed the card says it can't be changed right now. Part 4 is kept as the reasoning that led there.

## 1. How a profile's model, provider and effort are set

- Model and provider: `model.default` (or `model.model`, or a flat `model:`) and `model.provider` in the
  profile's `config.yaml` (`gateway/run.py:2857-2865`).
- Effort: `agent.reasoning_overrides.<model>` first, matched loosely (provider prefix, dots or dashes), then
  `agent.reasoning_effort`; unset means Hermes' default, medium (`hermes_constants.py:1208-1279`; levels at
  `:1141`; YAML `false` = off, `:1163-1165`).
- A gateway turn resolves: this session's `/model` pick, then `channel_overrides`, then `config.yaml`
  (`gateway/run_turn_prepare.py:191-199`).
- The honest list of models: Hermes' own picker inventory, providers with working credentials and their
  models, served at `GET /api/model/options` (`gateway/platforms/api_server.py:1557`; built by
  `list_authenticated_providers`, `hermes_cli/model_switch_providers.py:1232`). The OS already reads it for its
  own Crew chats (`server/crew-runtime.ts:88-128`), and `effortsFor` there (`:35-42`) gives a route's levels.
- No restart needed: the config is cached on the file's signature and read again when it changes
  (`hermes_cli/config_effective.py:53-64`); the model is part of the cached agent's key, so the next turn
  builds a new one (`gateway/run_agent_cache.py:102-147`). Effort is applied per message (same place).

## 2. What Hermes offers per conversation

- `/model [name] [--provider p] [--global]` and `/reasoning [level] [--global]` (`hermes_cli/commands.py:191-193`,
  `:224-226`; handlers `gateway/slash_commands_model.py:604`, `:992`). With no argument each answers with what
  is in use (`:664-665`, `:1076`).
- A `/model` pick is kept for that session in the session store and survives a gateway restart
  (`slash_commands_model.py:285-300`, `gateway/run_agent_cache.py:149-160`). A reset (a new session) drops it
  (`gateway/session.py:1206-1236`, which does not carry `model_override`; a plain switch does, `:1383`).
  A `/reasoning` pick lives in memory only (`gateway/run_config_loaders.py:350-358`): a restart loses it.
- **It does not go through the app's plug-in.** Every phone message is built with
  `allow_gateway_control=False` (`hermes-plugin/bwapp/adapter.py:342-351`, used by `_start_turn` at `:487`), and
  Hermes only treats text as a command when that flag is true (`gateway/platforms/event.py:198-200`). Only the
  plug-in's own Stop and discard are sent as commands (`adapter.py:279`, `:527`). The line builds the same
  `say` frame for the OS's owner-send (`home/src/os.ts:131`, `home/src/bridge.ts:176`).
- Proven on a throwaway Hermes home with the real gateway, the real plug-in and a fake model (2026-11-27):
  - A `say` frame with the text `/model`, and one with `/reasoning high`: the model was called once each and
    received those words as an ordinary message; the reply was the model's; no pick was set. So the command
    would show in the talk as a message and the agent would answer it as chat.
  - The same words marked as a command (which the plug-in never does for a message): `/reasoning high` set the
    session's level and the next model call carried `reasoning_effort: high`; `/model` listed the models.
    Every answer was refused by the plug-in's own `send` ("There is no app reply for this message",
    `adapter.py:696`), so nothing would reach the phone.
  - `/model no-such-model-xyz` on a custom endpoint was **accepted** with only a warning, and the next turn
    was sent to that model. Hermes does not protect an agent from a model it cannot reach; a caller must
    check the pick against the picker inventory first.
  - After a switch, the session's row in `state.db` (`sessions.model`) held the new model: that column is a
    truthful per-talk reading.

## 3. What the OS already has

- Crew chats in the OS pick a model and effort per chat through Hermes' API server
  (`server/crew-runtime.ts:1-13`, `set` at `:154`): `POST /api/sessions/{id}/model` and `model_options` on each
  turn. That lock is read only by the API server's own turns
  (`gateway/platforms/api_server.py:1937-1962`); an app talk's turn never reads it
  (`gateway/run_turn_prepare.py:191-290`), so it cannot be reused for app talks.
- Saying something as the owner: `sayAsOwner` (`server/app-line/owner-send.ts:19`), an `agent.say` frame to
  the line. It is a message, so part 2 applies.
- The card's `model` was the profile's `model.default` as a plain name (`server/app-line/cards.ts`).

## 4. The ways to change it, and why none is built

- **(a) Per talk, the OS sending `/model` into the talk as the owner.** Does not work: the words arrive as chat
  (part 2). It would also need a check against the inventory first, and a reset would undo it.
- **(b) Per agent, the OS writing the profile's `config.yaml`.** Works in Hermes (part 1), but high risk and not
  for the standard OS: the owner's host keeps model keys under a config lock with a guard that reverts the
  file every two minutes and raises an alert, other hosts have none, and the OS has no YAML writer. It would
  need: a per-host hook the owner approves (on a locked host, changing the lock and applying it with the
  host's own tool), the pick checked against `/api/model/options`, a backup, and a read-back.
- **(c) Hermes' API server or control socket.** No route sets a profile's model or reaches an app talk's
  session pick (`api_server.py:1549-1591`); the control socket has no such verb.

**What a safe change needs (not built):** a control frame on the bridge, next to Stop.
- Plug-in: accept `{"type":"control","profile","talk","id","set":{"model"?, "provider"?, "effort"?}}`, dispatch
  `/model <id> --provider <p>` or `/reasoning <level>` as a command event the way `/discard` is
  (`adapter.py:277-288`), keep the answer off the wire, and reply with a small receipt read back from the
  gateway (the session's model and level). About 40 lines, plus a smoke case.
- Line: forward a new OS frame (`agent.control`) to that bridge frame, as it forwards `agent.say`. About 30
  lines. Both need the root upgrade and a gateway restart.
- OS: offer `/api/model/options` as `brain.models` and `effortsFor` as `brain.efforts`, refuse anything not in
  them, send the control, and answer with the card read back. Scope would be "This talk"; the level is lost
  on a gateway restart and both on a new session, so the card must be read from the gateway's answer or
  `sessions.model`, not remembered.

## 5. What was built for a change (2026-11-27)

- **OS** (`server/app-line/brain.ts`): for `agents.card { agent, talk }` the OS sends `agent.control` on the line's
  private link and gets back what Hermes reports for that talk (its own model and provider, or none; the level its
  next turn runs at). It offers `GET /api/model/options` for that agent (`catalog` in `server/crew-runtime.ts`, the list
  Crew's picker uses; only providers Hermes is signed in to; at most 20 models a provider and 80 in all, always with
  the one in use and the agent's usual one) and `effortsFor` for the model in use. Ids are `provider|model`.
  `set: { model?, effort? }` must name ids from that list, and an effort must be one the chosen model takes; anything
  else is refused before the line hears of it. After a change the card is read from Hermes again.
- **Line** (app repo `home/`): `agent.control` is accepted on the OS link only. The device that asked must still be
  paired, and the talk must be that agent's and take replies.
- **Plug-in** (app repo `hermes-plugin/bwapp/control.py`): a `control` bridge frame. It checks the pair against
  Hermes' own list again, runs `/model <id> --provider <p>` and `/reasoning <level>` for that talk as command events,
  and answers with what the gateway holds afterwards. Proven on a throwaway gateway (`hermes-plugin/tests/smoke_control.py`).
- **Scope, as the card says it:** "This talk, until it starts over. A change of effort also ends when <agent> is
  restarted." A model pick is saved with the talk's Hermes session and survives a gateway restart; a level pick lives
  in the gateway's memory.
- **A talk with no message yet:** the pick is applied at once (Hermes opens the talk's session for it) and the first
  reply comes from the picked model. Nothing is kept waiting on the line.
- **While the agent works in that talk:** refused, "Your agent is working. Change this when the reply is done."
- **A pick that cannot answer:** if the first reply after a change fails, the plug-in puts the talk back on the model
  it had before, and the failed reply says so. See the app repo's `docs/HERMES-BRIDGE.md`.
- **Not built:** a change for every new talk with an agent. That is the profile's `config.yaml` (way (b) in part 4)
  and stays with the owner's host.

## What the phone shows now

A chip with the maker's tag and the model ("GPT", "6.2 Sol"), and the effort ("High").

- **In a talk, with everything installed:** the sheet lists the models that agent can use, each with its maker's tag,
  where it comes from when there are several providers, and "<agent>'s usual" on the profile's own; and the efforts
  the model in use takes. A tap changes that talk and the sheet shows what Hermes then reports.
- **With no talk** (the card opened from Crew): the agent's own model and effort, and "This is how <agent> is set up.
  Open a talk with <agent> to change it for that talk."
- **With the old line service:** the agent's usual settings with no choices to change. The OS returns that card
  before the old service's five-second deadline for a request.
- **When the line, the agent or Hermes' list cannot answer:** the model and effort in use and nothing else, and
  "…It can't be changed from the phone right now." A tap answers "The model and effort can't be changed from the
  phone right now."
