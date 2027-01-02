// Help's answers: one per question someone new asks ("Where's the call list?"), in the Field Manual voice: short
// sentences, the exact button in [square brackets], 3 to 6 steps. How a step is written, and how each OS shows only
// its own answers, is in lib/help.ts. test/help.test.ts checks every answer (its link, its area, its length, every
// [button] is a word the OS really shows); test/help-browser.test.ts clicks through each one in demo mode on a computer
// and on a phone. A view that's renamed or a button whose words change fails those tests until its answer is fixed.
//
// Adding one: give it an id, the question as a person would ask it (plus other ways to ask it in `also`), the area it
// goes under, the switches it `needs`, where "Take me there" goes (`go`, and the `view` that lands on), and the steps.
// A how-to video goes beside it when its lesson.json asks the same question or names this id in `help`.
import type { FeatureKey } from "./instance-defs.ts";
import type { HelpTopic } from "./help.ts";
import { placeInto, type AddonClient } from "./addon.ts";
import { ADDON_CLIENTS } from "../../addons/client.ts";

// the add-ons' own answers and videos (addons/client.ts; none on main), each answer after the core one it names
const CLIENTS: readonly AddonClient[] = ADDON_CLIENTS;

/** Which how-to videos this build shows, by the `area` in their lesson.json: the switches that area needs, or null
 *  while what the videos film isn't in this build yet. A video whose area isn't listed shows wherever its answer does
 *  (or under More videos when no answer asks its question). */
export const LESSON_AREAS: Record<string, FeatureKey[] | null> = { ...(Object.assign({}, ...CLIENTS.map((c) => c.help?.lessonAreas ?? {})) as Record<string, FeatureKey[] | null>),
  "Music": ["music"], // Kira's how-to 15: fixing a song (Find another, It's right, Use a link)
};

export const HELP_TOPICS: HelpTopic[] = [
  { id: "calendar", q: "Where is my Calendar?", area: "start", needs: ["calendar"], for: ["owner"], view: "calendar", go: "?view=calendar", lands: "Agenda",
    intro: "Everything your OS has a date for: reminders, tasks, ship dates and school work. It only shows them; it never changes them.",
    steps: [{open:"calendar"}, "Click [Today] to come back to today.", "Click [Agenda] to see one day at a time.", {say:"Open something to see where it came from. Tick it when it's done: the tick stays in the Calendar.",do:[]}, {say:"The side panel lists the calendars it reads. Click one to see only that one. It says so there if one couldn't be read.",do:[]}],
  },
  // ── Getting around ───────────────────────────────────
  {
    id: "where-is-everything", q: "Where is everything?", area: "start", view: "command", go: "?view=command", lands: "Needs You",
    also: ["Where do I start?", "I'm lost", "What is all this?", "How does the OS work?"],
    steps: [
      { open: "command", then: "It's your home page: what needs you today." },
      { say: "Every other area has its own button in the same bar. Point at one to see its name.", phone: "Every other area has its own button at the bottom. <More> holds the rest.", do: [], phoneDo: [{ see: "More" }] },
      { say: "Lost? Click <Search> at the top and type what you're looking for.", do: [{ click: "Search" }, { see: "Type a command" }, { key: "Escape" }] },
      { say: "Click <Help> in the bar on the left any time to come back here.", phone: "Tap <More> at the bottom, then [Help], to come back here any time.", do: [{ see: "Help" }], phoneDo: [{ click: "More" }, { see: "Help" }] },
    ],
  },
  {
    id: "first-things", q: "What should I do first?", area: "start", needs: ["crew"], view: "command", go: "?view=command", lands: "Needs You",
    also: ["Getting started", "I'm new here", "What can {agent} do?", "What do I ask my agent?", "Ideas"],
    steps: [
      { open: "command" },
      { say: "Give {agent} something small and real: plan my week, or write a reply to this message.", do: [{ see: "Needs You" }] },
      { say: "Start a project for each client or big job. Its files, tasks and chats stay together.", needs: ["projects"] },
      "Read what comes back before you use it. An agent can be wrong. Tell it so, and it tries again.",
      "Anything that waits for you shows up here, on Command.",
    ],
  },
  {
    id: "who-sees-what", q: "Who can see what's on my OS?", area: "start", for: ["owner"], view: "command", go: "?view=command",
    also: ["Privacy", "Is this private?", "Who can sign in?", "Where does my chat go?", "Is my data safe?"],
    steps: [
      "With a password on your OS, only people who sign in can open it.",
      "A project you share is one web page. It shows the project's brief and the parts you picked.",
      "What you write to an agent goes to the AI it runs on, like ChatGPT or Claude.",
      "So keep passwords and keys out of a chat. When an agent needs one, it asks with a private card on Command.",
    ],
  },
  {
    id: "search-anything", q: "How do I find something fast?", area: "start", view: "command", go: "palette", lands: "Type a command",
    also: ["Search", "Where is the search?", "Find a page", "Jump to an area"],
    steps: [
      { say: "Click <Search> at the top. Or press {⌘K}.", phone: "Tap <Search> at the top.", do: [{ click: "Search" }] },
      { say: "Type a word: an area, an agent, a project, a question, or words from a note or a task.", do: [{ type: "Library", into: "Type a command" }] },
      { say: "Click the answer, or press {Enter} for the top one.", do: [{ key: "Enter" }] },
    ],
  },
  {
    id: "show-without-my-things", q: "How do I show my OS without showing my own things?", area: "start", needs: ["demo"], view: "settings", go: "?view=settings&section=startup", lands: "Demo Mode",
    also: ["Demo mode", "Sample data", "Take a screenshot", "Show a friend", "Record my screen", "Hide my things"],
    steps: [
      { open: "settings" },
      "Click [System], then [Start-Up] at the top of the page.",
      { say: "Turn on [Demo Mode]. The OS fills with made-up people, projects and numbers.", do: [{ see: "Demo Mode" }] },
      "Your most private areas, like Finance and Files, say they're hidden. Your name and your agents' names still show.",
      { say: "Click [DEMO] at the top to turn it off. Your own things come back.", do: [{ css: ".demo-toggle" }] },
    ],
  },
  {
    id: "how-to-videos", q: "Where are the how-to videos?", area: "start", view: "settings", go: "?view=settings&section=training", lands: "Training",
    also: ["Training", "Videos", "Watch how to do it", "Tutorials", "I'm lost, show me"],
    steps: [
      { open: "settings" },
      "Click [System], then [Training] at the top of the page.",
      { say: "The how-to videos are there. Click one to play it. A new OS may not have any yet.", do: [{ see: "Training" }] },
      { say: "[Steps] opens its answer in Help. [Take me there] goes straight to that page.", do: [{ see: "Steps" }, { see: "Take me there" }] },
    ],
  },
  {
    id: "connect-phone", q: "How do I connect or remove a phone?", area: "setup", needs: ["appLine"], for: ["owner"],
    view: "settings", go: "?view=settings&section=phones", lands: "Connected Phones",
    also: ["Add a phone", "Pair my phone", "Disconnect a phone", "Phone app"],
    steps: [
      { open: "settings" },
      "Click [Phones and Alerts], then [Phones], then [Add a phone].",
      "Open the app on your phone and scan the code. The code works once and expires in two minutes.",
      "Compare the number here with the number shown on the phone. Choose [Approve] if it matches, or [Refuse].",
      "To disconnect a phone, choose [Remove] next to it and confirm.",
    ],
  },
  {
    id: "stable-or-nightly", q: "Am I on Stable or Nightly?", area: "setup", for: ["owner"],
    view: "settings", go: "?view=settings&section=updates", lands: "Release Notes",
    also: ["Update track", "Which version am I on?", "Beta", "Switch to Nightly", "Go back to Stable"],
    steps: [
      { open: "settings" },
      { say: "Click [System], then [Updates]. The map shows both, with a pin where you are.", do: [{ click: "System" }, { click: "Updates" }, { see: "You Are Here" }] },
      { say: "Stable gets tested versions. Nightly gets each change sooner. Click [Stable] or [Nightly] to pick one.", do: [{ click: "Nightly" }, { see: "You follow" }, { click: "Stable" }] },
      { say: "Picking one changes nothing by itself. Your OS moves when you click [Update now].", do: [{ see: "Update now" }] },
      { say: "On a computer, the badge beside the OS’s name says which one you picked.", do: [] },
      { say: "No map there? Your OS is sent its updates, so there’s nothing to pick.", do: [] },
    ],
  },
  {
    id: "update-os", q: "How do I update the OS, or remove it?", area: "setup", for: ["owner"],
    view: "settings", go: "?view=settings&section=updates", lands: "Release Notes",
    also: ["New version", "Upgrade", "Refresh to update", "My OS looks old", "Uninstall", "Delete the OS"],
    steps: [
      { open: "settings" },
      "Click [System], then [Updates]. It says whether you’re up to date.",
      { say: "If something new is ready, read what changed, then click [Update now]. If the new version doesn’t start, the old one comes back by itself.", do: [] },
      { say: "A window that was open during an update keeps its old screens. Click <Refresh to update>, the yellow arrows at the top, when you see them.", do: [] },
      { say: "To remove an OS you set up with one command, run that command again with --uninstall at the end. Your files stay.", do: [] },
    ],
  },
  {
    id: "read-recordings", q: "Where can I read or play my recordings?", area: "setup", needs: ["appLine"], for: ["owner"],
    view: "settings", go: "?view=settings&section=phones", lands: "View recordings",
    also: ["Recording notes", "Recording transcript", "Play a recording"],
    steps: [
      { open: "settings" },
      "Click [Phones and Alerts], then [Phones], then [View recordings].",
      "Choose a recording to see its notes, to-dos, and who said what. Choose [Play recording] to hear it.",
    ],
  },
  {
    // Settings → Sign-ins → Connect a computer (server/connect.ts): the answer an agent points its owner to when asked
    // "how do I get Claude on my Mac onto my OS?"
    id: "connect-computer", q: "How do I connect Claude on my computer?", area: "setup", for: ["owner"], view: "settings", go: "?view=settings&section=signins", lands: "Connect a computer",
    also: ["Connector", "MCP", "Claude on my Mac", "Claude Code on my laptop", "Give Claude my OS's tools", "Connect my computer", "Link my computer", "AI usage from my computer"],
    intro: "Claude on your own Mac gets this OS's tools: add a task, file something, draft a post. It can add and edit. It can't delete, publish, pay or change settings.",
    steps: [
      { open: "settings" },
      "Click [Accounts], then [Sign-ins] at the top of the page.",
      { say: "Scroll to Claude on Your Computer and click [Connect a computer]. A line to copy shows up.", do: [{ click: "Connect a computer" }, { see: "Copy" }] },
      { say: "Click [Copy] beside it. On your Mac, open Terminal, paste it and press Return. It works once, for 10 minutes.", do: [{ see: "Copy" }] },
      { say: "When Terminal says Connected, start a new Claude session. The Mac is listed here from then on, with a bin to take it off.", do: [] },
    ],
    tip: "The Mac needs Node.js first (nodejs.org). Its Claude Code and Codex use then shows under AI Usage, as token counts only.",
  },
  {
    id: "switch-spaces", q: "How do I switch spaces?", area: "start", needs: ["spaces"], view: "command", go: "spaces", lands: "Pick a space, then a project",
    also: ["Work space", "Family space", "School space", "Where did my tabs go?"],
    intro: "The OS has three spaces: Work, Family and School. Each one shows only its own buttons and tabs.",
    steps: [
      { say: "Click the space name at the top left. It says [Work] when you're in Work.", do: [{ click: "Work" }] },
      "Pick [Family], [School] or [Work].",
      { say: "The bar changes to that space. Anything you had open waits where you left it.", do: [] },
      { say: "Switch back the same way.", do: [] },
    ],
  },

  // ── Calls and leads ──────────────────────────────────

  // ── Your agent ───────────────────────────────────────
  {
    id: "chat-with-agent", q: "How do I start a chat with {agent}?", area: "agent", needs: ["crew"], view: "agents", go: "?crew=chat&profile={agentProfile}",
    also: ["Talk to my agent", "Message {agent}", "New chat", "Ask {agent} something"],
    steps: [
      { open: "agents" },
      { say: "Click [New Chat] at the top. The box is ready to type in.", phone: "Tap [{agent}] on the page." },
      { say: "Type your message in the box.", do: [{ type: "Can you turn this week's notes into a short plan?", into: "Message {agent}" }] },
      { say: "Press {Enter} to send. The answer shows up right there.", phone: "Tap the arrow to send. The answer shows up right there.", do: [{ see: "Send" }] },
    ],
  },
  {
    id: "send-while-busy", q: "What if I write while {agent} is still working?", area: "agent", needs: ["crew", "sendModes"], view: "agents", go: "?crew=chat&profile={agentProfile}",
    also: ["Queue, Steer or Interrupt", "Stop my agent", "Change my mind", "Add to what it's doing", "Send now or later"],
    steps: [
      { open: "agents" },
      { say: "Click [New Chat] at the top, or open a chat.", phone: "Tap [{agent}] on the page, or open a chat.", do: [{ click: "New Chat" }], phoneDo: [{ click: "{agent}" }] },
      { say: "Click the arrow beside the send button.", do: [{ css: ".send-split .btn:last-child" }] },
      { say: "[Queue] waits until they finish. [Steer] adds to the task they're on now.", do: [{ see: "Queue" }, { see: "Steer" }] },
      { say: "[Interrupt] stops them, and your message starts something new.", do: [{ see: "Interrupt" }] },
    ],
    tip: "It keeps your pick until you change it.",
  },
  {
    id: "agent-readme", q: "Where's my agent's readme?", area: "agent", needs: ["crew"], view: "agents", go: "?crew=chat&profile={agentProfile}",
    also: ["Readme", "My agent's instructions", "Agent's file", "How does my agent work?"],
    intro: "Your agent keeps its own readme. The quickest way to it is to ask.",
    steps: [
      { open: "agents" },
      { say: "Click [New Chat] at the top. The box is ready to type in.", phone: "Tap [{agent}] on the page." },
      { say: "Type: Send me your readme. Then press {Enter}.", phone: "Type: Send me your readme. Then tap the arrow.", do: [{ type: "Send me your readme.", into: "Message {agent}" }, { see: "Send" }] },
      { say: "Click the file in {agent}'s answer. It opens right here.", do: [] },
    ],
  },
  {
    id: "overnight-review", q: "What is the overnight review?", area: "agent", needs: ["review"], for: ["owner"], view: "command", go: "?view=command", lands: "Overnight Review",
    also: ["Morning review", "What broke overnight?", "What needs a look?", "Dreaming"],
    steps: [
      { open: "command" },
      { say: "Find Overnight Review on Command. Each morning it lists what failed, what's waiting on you and what's gone unused.", do: [{ see: "Overnight Review" }] },
      { say: "Click a line to go where it is. Ask your agent puts a note in a new chat for you to send.", do: [] },
    ],
  },
  {
    id: "skills", q: "Which skills do my agents use?", area: "agent", needs: ["crew", "skills"], for: ["owner"], view: "agents", go: "?crew=skills", lands: "Skills",
    also: ["Unused skills", "Skill curator", "Clean up skills", "What can my agent do?"],
    steps: [
      { open: "agents" },
      { side: true },
      { say: "Click [Agents] at the top, then [Skills].", phone: "Tap [Skills] in the list." },
      { say: "Pick an agent. Under [Filter], Unused shows the skills nobody has touched in a month.", do: [{ click: "Whose skills" }, { click: "{other}" }, { see: "Filter" }, { click: "Which skills" }, { see: "Unused" }] },
    ],
  },
  {
    id: "ai-usage", q: "How much AI am I using?", area: "agent", needs: ["crew", "usage"], for: ["owner"], view: "agents", go: "?crew=usage", lands: "AI Usage",
    also: ["Tokens", "AI cost", "Limits", "When does my limit reset?", "How much is left this week?"],
    steps: [
      { open: "agents" },
      { side: true },
      { say: "Click [Agents] at the top, then [AI Usage].", phone: "Tap [AI Usage] in the list." },
      "Click [Limits]. It shows how much of each plan is left, and when it starts over.",
      "Click [Cost]. It's an estimate at list prices, not a bill.",
    ],
  },
  {
    id: "year-recap", q: "How do I see my year with my agents?", area: "agent", needs: ["crew", "recap"], for: ["owner"], view: "agents", go: "?crew=recap", lands: "Year Recap",
    also: ["Year Recap", "Wrapped", "My year in review", "Share my recap", "Recap video", "How many messages did I send?"],
    intro: "It counts messages and steps on this OS. It never shows what anybody said.",
    steps: [
      { open: "agents" },
      { side: true },
      { say: "Click [Agents] at the top, then [Year Recap].", phone: "Tap [Year Recap] in the list." },
      { say: "It plays by itself. Click the right side for the next screen, the left side to go back, and hold to stop it.", phone: "It plays by itself. Tap the right side for the next screen, the left side to go back, and hold to stop it.", do: [{ css: ".recap-tap.next" }, { css: ".recap-tap.back" }] },
      "Click [Share] for a picture or a video.",
      { say: "What the AI would cost stays out of both unless you turn it on there.", do: [] },
    ],
  },
  {
    id: "new-schedule", q: "How do I schedule a job for an agent?", area: "agent", needs: ["crew", "schedules"], for: ["owner"], view: "agents", go: "?crew=schedules", lands: "Schedules",
    also: ["Schedule a task", "Every morning", "Recurring job", "Cron job", "Pause a job", "Run a job now", "Change the time"],
    steps: [
      { open: "agents" },
      { side: true },
      { say: "Click [Schedules] at the top.", phone: "Tap [Schedules] in the list." },
      "Click [New Schedule].",
      { say: "Pick the agent, say when, and write the task the way you'd tell it. Then press Schedule it.", do: [] },
    ],
  },
  {
    id: "approvals", q: "Where are approvals?", area: "agent", needs: ["approvals"], for: ["owner"], view: "agents", go: "?crew=approvals", lands: "Approvals",
    also: ["Approve a request", "What's waiting on me?", "OK something", "Permission"],
    steps: [
      { open: "agents" },
      { side: true },
      { say: "Click [Chats] at the top. Whatever waits for you is first in the list, under Needs You.", phone: "Tap [Approvals] in the list.", do: [{ click: "Chats" }], phoneDo: [{ click: "Approvals" }] },
      { say: "Each one says what the agent wants to do. Read it, then answer it there.", do: [{ see: "Needs You" }], phoneDo: [{ see: "Allow once" }] },
    ],
  },
  {
    id: "find-old-chat", q: "How do I find an old conversation?", area: "agent", needs: ["crewSearch"], view: "agents", go: "?crew=search", lands: "Search every crew chat",
    also: ["Search chats", "What did {agent} say?", "Find a message"],
    steps: [
      { open: "agents" },
      { side: true },
      { say: "Click <Search every chat> at the top.", phone: "Tap [Search messages] in the list." },
      { say: "Type a word you remember into [Search every crew chat].", do: [{ type: "thumbnail", into: "Search every crew chat" }] },
      { say: "Click a result to open that conversation.", do: [{ css: ".cs-snip" }] },
    ],
  },
  {
    id: "export-chat", q: "How do I take a chat to another AI?", area: "agent", needs: ["crew"], view: "agents", go: "?crew=chat&profile={agentProfile}",
    also: ["Export a chat", "Save a conversation", "Chat as Markdown", "Download a chat", "Copy a whole chat"],
    steps: [
      { open: "agents" },
      { side: true },
      { say: "Open the conversation you want.", do: [{ css: ".chat-row:not(.asks)" }], phoneDo: [{ css: ".side .chat-row" }] },
      { say: "Click ⋯ at the top of the chat.", do: [{ click: "More for this chat" }] },
      { say: "Pick [Copy as Markdown] and paste it into any AI. Or [Download the chat], or [Save the chat to Library].", do: [{ see: "Copy as Markdown" }, { see: "Download the chat" }, { see: "Save the chat to Library" }] },
    ],
  },
  {
    id: "bring-in", q: "How do I bring another agent or AI into a chat?", area: "agent", needs: ["crew", "rooms"], for: ["owner"], view: "agents", go: "?crew=chat&profile={agentProfile}",
    also: ["Add someone to a chat", "Group chat from a chat", "Ask Claude and Codex too", "Get a second opinion", "Deliberate", "Have the agents make a plan"],
    intro: "The chat becomes a room. Everyone you add reads what was said so far, and the project's running note when it's a project chat.",
    steps: [
      { open: "agents" },
      { side: true },
      { say: "Open the conversation.", do: [{ css: ".chat-row:not(.asks)" }], phoneDo: [{ css: ".side .chat-row" }] },
      { say: "Click ⋯ at the top of the chat, then [Bring someone in]. Pick who joins: agents, Claude or Codex, or an AI you connected.", do: [{ click: "More for this chat" }, { click: "Bring someone in" }, { click: "{other}" }] },
      { say: "Pick [Chat together], or [Deliberate & propose a plan]. With a plan, each one gives a take, then the lead writes the plan.", do: [{ see: "Chat together" }, { click: "Deliberate & propose a plan" }] },
      { say: "Click [Start the room], or [Start and deliberate].", do: [{ see: "Start and deliberate" }] },
    ],
    tip: "In any room, the [Deliberate] switch by the message box asks for takes and a plan on that one message.",
  },
  {
    id: "connect-ai", q: "How do I add another AI to my rooms?", area: "agent", needs: ["crew"], for: ["owner"], view: "settings", go: "?view=settings&section=connectors", lands: "Connect an AI",
    also: ["Connect an AI", "OpenAI key", "OpenRouter", "Ollama", "Use GPT in a room", "Add a model"],
    intro: "Any AI with an OpenAI-style chat address can sit in a room. That covers OpenAI, OpenRouter, a company gateway, or Ollama at home. It sees only what's said in that room.",
    steps: [
      { open: "settings" },
      "Click [Crew and AI], then [Connect an AI] at the top of the page.",
      { say: "Click [Connect an AI] under the list, then pick where to start, like [OpenRouter].", do: [{ css: ".conn-add" }, { see: "OpenAI" }, { see: "Ollama on this computer" }, { click: "OpenRouter" }] },
      { say: "Put in the model's name and the key, if it has one. The key is kept on the OS and never shown again.", do: [{ see: "The model name the service uses" }, { see: "Paste the key" }] },
      { say: "Click [Connect and test]. Its card says whether it answered.", do: [{ see: "Connect and test" }] },
    ],
  },
  {
    id: "save-a-link", q: "How do I save a post I like?", area: "agent", needs: ["crew", "content"], for: ["owner"], view: "agents", go: "?crew=saved",
    also: ["Instagram link", "Save a Reel", "Inspiration", "Paste a link", "Copy a post", "TikTok", "Make one like this"],
    steps: [
      { open: "agents" },
      { say: "Click [Saved] at the top.", only: "wide" },
      { say: "Copy the post's link in Instagram, X, TikTok or YouTube, then paste it into [Paste a link].", only: "wide", do: [{ see: "Paste a link" }] },
      { say: "Click a picture, then [Make One Like This], and an agent gets it with your words.", only: "wide", do: [{ css: ".sv-item" }, { see: "Make One Like This" }] },
      { say: "Tap [{agent}] on the page.", only: "phone" },
      { say: "Paste the post's link and say what you like about it. The page with everything you saved is on a computer.", only: "phone", do: [{ type: "https://www.instagram.com/reel/sample I like how fast it starts", into: "Message {agent}" }] },
    ],
  },
  {
    id: "keep-a-video", q: "How do I keep a copy of a YouTube video?", area: "work", needs: ["content", "youtube"], for: ["owner"], view: "content", go: "?view=content",
    also: ["Download from YouTube", "YouTube transcript", "Save a video", "What does this video say?"],
    steps: [
      { open: "content" },
      { side: true },
      "Click [Ideas & Sources] in the list, then [Downloads] at the top.",
      { say: "Paste the video's link and click [Download].", do: [{ see: "Download" }] },
      "It goes into the Library, in a folder of its own. Its picture and its words go with it, when it has them.",
    ],
    tip: "Using a clip in your own video? Say whose it is.",
  },
  {
    id: "add-agent", q: "How do I add another agent?", area: "agent", needs: ["crew"], for: ["owner"], view: "agents", go: "?crew=agents",
    also: ["New agent", "Another bot", "More agents", "Make an agent", "Change how my agent talks", "Give my agent a personality"],
    steps: [
      { open: "agents" },
      { say: "Click [Agents] at the top.", only: "wide" },
      { say: "Under Add Another, pick a kind, or [Make Your Own].", only: "wide", do: [{ see: "Make Your Own" }, { css: ".ag-kind" }] },
      { say: "It types the request to {agent} for you. Change any of it, then send. {agent} asks before anything restarts.", only: "wide", do: [{ see: "Send" }] },
      { say: "Tap [{agent}] on the page.", only: "phone" },
      { say: "Type: set up another agent for me. Say its name, what it does and how it talks.", only: "phone", do: [{ type: "Set up another agent for me. Its name is Scout, and it looks things up.", into: "Message {agent}" }] },
    ],
    tip: "One agent is enough for most people. Another one helps when the work or the voice is really different.",
  },
  {
    id: "artifacts", q: "How do I get a game, a 3D world or a demo made for me?", area: "agent", needs: ["artifacts"], for: ["owner"],
    view: "artifacts", go: "?view=artifacts", lands: "Artifacts",
    also: ["Artifacts", "Artifact", "Mini game", "3D world", "Wireframe", "Interactive page", "Demo", "Play"],
    steps: [
      { open: "artifacts" },
      { say: "Ask any of your agents in a chat: “Make me an artifact: a memory game with our cats.”", do: [] },
      { say: "Tap the link it sends, or open it here. It fills the screen, on the phone too.", do: [{ click: "Cleaning Day: Pick a Look" }] },
      { say: "Play, tick or pick. What you do in it is remembered, and your crew can read it.", do: [] },
      { say: "Want it different? Say so in the chat. It comes back as a new version, and [Older Versions] keeps the ones before.", do: [{ css: ".art-play [aria-label=More]" }, { see: "Older Versions" }] },
    ],
  },
  {
    id: "crew-working", q: "What is the crew working on?", area: "agent", needs: ["crew"], view: "agents", go: "?crew=roster",
    also: ["What are the agents doing?", "Is my agent busy?", "Agent status"],
    steps: [
      { open: "agents" },
      { say: "Your chats are at the left. One an agent is on right now says Working, and what needs you is first.", phone: "Each line is one agent. It says what that agent is doing now.", do: [], phoneDo: [{ see: "The Crew" }] },
      { say: "More than one agent? Click a face at the top for only that agent's chats.", phone: "Tap a line to chat with that agent.", do: [{ click: "Only {other}'s chats" }], phoneDo: [{ click: "Chat with {other}" }] },
    ],
  },
  {
    id: "channels", q: "What are channels?", area: "agent", needs: ["crew", "channels"], for: ["owner"], view: "agents", go: "?crew=channel", lands: "Catch Up",
    also: ["Where are my channels?", "Where do my agents post?", "Discord", "Recaps", "What is unread?", "Catch up"],
    steps: [
      { open: "agents" },
      { say: "Click [Updates] at the top. What your agents post in every channel is there, newest first.", only: "wide" },
      { say: "For one channel on its own, click <More> on that page, then [Open Channels].", only: "wide", do: [{ css: ".page-head [aria-label='More']" }, { click: "Open Channels" }] },
      { side: true },
      { say: "Find [Channels] in the list. Each line with a # is one channel.", do: [{ see: "Channels" }] },
      { say: "Click a channel to read it. A number beside it means something new.", do: [{ css: ".ch-row.unread" }] },
      { say: "Click [Mark read] at the top once you have seen it.", do: [{ see: "Mark read" }] },
    ],
    tip: "Your agents post what they find and finish in channels, so it is all in one place.",
  },
  {
    id: "post-in-channel", q: "How do I write in a channel?", area: "agent", needs: ["crew", "channels"], for: ["owner"], view: "agents", go: "?crew=channel", lands: "Catch Up",
    also: ["Send a message in a channel", "Ask an agent in a channel", "Drop a link", "Save a note", "New thread", "Mention an agent"],
    steps: [
      { open: "agents" },
      { say: "Click [Updates] at the top, then <More> and [Open Channels].", only: "wide", do: [{ click: "Updates" }, { css: ".page-head [aria-label='More']" }, { click: "Open Channels" }] },
      { side: true },
      { say: "Click a channel under [Channels].", do: [{ css: ".ch-row" }] },
      { say: "Type in the box at the bottom. Press {Enter} or click [Post] to send it.", do: [{ type: "New window sign goes up Friday.", into: "Message #" }, { see: "Post" }] },
      { say: "The line beside the button says who it goes to. Type @ and a name to ask one agent.", do: [{ see: "Post" }] },
      { say: "Click + in the message box, then [New thread], to start a fresh chat with an agent from there.", do: [{ click: "Who it goes to" }, { see: "New thread" }] },
    ],
    tip: "[Just a note], in the same + list, keeps your words there. Nobody is asked.",
  },
  {
    id: "new-channel", q: "How do I make a channel?", area: "agent", needs: ["crew", "channels"], for: ["owner"], view: "agents", go: "?crew=channel&channel=new", lands: "New Channel",
    also: ["Add a channel", "Add a section", "Rename a channel", "Archive a channel", "Who answers in a channel?"],
    steps: [
      { open: "agents" },
      { say: "Click [Updates] at the top, then <More> and [Open Channels].", only: "wide", do: [{ click: "Updates" }, { css: ".page-head [aria-label='More']" }, { click: "Open Channels" }] },
      { side: true },
      { say: "Click the + beside [Channels]. Then pick [New channel].", do: [{ see: "Channels" }, { click: "New channel or section" }, { click: "New channel" }] },
      { say: "Give it a name and say what it is for.", do: [{ type: "window-signs", into: "Channel name" }, { type: "Ideas and photos for the front window", into: "What the channel is for" }] },
      { say: "Pick who answers, or leave it at [Nobody]. Then click [Create channel].", do: [{ see: "Who answers" }, { see: "Nobody" }, { see: "Create channel" }] },
    ],
    tip: "Right-click a channel to rename it, move it or archive it.",
  },

  // ── Messages with people ─────────────────────────────
  {
    id: "message-someone", q: "How do I message someone on their own OS?", area: "people", needs: ["messages"], for: ["owner"], view: "messages", go: "?view=messages&person=new", lands: "I Have an Invite",
    also: ["Messages", "Invite someone", "Add a person", "Talk to someone on their OS", "Text another OS", "Connect with someone"],
    steps: [
      { open: "messages" },
      { say: "Click [Add a person].", do: [{ click: "Add a person" }] },
      { say: "Click [Make an invite], then [Copy]. Send it to them in a text or an email.", do: [{ see: "Make an invite" }] },
      { say: "Got an invite from them instead? Paste it under [I Have an Invite] and click [Use this invite].", do: [{ see: "I Have an Invite" }, { see: "Use this invite" }] },
      { say: "Once you're linked, open their chat and click ⋯, then [Check words]. Read the twelve words to each other on a call.", do: [{ click: "Sam" }, { click: "More for Sam" }, { click: "Check words" }], phoneDo: [{ css: ".msg-page-back" }, { click: "Sam" }, { click: "More for Sam" }, { click: "Check words" }] },
    ],
    tip: "An invite works once, for 24 hours. Your agents never see your messages.",
  },
  {
    id: "send-locked-note", q: "How do I send a password safely?", area: "people", needs: ["messages"], for: ["owner"], view: "messages", go: "?view=messages", lands: "Add a person",
    also: ["Locked note", "Send a key", "Share a password", "Wi-Fi password", "Send a code", "Send a secret"],
    steps: [
      { open: "messages" },
      { say: "Click the person you're sending it to.", do: [{ click: "Robin" }] },
      { say: "Click + beside the message box, then [Locked Note]. Say what it's for and type the secret.", do: [{ click: "Add to this chat" }, { click: "Locked Note" }, { type: "The shop's Wi-Fi", into: "e.g. The shop's Wi-Fi" }, { type: "sunny-side-up", into: "The secret" }] },
      { say: "Pick how many times it opens and how long it lasts. Then click [Send].", do: [{ see: "3 times" }, { see: "24 hours" }, { see: "Send" }] },
    ],
    tip: "Only their OS can open it, and it's wiped there after its last open. Your OS never keeps it.",
  },
  {
    id: "check-words", q: "What are check words?", area: "people", needs: ["messages"], for: ["owner"], view: "messages", go: "?view=messages", lands: "Add a person",
    also: ["Check words", "Is it really them?", "They match", "Not checked yet", "Verify someone"],
    steps: [
      { open: "messages" },
      { say: "Click the person you want to check.", do: [{ click: "Sam" }] },
      { say: "Click ⋯ at the top of the chat, then [Check words]. Read the twelve words to them on a call or in person.", do: [{ click: "More for Sam" }, { click: "Check words" }, { see: "anchor" }] },
      { say: "If all twelve are the same on both screens, click [They match].", do: [{ see: "They match" }] },
    ],
    tip: "If any word is different, don't send anything private. Remove them and make a new invite.",
  },
  {
    id: "ask-for-ok", q: "How do I ask someone for an OK?", area: "people", needs: ["messages"], for: ["owner"], view: "messages", go: "?view=messages", lands: "Add a person",
    also: ["Ask a question", "Get approval", "Ask for an OK", "Yes or no"],
    steps: [
      { open: "messages" },
      { say: "Click the person you're asking.", do: [{ click: "Sam" }] },
      { say: "Click + beside the message box, then [Ask for an OK]. Type the question.", do: [{ click: "Add to this chat" }, { click: "Ask for an OK" }, { type: "OK to order the new sign?", into: "e.g. OK to order" }] },
      { say: "Change their buttons if you like. Then click the button that asks them.", do: [{ see: "Add a button" }, { see: "Ask Sam" }] },
    ],
    tip: "Their answer shows under your question as soon as they tap a button.",
  },

  // ── Files and documents ──────────────────────────────
  {
    id: "my-files", q: "Where are my files?", area: "files", needs: ["library"], view: "library", go: "?view=library",
    also: ["Pictures", "Videos", "Where did it save?", "Documents", "Library"],
    steps: [
      { open: "library", then: "It holds every picture, video, sound and document." },
      { side: true },
      { say: "Click a folder in the list, like [Inbox].", phone: "Tap a folder in the list, like [Inbox]. The list closes and the folder opens.", do: [{ click: "Inbox" }], phoneDo: [{ click: "Inbox" }, { see: "Inbox" }] },
      { say: "Click a file to see it bigger.", do: [] },
    ],
  },
  {
    id: "open-a-folder", q: "How do I open the folders on my OS's computer?", area: "files", needs: ["files"], for: ["owner"], view: "files", go: "?view=files",
    also: ["Files", "Browse folders", "Open a file", "Where's a file on my server?", "Download a file"],
    steps: [
      { open: "files", then: "These are real folders on the machine your OS runs on." },
      { side: true },
      { say: "Click a folder to open it, then a file to read it.", do: [{ css: ".files-row[data-entry=dir]" }, { css: ".files-row[data-entry=file]" }] },
      { say: "Click [Next file] or [Previous file] at the top to go through the folder.", do: [{ see: "Previous file" }, { click: "Next file" }] },
      { say: "Click [More], then [Download] to keep a copy.", do: [{ css: ".pv-head [aria-label=More]" }, { see: "Download" }] },
    ],
  },
  {
    id: "add-a-file", q: "How do I add a file?", area: "files", needs: ["library"], for: ["owner", "caller"], view: "library", go: "?view=library",
    also: ["Upload", "Drop a file", "Save a picture", "Put a file in the OS"],
    steps: [
      { open: "library" },
      { say: "Drag the file from your computer onto the page.", phone: "Tap [Add files] and pick the file.", do: [] },
      { say: "It goes into [Inbox], or into the folder you have open.", do: [] },
    ],
  },
  {
    id: "new-document", q: "How do I make a document?", area: "files", needs: ["office"], for: ["owner", "caller"], view: "office", go: "?view=office",
    also: ["New document", "Write a letter", "Spreadsheet", "Word file"],
    steps: [
      { open: "office" },
      { say: "Click [New document]. For numbers, click [New spreadsheet].", do: [{ see: "New document" }, { see: "New spreadsheet" }] },
      { say: "Give it a name and click [Make document].", do: [] }, // (demo mode makes no files)
      { say: "Type. It saves as you go.", do: [] },
    ],
  },
  {
    id: "new-page", q: "How do I make a page with lists and tables?", area: "files", needs: ["pages"], view: "pages", go: "?view=pages", lands: "Pages",
    also: ["Pages", "Notion", "A table", "A board", "A checklist", "A database"],
    steps: [
      { open: "pages" },
      { say: "Click [New page] at the top right, and type its name.", do: [{ css: ".center .btn.primary" }] },
      { say: "Click [Add a line] and start writing.", do: [{ see: "Add a line" }] },
      { say: "Click [Add a block below] for a to-do, a table, a board or a calendar.", phone: "Type / for a to-do, a table, a board or a calendar.", do: [{ click: "Add a block below" }, { see: "Board" }], phoneDo: [{ click: "Add a line" }, { key: "/" }, { see: "Board" }] },
      "It saves as you type.",
    ],
  },

  // ── Notes and reminders ──────────────────────────────
  {
    id: "jot-something", q: "How do I jot something down?", area: "notes", needs: ["jot"], for: ["owner", "caller"], view: "jot", go: "?jot=all",
    also: ["Quick note", "Write this down", "Sticky note", "Add a task"],
    // Jot is hidden in demo mode (private notes), so the test and the video do these on a throwaway OS outside it
    steps: [
      { open: "jot" },
      { say: "Type it into the box at the top.", do: [{ type: "Order more paint for the front room", into: "Jot" }] },
      { say: "Pick what it is under the box: [Task], [Note] or [Remind me]. Or skip that, and the OS picks from your words.", do: [{ see: "Note" }, { see: "Remind me" }, { click: "Task" }] },
      { say: "Press {Enter} to save it.", phone: "Tap [Save].", do: [{ key: "Enter" }, { see: "Order more paint for the front room" }], phoneDo: [{ click: "Save" }, { see: "Order more paint for the front room" }] },
      { say: "From any page, press {⌘⇧J} to jot without leaving it.", only: "wide", do: [] },
    ],
  },
  {
    id: "set-a-reminder", q: "How do I set a reminder?", area: "notes", needs: ["jot"], for: ["owner", "caller"], view: "jot", go: "?jot=remind",
    also: ["Remind me", "Reminder", "Don't let me forget", "Alarm"],
    steps: [
      { open: "jot" },
      { say: "Type what and when into the box, like: call the dentist tomorrow 9am.", do: [{ type: "Call the dentist tomorrow 9am", into: "Jot" }] },
      { say: "Click [Remind me] under the box, if it isn't picked already.", do: [{ click: "Remind me" }] },
      { say: "Press {Enter}. It shows under [Reminders] until it's done.", phone: "Tap [Save]. It shows under [Reminders] until it's done.", do: [{ key: "Enter" }, { see: "Call the dentist" }], phoneDo: [{ click: "Save" }, { see: "Reminders" }, { see: "Call the dentist" }] },
    ],
  },
  {
    id: "what-needs-me", q: "What needs me today?", area: "notes", view: "command", go: "?view=command", lands: "Needs You",
    also: ["What's waiting?", "To do", "Needs you"],
    steps: [
      { open: "command" },
      { say: "Read [Needs You] at the top. That's everything waiting on you.", do: [{ see: "Needs You" }] },
      { say: "Answer an agent right there: press [Go], or pick one of its choices.", do: [{ see: "Go" }] },
      "Anything else, like a late reminder, opens when you click it.",
    ],
  },

  // ── Music ────────────────────────────────────────────
  {
    // Kira, 2026-11-03: what Find another does, and what happens when none of its tries is the song
    id: "fix-a-song", q: "What happens when I fix a song?", area: "music", needs: ["music"], view: "music", go: "?view=music", lands: "Add a song",
    also: ["Fix a song", "Find another", "Needs a look", "Wrong song", "Shazam check", "Replaced songs", "The wrong version downloaded"],
    steps: [
      { open: "music" },
      { say: "A song Shazam isn't sure of says [Needs a look]. Click that to see why, and what to do.", do: [{ click: "Needs a look" }] },
      { say: "Click [Find another]. It downloads the song again from the next YouTube result, and Shazam checks each new copy, up to three.", do: [{ see: "Find another" }] },
      "The first one that's really the song takes its place, and the old MP3 goes to Replaced songs. If none of the three is, yours stays as it was, with a note.",
      { say: "Click [Find another] again for the next three, or [Use a link] to paste the right video. Sounds right to you? Click [It's right].", do: [{ see: "Find another" }, { see: "Use a link" }, { see: "It's right" }] },
      { say: "The … beside [Add a song] finds others for every flagged song at once. Shazam keeps checking the rest meanwhile.", do: [{ see: "Add a song" }] },
    ],
  },

  // ── Everyday work ────────────────────────────────────
  {
    id: "family-calendar", q: "Where's the family calendar?", area: "work", needs: ["family"], view: "family", go: "?view=family",
    also: ["Calendar", "Family plans", "Date night", "Outings"],
    steps: [
      { open: "family" },
      { say: "The month is on the page.", phone: "The month is on the page. A dot means something's on that day.", do: [] },
      { say: "Click a day to see what's on it. Work meetings only say they're busy.", do: [{ css: ".fam-cell:not(.past):has(.k-work)" }, { see: "Busy with work" }] },
    ],
  },
  {
    id: "family-kitchen", q: "Where's tonight's dinner and the shopping list?", area: "work", needs: ["family", "kitchen"], view: "family", go: "?family=kitchen",
    also: ["Kitchen", "Dinner plan", "Meal plan", "Grocery list", "Shopping list", "Food budget", "Fridge clean-out", "Quick dinner"],
    steps: [
      { open: "family" },
      { say: "Click [Kitchen] on the left. Tonight's dinner is first, with [Quick dinner] for a short night.", phone: "Tap [Kitchen] at the top. Tonight's dinner is first, with [Quick dinner] for a short night.", do: [{ click: "Kitchen" }, { see: "Quick dinner" }] },
      { say: "Click a night to change it. What you set stays; the plan only fills empty nights.", do: [{ css: ".kit-night:not(.past):not([disabled])" }] },
      { say: "Check things off the shopping list in the store, then press [Trip done].", do: [{ see: "Trip done" }] },
    ],
  },
  {
    id: "make-a-picture", q: "How do I make a picture?", area: "work", needs: ["studio"], for: ["owner", "caller"], view: "studio", go: "?studio=generate",
    also: ["Make an image", "Generate a picture", "Studio", "AI image"],
    steps: [
      { open: "studio" },
      { say: "Type what you want in the box. Say what's in it and how it looks.", do: [{ type: "A bakery window at sunrise, warm light, painted sign", into: "Prompt" }] },
      { say: "Click [Make it]. The picture shows up on the page and goes into the Library.", do: [{ see: "Make it" }] },
    ],
  },
  {
    id: "fix-a-picture", q: "How do I resize a picture, or cut out its background?", area: "work", needs: ["studio", "imageTools"], for: ["owner", "caller"], view: "studio", go: "?studio=tools", lands: "Image Tools",
    also: ["Resize", "Remove background", "Make a file smaller", "Cutout", "Compress a picture", "Vectorize"],
    steps: [
      { open: "studio" },
      { side: true },
      "Click [Image Tools] in the list.",
      { say: "Pick what it needs: [Resize], [File Size] or [Remove Background].", do: [{ see: "Resize" }, { see: "File Size" }, { see: "Remove Background" }] },
      { say: "Drop a picture in, or click [Pick from the Library]. Then click the button under it, like [Resize it].", do: [{ see: "Pick from the Library" }, { see: "Resize it" }] },
      "Happy with it? Save it. That makes a new copy, and your first picture is never touched.",
    ],
  },
  {
    id: "start-a-project", q: "How do I start a project?", area: "work", needs: ["projects"], for: ["owner"], view: "projects", go: "?view=projects", lands: "Projects",
    also: ["New project", "Add a client", "A folder for a client", "Set up a job"],
    steps: [
      { open: "projects" },
      { say: "Click [New project] at the top right.", do: [{ css: ".center .btn.primary" }] },
      { say: "Pick [A client's] or [Mine], and type a name.", do: [{ see: "A client's" }, { click: "Mine" }, { type: "Front window", into: "New venture" }] },
      { say: "Click [Create]. It gets its own folder, tasks and chats, and opens.", do: [{ click: "Create" }, { see: "Where We Left Off" }] },
    ],
  },
  {
    id: "pick-back-up", q: "How do I pick a project back up?", area: "work", needs: ["projects", "crew"], for: ["owner"], view: "projects", go: "?view=projects", lands: "Projects",
    also: ["Where we left off", "What's next on a project?", "Catch up on a project", "Running note"],
    steps: [
      { open: "projects" },
      { say: "Open the project. [Where We Left Off] says what's happening now, what's decided, and what's next.", do: [{ css: ".pj-card-open" }, { see: "Where We Left Off" }] },
      { say: "Click [Chats] for everything you and your agents said about it.", do: [{ click: "Chats" }] },
      "Start a chat there and your agent gets that page first. It's asked to keep the page up to date as you go.",
    ],
  },
  {
    id: "share-a-project", q: "How do I share a project with a client?", area: "work", needs: ["projects"], for: ["owner"], view: "projects", go: "?view=projects", lands: "Projects",
    also: ["Share link", "Client portal", "Send a project", "Show a client my work", "Stop sharing"],
    intro: "They get one web page about this one project. They need no sign-in and see nothing else of yours.",
    steps: [
      { open: "projects" },
      { say: "Open the project, then click [Share].", do: [{ css: ".pj-card-open" }, { css: ".center .btn.primary" }] },
      { say: "Click [On the page] and tick only what they should see. The project's brief always shows.", do: [{ click: "On the page" }, { click: "Decisions" }] },
      { say: "Turn on [Share link]. Then click [Copy link] and send it to them.", do: [{ click: "Share link" }, { see: "Copy link" }] },
      { say: "Change your mind? Tick or untick, then click [Save changes].", do: [{ click: "Decisions" }, { click: "Save changes" }] },
      { say: "Turn [Share link] off, and the page is gone at once.", do: [{ click: "Share link" }, { click: "Turn off" }] },
    ],
    tip: "Want them to add things too? Set a PIN under Collaborator Sign-In. With it, they see decisions and comments too.",
  },
  {
    id: "give-a-task", q: "How do I hand a project task to {agent}?", area: "work", needs: ["projects", "crew"], for: ["owner"], view: "projects", go: "?view=projects",
    also: ["Give to agent", "Assign a task to an agent", "Let my agent do a task", "Someone wants to do this", "Poke", "Take a task back"],
    intro: "Your agent does the task on your OS, in a chat of its own. Only you can start one.",
    steps: [
      { open: "projects" },
      "Open the project. Its tasks are on the first page, under To Do.",
      { say: "Click a task to open it, then the Give button with your agent's name. With more than one agent, click [Give to…] and pick.", do: [] },
      { say: "The task shows how it's going. Click [Open Chat] to read along, answer or stop it.", do: [] },
      { say: "One still waiting in line has [Take Back].", do: [] },
      { say: "On a project someone shares with you, the Poke button tells its owner you'd like the task. It starts nothing.", do: [] },
    ],
    tip: "When someone pokes you about a task, it says who. Click [Got It], or give the task to your agent.",
  },
  {
    id: "preview-a-site", q: "How do I preview a site I built, or let someone test it?", area: "work", needs: ["projects"], for: ["owner"], view: "projects", go: "?view=projects",
    also: ["Site preview", "Test run", "Share a website for testing", "See my site on a phone", "Phone, tablet and desktop sizes", "Open Full Tab", "Web folder"],
    intro: "A built site is a folder in a project's Web folder with an index.html in it. It runs on a web address of its own, apart from the OS.",
    steps: [
      { open: "projects" },
      "Open the project, then its Web tab. Built sites are listed under Sites.",
      // (a sample project has no files, so demo mode has no Sites list to press these in)
      { say: "Click [Preview]. Pick Phone, Tablet or Desktop at the top to see it at that size.", phone: "Tap [Preview]. You see it at your phone’s size.", do: [] },
      { say: "A site that won't show inside another page opens with [Open full tab].", do: [] },
      { say: "To let someone test it, turn on the project's share link. Then click ⋯ on the site, [Share for testing], and pick how long. They open it from the share page.", do: [] },
      { say: "[Stop test run], in the same menu, closes it at once. It also closes by itself when the time is up.", do: [] },
    ],
  },
  {
    id: "open-in-ai", q: "How do I let someone open a project in their ChatGPT or Claude?", area: "work", needs: ["projects", "projectAi"], for: ["owner"], view: "projects", go: "?view=projects",
    also: ["Open in ChatGPT", "Open in Claude", "Client's own AI", "Connector", "Invite someone's AI", "Take away AI access", "ChatGPT plugin"],
    intro: "They ask their own AI about this one project: what's next, what's waiting on them. They install nothing and see nothing else on your OS.",
    steps: [
      { open: "projects" },
      "Open the project, then click Share.",
      // (a sample project has no sharing, so demo mode has no Share window to press these in)
      { say: "Under Open in ChatGPT or Claude, click [Invite Someone]. Type their name.", do: [] },
      { say: "Pick [Can Look] to let their AI read, or [Can Add] to let it add tasks and comments too. Click [Make Invite].", do: [] },
      { say: "Click [Copy Message] and send it to them. It has the address, a code and every step. The code works once, for 7 days.", do: [] },
      { say: "[Remove], beside their name, takes it away at once.", do: [] },
    ],
    tip: "Claude works on every plan. ChatGPT takes an address like this on Business, Enterprise and Edu plans, on the web. While the share link is off, their AI can’t open the project either.",
  },
  {
    id: "security-check", q: "How do I check if a project's website is safe?", area: "work", needs: ["projects", "securityCheck"], for: ["owner"], view: "projects", go: "?view=projects",
    also: ["Security Check", "Website security", "Is our website safe", "Security score", "Security report", "Email spoofing"],
    intro: "It looks at a project's own website and email the way any visitor does. You get a score and a short fix list. It never logs in or tries to break in. Check only a site you own or were asked to look after.",
    steps: [
      { open: "projects" },
      "Open the project. On its page, under Details, open Security Check.",
      { say: "Type the website and click [Run Security Check]. It takes up to two minutes, and you can leave the page.", do: [] },
      { say: "[Make Task], beside a fix, puts it on the project's task list.", do: [] },
      { say: "[Save Report] puts a page you can print or send in the project's Docs.", do: [] },
      { say: "Turn on [On the share link] and people signed in with the PIN see it. Someone you invited can ask their own ChatGPT or Claude about it.", do: [] },
    ],
  },
  {
    id: "edit-bay", q: "How do I fix a motion graphic before it's rendered?", area: "work", needs: ["studio", "motion"], for: ["owner"], view: "studio", go: "?studio=bay", lands: "New motion graphic",
    also: ["Edit Bay", "Leave a note on a frame", "Review a video", "Send notes to Claude", "Render a motion graphic", "Render on my Mac", "Render on another computer"],
    intro: "The Edit Bay plays a motion graphic straight from its code. Nothing is rendered until you say.",
    steps: [
      { open: "studio" },
      { say: "Click [Edit Bay], then a film. It plays live: Space plays, the arrows step a frame.", do: [{ click: "Edit Bay" }, { css: ".motion-card" }] },
      { say: "Pause where something's wrong. Click the frame, or circle it, and say what's wrong in one line.", do: [{ click: "Circle" }] },
      { say: "Click [Send], under the notes. Claude or Codex reads every note with its picture and makes the next version.", do: [{ see: "Send" }] },
      { say: "[Check fixes] goes through what it says it fixed. When it's right, click [Render to the Library]. The video goes there when it's done.", do: [{ see: "Check fixes" }, { see: "Render to the Library" }] },
      { say: "A computer you connected in Settings renders faster. Pick it under ⋯, beside [Render to the Library].", do: [{ see: "Render to the Library" }] },
    ],
  },
  {
    id: "picture-reference", q: "How do I use a picture as a reference, or download it?", area: "work", needs: ["studio"], for: ["owner", "caller"], view: "studio", go: "?studio=generate",
    also: ["Reference image", "Download a picture", "Save a picture", "Use my picture", "@ a picture"],
    steps: [
      { open: "studio" },
      "Click a picture. Click [Reference] to put it in the box at the bottom, or [Download] to keep a copy.",
      "In the box, type @ and pick a picture. It goes in as @1, @2… so you can say what each one is for.",
      { say: "Click [Make it].", do: [{ see: "Make it" }] },
    ],
  },
  {
    id: "film-a-clip", q: "How do I film a clip?", area: "work", needs: ["content"], for: ["owner"], view: "content", go: "?view=content",
    also: ["What do I say on camera", "Record a clip", "Shoot a video", "Where do my clips go", "Film tab", "Shot list", "Where does the phone go"],
    intro: "Each clip has pictures of where the phone goes, the words to say, and a button that records it.",
    steps: [
      "Open the app on your phone, then OS, then Content Studio.",
      "Tap Film, then a clip. The pictures show where the phone goes and what it should see.",
      "Read the words, then tap Record It. On an iPhone, pick Camera and slide to Video. On Android, pick Record a video.",
      "Stop, and tap Use Video. It goes to your Inbox, or into the video's own folder when the clip is for one.",
      "Not happy with it? Tap Record Another. The first one stays.",
    ],
    tip: "On a computer, the same clips are in Content, under Ideas, on the Film tab.",
  },

  {
    id: "plan-my-month", q: "How do I plan this month's money?", area: "work", needs: ["finance"], for: ["owner"], view: "finance", go: "?view=finance", lands: "Pay Next",
    also: ["Budget", "Bills", "What's due?", "What do I pay next?", "How much is left?"],
    steps: [
      { open: "finance" },
      { say: "Click [Add] at the top right. Say what it is, the amount, and how often.", do: [{ css: ".center .btn.primary" }] },
      { say: "Don't know the amount? Leave it blank. Click [Save].", do: [{ see: "Save" }, { key: "Escape" }] },
      { say: "[Pay Next] is what's still to pay this month, soonest first.", do: [{ see: "Pay Next" }] },
      "The big number at the top is what's left after everything.",
    ],
  },
  {
    id: "track-an-invoice", q: "How do I keep track of an invoice?", area: "work", needs: ["finance"], for: ["owner"], view: "finance", go: "?view=finance",
    also: ["New invoice", "Bill a client", "Who owes me?", "Mark an invoice paid", "Invoice number"],
    steps: [
      { open: "finance" },
      { side: true },
      "Click [Invoices] in the list.",
      { say: "Click [New invoice] and fill in what it asks. It gets the next number when you finish.", do: [{ see: "New invoice" }] },
      "When the money comes in, open it in the list and mark it paid.",
    ],
  },
  {
    id: "lock-finance", q: "How do I lock my money screens?", area: "work", needs: ["finance"], for: ["owner"], view: "finance", go: "?view=finance",
    also: ["Finance PIN", "Hide my money", "Password on Finance", "Forgot my PIN"],
    steps: [
      { open: "finance" },
      { side: true },
      { say: "Click [No PIN set] in the list.", do: [{ click: "No PIN set" }] },
      { say: "Type 4 to 6 digits, twice, and click [Set PIN].", do: [{ see: "Set PIN" }] },
      "It locks again after 15 minutes of nobody using the OS. The lock beside its name changes that.",
    ],
    tip: "Forgot it? Click [Forgot the PIN] and type the owner's OS password. That takes the PIN off.",
  },

  // ── Your setup ───────────────────────────────────────
  {
    id: "light-or-dark", q: "How do I switch between light and dark?", area: "setup", view: "settings", go: "?view=settings&section=appearance", lands: "Theme",
    also: ["Dark mode", "Light mode", "Theme", "Too dark", "Too bright"],
    steps: [
      { open: "settings" },
      "Click [Look], then [Appearance] at the top of the page.",
      { say: "Next to [Theme], click [Light], [Dark] or [System].", do: [{ see: "Theme" }, { click: "Light" }, { click: "Dark" }, { see: "System" }] },
    ],
  },
  {
    id: "market", q: "How do I get a new look from the Market?", area: "setup", needs: ["market"], for: ["owner"], view: "market", go: "?view=market", lands: "Latest",
    also: ["Market", "Skins", "Get a skin", "Add-ons", "Setups", "Change the colors", "Store"],
    steps: [
      { open: "market" },
      { say: "Click a picture to see more of it, and what it can and can't do.", do: [] },
      { say: "Click [Get and Use] to put a skin on. To go back, open [Yours] and pick Field Manual.", do: [{ see: "Get and Use" }, { click: "Yours" }, { see: "Field Manual" }] },
    ],
    tip: "A skin only changes how your OS looks. It can't read anything or run anything.",
  },
  {
    id: "turn-on-an-area", q: "How do I turn an area on or off?", area: "setup", for: ["owner"], view: "settings", go: "?view=settings&section=features", lands: "Features",
    also: ["Features", "Hide an area", "Add an area", "I can't find an area", "Too many buttons"],
    steps: [
      { open: "settings" },
      "Click [Areas], then [Features] at the top of the page.",
      { say: "Find the area, and click the switch beside it.", do: [{ see: "Projects" }] },
      "Off, its button, search results and links are gone. Some areas need another one on first, and say so.",
      "Nothing is deleted. Turn it back on and everything is where it was.",
    ],
  },
  {
    id: "signed-out", q: "It says something is signed out. How do I fix it?", area: "setup", for: ["owner"], view: "settings", go: "?view=settings&section=signins", lands: "Signed In Here",
    also: ["Signed out", "Sign in again", "My agent stopped answering", "Claude signed out", "Codex signed out"],
    steps: [
      { open: "settings" },
      "Click [Accounts], then [Sign-ins] at the top of the page.",
      { say: "The one that's out is first. Click the button beside it, or do what it says there.", do: [{ see: "Signed In Here" }] },
      { say: "If a terminal opened, click [Hide the terminal]. Then click [Check them all again now]. It says All good once everything is back.", do: [{ see: "Check them all again now" }] },
    ],
  },
  {
    id: "open-a-terminal", q: "How do I open a terminal?", area: "setup", needs: ["terminal"], host: "terminals", for: ["owner"], view: "command", go: "?view=command",
    also: ["Shell", "Command line", "Run Claude Code", "Run Codex"],
    steps: [
      { say: "Click <Terminal> at the bottom of the bar on the left.", phone: "Tap <More> at the bottom, then [Terminal].", phoneDo: [{ click: "More" }, { click: "Terminal" }] },
      { say: "Pick [Claude], [Codex] or [Shell]. It runs on your OS's own computer.", do: [{ see: "Claude" }, { see: "Codex" }, { see: "Shell" }] },
      { say: "Click [Hide the terminal] to put it away. What's running keeps going.", do: [{ click: "Hide the terminal" }] },
    ],
  },
  {
    id: "bring-in-classes", q: "How do I bring in my classes?", area: "setup", needs: ["school"], for: ["owner"], view: "settings", go: "?view=settings&section=school", lands: "Canvas",
    also: ["Canvas", "School", "Homework", "Assignments", "Due dates"],
    steps: [
      { open: "settings" },
      "Click [Areas], then [School] at the top of the page.",
      { say: "Type your school's Canvas address and an access token, then click [Connect].", do: [{ type: "https://harborcollege.example", into: "Canvas address" }, { type: "made-up-sample", into: "Canvas access token" }, { see: "Connect" }] },
      "Your classes show up in School. What's due soon shows on Command too.",
      { say: "No Canvas? Click [Add a class] and put it in by hand.", do: [{ see: "Add a class" }] },
    ],
  },
  {
    id: "give-a-key", q: "How do I give an agent a key it needs?", area: "setup", needs: ["vault"], host: "vault", for: ["owner"], view: "vault", go: "?view=vault", lands: "Vault",
    also: ["API key", "Vault", "Password for an agent", "Secret", "Token"],
    steps: [
      { open: "vault" },
      { side: true },
      { say: "Click the agent it's for.", do: [{ click: "{other}" }] },
      { say: "Type the key's name and paste the key. Click [Show the value while typing] to check it.", do: [{ type: "MAPS_KEY", into: "Name" }, { type: "made-up-sample", into: "Value" }, { click: "Show the value while typing" }] },
      { say: "Click the save button with that agent's name on it. The key never shows again, and never goes through a chat.", do: [{ css: ".vault-form .btn.primary" }] },
    ],
  },
  {
    id: "ai-access-connect", q: "How do I connect ChatGPT, Grok or Claude to my OS?", area: "setup", for: ["owner"], view: "settings", go: "?view=settings&section=aiAccess", lands: "Add AI connection",
    also: ["Remote MCP", "ChatGPT connector", "Grok connector", "Scoped AI", "Scoped permissions", "Athena", "API key"],
    steps: [
      { open: "settings" },
      "Click [Crew and AI], then [AI Access] at the top of the page.",
      { say: "Under How to Connect, click [Copy]. That's your OS's address for AIs.", do: [{ see: "How to Connect" }, { see: "Copy" }] },
      { say: "Click [Steps for Grok, ChatGPT and Claude] to see where to paste it. ChatGPT and Claude then ask you which areas they can see.", do: [{ click: "Steps for Grok, ChatGPT and Claude" }] },
      { say: "Grok needs a key too. Click [Add AI connection] and pick the areas. Click [Create connection] and copy the key right away. It shows once.", do: [{ click: "Add AI connection" }, { see: "Create connection" }] },
    ],
    tip: "If the address only works on your own network, ask {agent} about a public one first. Family stays off unless you turn it on. You can pause or remove a connection anytime.",
  },
  {
    id: "memory-notes", q: "Where do my AIs save shared Memory notes?", area: "work", needs: ["memory"], for: ["owner"], view: "memory", go: "?view=memory", lands: "Memory",
    also: ["Obsidian memory", "AI memory", "What Claude said", "What Codex said"],
    steps: [
      { open: "memory" },
      { side: true },
      { say: "Search every note, or click an AI's name in the list for only what it saved.", do: [], phoneDo: [{ click: "Everything" }] },
      "Click [New note] to add a note yourself, or open the folder in Obsidian.",
    ],
  },
  {
    id: "notifications", q: "Where are my notifications?", area: "setup", needs: ["notifications"], view: "command", go: "?view=command",
    also: ["Alerts", "The bell", "Messages from the crew"],
    steps: [
      { say: "Click <Notifications> at the top right.", do: [{ click: "Notifications" }] },
      { say: "Each one says what happened. Click it to go there.", do: [{ css: ".nb-pop .nb-main" }] },
      { say: "To get them on your phone too, click <Settings>, then [Phones and Alerts], then [Notifications].", phone: "On this phone, tap <More>, then [Settings], then [Phones and Alerts], then [Notifications].",
        do: [{ click: "Settings" }, { click: "Phones and Alerts" }, { see: "Notifications" }], phoneDo: [{ click: "More" }, { click: "Settings" }, { click: "Phones and Alerts" }, { see: "Notifications" }] },
    ],
  },
];
placeInto<HelpTopic>(HELP_TOPICS, CLIENTS.flatMap((c) => (c.help?.topics ?? []) as unknown as (HelpTopic & { after?: string })[]), (h) => h.id); // the add-ons' answers
