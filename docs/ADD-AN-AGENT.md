# Adding another agent

For the agent that's asked to do it. In **Crew → Agents → Add Another** the owner presses a kind (Researcher, Creator,
Builder, Lookout) or Make Your Own, and a request to you is typed into a new chat: a name, what it does, how it talks.
Nothing has been set up yet when you read it. These are the steps, in order.

An agent is a **Hermes profile** of its own: its own voice (`SOUL.md`), memory, skills and schedules. One agent is
enough for most people. Another one is worth it when the work or the voice is really different.

## 1. Settle it with the owner

Ask only for what's missing, in one message: the name, what it does (one or two lines), how it talks, and whether it may
use the same accounts you do. Then say what you're about to do and wait for a yes. Two things need that yes: the new
agent gets a copy of your keys (or none), and the OS restarts once at the end (about 15 seconds; open terminals reconnect).

## 2. Make its profile

The id is short, lowercase letters and digits (`scout`). It becomes a folder, an address and the end of a key's name.

```bash
hermes profile list                                   # the id must be free
hermes profile create scout --clone-from default --description "Looks things up and compares"
hermes profile create scout --no-credentials --description "…"     # instead: none of your keys; set its model after
```

A clone brings your settings, keys and skills. It never brings the messaging bots: two agents can't share one bot.

## 3. Give it a voice

Write `~/.hermes/profiles/<id>/SOUL.md` yourself: who it is, what it does, what it never does, how it talks, who the
owner is. Don't leave your own there: two agents with one voice are one agent. Keep the owner's standing rules (what
needs a yes, what's private) word for word. Show the owner the text before you save it.

## 4. Let the OS reach it

The OS asks Hermes' API at `<hermes.api>/p/<id>`, so one Hermes gateway has to answer for every profile
(`gateway.multiplex_profiles: true` in the default profile's `config.yaml`; check, don't assume). Turning that on, or a
gateway that has to restart to see the new profile, drops whatever the agents are doing: **ask first**.

Then, on the machine the OS runs on:

1. The profile's own `.env` has an `API_SERVER_KEY`. A clone has yours: give the new agent one of its own.
2. The same value goes in the OS's env file as `HERMES_KEY_<ID>` (capitals). Move it with a command that never prints it,
   and leave the file's mode at 600.

   ```bash
   ( umask 077; K=$(openssl rand -hex 32); P=~/.hermes/profiles/scout/.env
     { grep -v '^API_SERVER_KEY=' "$P"; echo "API_SERVER_KEY=$K"; } > "$P.new" && mv "$P.new" "$P"
     echo "HERMES_KEY_SCOUT=$K" >> <the OS's env file> )
   ```

3. In the OS's config file, add it to `hermes.profiles`, after the ones there (the first one is the owner's main agent):

   ```json
   { "id": "scout", "name": "Scout", "role": "Research" }
   ```

`docs/INSTALL.md` says where both files are. If you may not write them on this OS, stop here and give the owner the two
lines to add, never the key itself in chat (`secrets.ask` is the way to hand one over).

## 5. Restart the OS and check

Restart the OS's service with the owner's yes, then look at the real thing:

- Crew shows the new face, and a new chat with it gets an answer in its own voice.
- Its first schedule, if the owner wanted one, is in Crew → Schedules (`hermes -p <id> cron create …`).
- Say what you made, what it can reach, and what it can't. If a step didn't work, say which one.

To take an agent off the OS, remove its line from `hermes.profiles` and restart. Its profile and chats stay where they
are. Deleting a profile is the owner's own step.
