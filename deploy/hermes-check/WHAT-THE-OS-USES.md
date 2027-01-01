# What this OS uses from Hermes

Everything here holds for every owner's OS with a plain Hermes: no changes to Hermes, no plug-in except the phone line's.
Read it against a new Hermes release before that release goes live. What one owner added to their own Hermes (plug-ins,
edits, settings) doesn't belong here; keep that in a list of its own, beside that Hermes.

`scripts/hermes-check.sh <release>` tries the parts marked **tried** for real. The rest has to be read.
A change that makes the OS use something new from Hermes adds its line here.

## Chats (tried)
Start a chat, send words, read the reply as it's written, read it back, rename, stop, add words to a running turn, branch,
change the model. `/api/sessions` and what's under it, `/v1/runs/<id>/stop` and `/steer`, `/v1/models`, `/v1/skills`,
`/v1/capabilities`, `/api/model/options`, each also under `/p/<agent>`. In the stream: `run.started`, `run.completed`,
`run.failed`, `run.cancelled`, `assistant.delta`, `assistant.completed`, `assistant.commentary`, `tool.started`,
`tool.progress`, `tool.completed`, `tool.failed`. (Steer, branch, model and the lists of models and skills: not tried, read them.)
Hermes files: `gateway/platforms/api_server*.py`

## Approvals: "Allow once?" (tried)
The stream's `approval.request` (its `request_id`, `execution_generation`, `choices`) and the answer to
`/v1/runs/<id>/approval`. Hermes refuses an answer with a field missing or one too many. An "always" the owner gave is kept
by Hermes, not by the OS.
Hermes files: `gateway/platforms/api_server_authority_runs.py`, `approval/`

## Settings the owner's Hermes needs
The API server on, with its key (`API_SERVER_KEY` in `.env`). `approvals.mode` other than `off`, or nothing is ever asked.
`approvals.timeout`: how long a question waits. A setting Hermes renamed is ignored without a word.
Hermes files: `hermes_cli/config_defaults.py`, `gateway/config.py`

## The chat database, read only
`state.db` of every agent: the tables `sessions`, `messages`, `session_admissions` and `state_meta`. Lists, search, unread
marks, recaps and "what's it doing now" read it directly, by column name.
Hermes files: `persistence/sqlite/_schema_ddl.py`, `hermes_state_common.py`

## Schedules
Reads `cron/jobs.json` and each run's file in `cron/output/<job>/`. Makes and changes one with `hermes cron create`
(`--name`, `--deliver`, `--timezone`) and `hermes cron edit` (`--schedule`, `--timezone`), and pauses, resumes and runs it.
Hermes files: `cron/jobs.py`, `hermes_cli/cron.py`

## Skills
Reads the `skills/` folders with `.usage.json`, `.bundled_manifest` and `.curator_state`.
Hermes files: `tools/skill_usage.py`, `tools/skills_sync.py`, `agent/curator.py`

## Reminders and sign-ins
`hermes send --to … --json --file -` for a reminder's text. Hermes' own Python and its xAI and Google sign-ins, read where
Hermes keeps them.
Hermes files: `hermes_cli/send_cmd.py`, `hermes_cli/auth_xai.py`

## The phone line's plug-in (`bwapp`, in `deploy/phone-line`)
Runs inside Hermes, so it knows its insides best. It names the versions it accepts and checks every part it needs when it
starts (`compat.py`); with a Hermes it doesn't know, it stays off and the phone's chats don't answer. A release outside its
versions needs a new plug-in first.
Hermes files: `gateway/session_authority.py`, `gateway/session_context.py`, `gateway/platforms/base.py`, `gateway/platforms/event.py`, `hermes_cli/plugins.py`, `approval/gate.py`
