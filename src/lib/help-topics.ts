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
  { id: "native-calendar", q: "Where is my Calendar?", area: "start", needs: ["calendar"], for: ["owner"], view: "calendar", go: "?view=calendar", lands: "Agenda",
    intro: "Everything with a date, in Pacific time. It only shows your calendars; it never changes them.",
    steps: [{open:"calendar"}, "Click [Today] to come back to today.", "Click [Agenda] to see one day at a time.", {say:"Open something to see where it came from. A date found in an email is a guess until you check it.",do:[]}, {say:"The side panel lists the calendars it reads. Click one to see only that one. It says so there if one couldn't be read.",do:[]}],
  },
  // ── Getting around ───────────────────────────────────
  {
    id: "where-is-everything", q: "Where is everything?", area: "start", view: "command", go: "?view=command", lands: "Needs You",
    also: ["Where do I start?", "I'm lost", "What is all this?", "How does the OS work?"],
    steps: [
      { open: "command", then: "It's your home page: what needs you today." },
      { say: "Every other area has its own button in the same bar. Point at one to see its name.", phone: "Every other area has its own button at the bottom. <More> holds the rest.", do: [] },
      { say: "Lost? Click <Search> at the top and type what you're looking for.", do: [{ click: "Search" }, { see: "Type a command" }, { key: "Escape" }] },
      { say: "Click <Help> in the bar on the left any time to come back here.", phone: "Tap <More> at the bottom, then [Help], to come back here any time.", do: [{ see: "Help" }], phoneDo: [{ click: "More" }, { see: "Help" }] },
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
    id: "how-to-videos", q: "Where are the how-to videos?", area: "start", view: "settings", go: "?view=settings&section=training", lands: "Training",
    also: ["Training", "Videos", "Watch how to do it", "Tutorials", "I'm lost, show me"],
    steps: [
      { open: "settings" },
      "Click [System], then [Training] at the top of the page.",
      { say: "The how-to videos are there. Click one to play it. A new OS may not have any yet.", do: [] },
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
    id: "update-os", q: "How do I update the OS, or remove it?", area: "setup", for: ["owner"],
    view: "settings", go: "?view=settings&section=updates", lands: "Release Notes",
    also: ["New version", "Upgrade", "Uninstall", "Delete the OS"],
    steps: [
      { open: "settings" },
      "Click [System], then [Updates]. It says whether you’re up to date.",
      { say: "If something new is ready, read what changed, then click [Update now]. If the new version doesn’t start, the old one comes back by itself.", do: [] },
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
      { say: "Scroll to Claude on Your Computer and click [Connect a computer]. A line to copy shows up.", do: [{ see: "Connect a computer" }] },
      { say: "Copy the line. On your Mac, open Terminal, paste it and press Return. It works once, for 10 minutes.", do: [] },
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
      { say: "Type your message in the box.", do: [] },
      { say: "Press {Enter} to send. The answer shows up right there.", do: [] },
    ],
  },
  {
    id: "agent-readme", q: "Where's my agent's readme?", area: "agent", needs: ["crew"], view: "agents", go: "?crew=chat&profile={agentProfile}",
    also: ["Readme", "My agent's instructions", "Agent's file", "How does my agent work?"],
    intro: "Your agent keeps its own readme. The quickest way to it is to ask.",
    steps: [
      { open: "agents" },
      { say: "Click [New Chat] at the top. The box is ready to type in.", phone: "Tap [{agent}] on the page." },
      { say: "Type: Send me your readme. Then press {Enter}.", do: [] },
      { say: "Click the file in {agent}'s answer. It opens right here.", do: [] },
    ],
  },
  {
    id: "overnight-review", q: "What is the overnight review?", area: "agent", needs: ["review"], for: ["owner"], view: "command", go: "?view=command", lands: "Overnight Review",
    also: ["Morning review", "What broke overnight?", "What needs a look?", "Dreaming"],
    steps: [
      { open: "command" },
      { say: "Find Overnight Review on Command. Each morning it lists what failed, what's waiting on you and what's gone unused.", do: [] },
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
      { say: "Pick an agent. Under [Filter], Unused shows the skills nobody has touched in a month.", do: [] },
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
      { say: "It plays by itself. Click the right side for the next screen, the left side to go back, and hold to stop it.", phone: "It plays by itself. Tap the right side for the next screen, the left side to go back, and hold to stop it.", do: [] },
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
      { say: "Each one says what the agent wants to do. Read it, then answer it there.", do: [] },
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
      { say: "Click a result to open that conversation.", do: [] },
    ],
  },
  {
    id: "export-chat", q: "How do I take a chat to another AI?", area: "agent", needs: ["crew"], view: "agents", go: "?crew=chat&profile={agentProfile}",
    also: ["Export a chat", "Save a conversation", "Chat as Markdown", "Download a chat", "Copy a whole chat"],
    steps: [
      { open: "agents" },
      { say: "Open the conversation you want.", do: [] },
      { say: "Click ⋯ at the top of the chat, then <Export>.", do: [] },
      { say: "Pick [Copy as Markdown] and paste it into any AI. Or download the file, or keep it in the Library.", do: [] },
    ],
  },
  {
    id: "bring-in", q: "How do I bring another agent or AI into a chat?", area: "agent", needs: ["crew", "rooms"], for: ["owner"], view: "agents", go: "?crew=chat&profile={agentProfile}",
    also: ["Add someone to a chat", "Group chat from a chat", "Ask Claude and Codex too", "Get a second opinion", "Deliberate", "Have the agents make a plan"],
    intro: "The chat becomes a room. Everyone you add reads what was said so far, and the project's running note when it's a project chat.",
    steps: [
      { open: "agents" },
      { say: "Open the conversation.", do: [] },
      { say: "Click ⋯ at the top of the chat, then [Bring someone in]. Pick who joins: agents, Claude or Codex, or an AI you connected.", do: [] },
      { say: "Pick [Chat together], or [Deliberate & propose a plan]. With a plan, each one gives a take, then the lead writes the plan.", do: [] },
      { say: "Click [Start the room], or [Start and deliberate].", do: [] },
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
      { say: "Click [Connect an AI] under the list, then pick where to start: [OpenAI], [OpenRouter] or [Ollama on this computer].", do: [{ see: "Connect an AI" }] },
      { say: "Put in the model's name and the key, if it has one. The key is kept on the OS and never shown again.", do: [] },
      { say: "Click [Connect and test]. Its card says whether it answered.", do: [] },
    ],
  },
  {
    id: "save-a-link", q: "How do I save a post I like?", area: "agent", needs: ["crew", "content"], for: ["owner"], view: "agents", go: "?crew=saved",
    also: ["Instagram link", "Save a Reel", "Inspiration", "Paste a link", "Copy a post", "TikTok", "Make one like this"],
    steps: [
      { open: "agents" },
      { say: "Click [Saved] at the top.", only: "wide" },
      { say: "Copy the post's link in Instagram, X, TikTok or YouTube, then paste it into [Paste a link].", only: "wide", do: [{ see: "Saved" }] },
      { say: "Click a picture, then [Make One Like This], and an agent gets it with your words.", only: "wide", do: [] },
      { say: "Tap [{agent}] on the page.", only: "phone" },
      { say: "Paste the post's link and say what you like about it. The page with everything you saved is on a computer.", only: "phone", do: [] },
    ],
  },
  {
    id: "add-agent", q: "How do I add another agent?", area: "agent", needs: ["crew"], for: ["owner"], view: "agents", go: "?crew=agents",
    also: ["New agent", "Another bot", "More agents", "Make an agent", "Change how my agent talks", "Give my agent a personality"],
    steps: [
      { open: "agents" },
      { say: "Click [Agents] at the top.", only: "wide" },
      { say: "Under Add Another, pick a kind, or [Make Your Own].", only: "wide", do: [{ see: "Make Your Own" }] },
      { say: "It types the request to {agent} for you. Change any of it, then send. {agent} asks before anything restarts.", only: "wide", do: [] },
      { say: "Tap [{agent}] on the page.", only: "phone" },
      { say: "Type: set up another agent for me. Say its name, what it does and how it talks.", only: "phone", do: [] },
    ],
    tip: "One agent is enough for most people. Another one helps when the work or the voice is really different.",
  },
  {
    id: "crew-working", q: "What is the crew working on?", area: "agent", needs: ["crew"], view: "agents", go: "?crew=roster",
    also: ["What are the agents doing?", "Is my agent busy?", "Agent status"],
    steps: [
      { open: "agents" },
      { say: "Your chats are at the left. One an agent is on right now says Working, and what needs you is first.", phone: "Each line is one agent. It says what that agent is doing now.", do: [], phoneDo: [{ see: "The Crew" }] },
      { say: "Click a face at the top for only that agent's chats.", phone: "Tap a line to chat with that agent.", do: [] },
    ],
  },
  {
    id: "channels", q: "What are channels?", area: "agent", needs: ["crew", "channels"], for: ["owner"], view: "agents", go: "?crew=channel", lands: "Catch Up",
    also: ["Where are my channels?", "Where do my agents post?", "Discord", "Recaps", "What is unread?", "Catch up"],
    steps: [
      { open: "agents" },
      { say: "Click [Updates] at the top. What your agents post in every channel is there, newest first.", only: "wide" },
      { say: "For one channel on its own, click <More> on that page, then [Open Channels].", only: "wide", do: [] },
      { side: true },
      { say: "Find [Channels] in the list. Each line with a # is one channel.", do: [], phoneDo: [{ see: "Channels" }] },
      { say: "Click a channel to read it. A number beside it means something new.", do: [] },
      { say: "Click [Mark read] at the top once you have seen it.", do: [] },
    ],
    tip: "Your agents post what they find and finish in channels, so it is all in one place.",
  },
  {
    id: "post-in-channel", q: "How do I write in a channel?", area: "agent", needs: ["crew", "channels"], for: ["owner"], view: "agents", go: "?crew=channel", lands: "Catch Up",
    also: ["Send a message in a channel", "Ask an agent in a channel", "Drop a link", "Save a note", "New thread", "Mention an agent"],
    steps: [
      { open: "agents" },
      { say: "Click [Updates] at the top, then <More> and [Open Channels].", only: "wide", do: [{ click: "Updates" }] },
      { side: true },
      { say: "Click a channel under [Channels].", do: [], phoneDo: [{ see: "Channels" }] },
      { say: "Type in the box at the bottom. Press Enter to send it.", do: [] },
      { say: "The line beside the button says who it goes to. Type @ and a name to ask one agent.", do: [] },
      { say: "Click + in the message box, then [New thread], to start a fresh chat with an agent from there.", do: [] },
    ],
    tip: "The first button under the box keeps your words as a note. Nobody is asked.",
  },
  {
    id: "new-channel", q: "How do I make a channel?", area: "agent", needs: ["crew", "channels"], for: ["owner"], view: "agents", go: "?crew=channel&channel=new", lands: "New Channel",
    also: ["Add a channel", "Add a section", "Rename a channel", "Archive a channel", "Who answers in a channel?"],
    steps: [
      { open: "agents" },
      { say: "Click [Updates] at the top, then <More> and [Open Channels].", only: "wide", do: [{ click: "Updates" }] },
      { side: true },
      { say: "Click the + beside [Channels]. Then pick [New channel].", do: [], phoneDo: [{ see: "Channels" }] },
      { say: "Give it a name and say what it is for.", do: [] },
      { say: "Pick who answers, or leave it at [Nobody]. Then click [Create channel].", do: [] },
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
      { say: "Got an invite from them instead? Paste it under [I Have an Invite] and click [Use this invite].", do: [{ see: "I Have an Invite" }] },
      { say: "Once you're linked, click [Check words] and read the twelve words to each other on a call.", do: [] },
    ],
    tip: "An invite works once, for 24 hours. Your agents never see your messages.",
  },
  {
    id: "send-locked-note", q: "How do I send a password safely?", area: "people", needs: ["messages"], for: ["owner"], view: "messages", go: "?view=messages", lands: "Add a person",
    also: ["Locked note", "Send a key", "Share a password", "Wi-Fi password", "Send a code", "Send a secret"],
    steps: [
      { open: "messages" },
      { say: "Click the person you're sending it to.", do: [] },
      { say: "Click [Locked note] under the message box. Say what it's for and type the secret.", do: [] },
      { say: "Pick how many times it opens and how long it lasts. Then click [Send].", do: [] },
    ],
    tip: "Only their OS can open it, and it's wiped there after its last open. Your OS never keeps it.",
  },
  {
    id: "check-words", q: "What are check words?", area: "people", needs: ["messages"], for: ["owner"], view: "messages", go: "?view=messages", lands: "Add a person",
    also: ["Check words", "Is it really them?", "They match", "Not checked yet", "Verify someone"],
    steps: [
      { open: "messages" },
      { say: "Click the person you want to check.", do: [] },
      { say: "Click [Check words]. Read the twelve words to them on a call or in person.", do: [] },
      { say: "If all twelve are the same on both screens, click [They match].", do: [] },
    ],
    tip: "If any word is different, don't send anything private. Remove them and make a new invite.",
  },
  {
    id: "ask-for-ok", q: "How do I ask someone for an OK?", area: "people", needs: ["messages"], for: ["owner"], view: "messages", go: "?view=messages", lands: "Add a person",
    also: ["Ask a question", "Get approval", "Ask for an OK", "Yes or no"],
    steps: [
      { open: "messages" },
      { say: "Click the person you're asking.", do: [] },
      { say: "Click [Ask for an OK] under the message box. Type the question.", do: [] },
      { say: "Change their buttons if you like. Then click the button that asks them.", do: [] },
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
    id: "add-a-file", q: "How do I add a file?", area: "files", needs: ["library"], for: ["owner", "caller"], view: "library", go: "?view=library",
    also: ["Upload", "Drop a file", "Save a picture", "Put a file in the OS"],
    steps: [
      { open: "library" },
      { say: "Drag the file from your computer onto the page.", phone: "Tap [Add files] and pick the file.", do: [] },
      { say: "It goes into [Inbox] under your name.", do: [] },
    ],
  },
  {
    id: "new-document", q: "How do I make a document?", area: "files", needs: ["office"], for: ["owner", "caller"], view: "office", go: "?view=office",
    also: ["New document", "Write a letter", "Spreadsheet", "Word file"],
    steps: [
      { open: "office" },
      { say: "Click [New document]. For numbers, click [New spreadsheet].", do: [{ see: "New document" }, { see: "New spreadsheet" }] },
      { say: "Type. It saves as you go.", do: [] },
    ],
  },

  // ── Notes and reminders ──────────────────────────────
  {
    id: "jot-something", q: "How do I jot something down?", area: "notes", needs: ["jot"], for: ["owner", "caller"], view: "jot", go: "?jot=all",
    also: ["Quick note", "Write this down", "Sticky note", "Add a task"],
    // Jot is hidden in demo mode (private notes), so these steps are checked against its code, not on screen
    steps: [
      { open: "jot" },
      { say: "Type it into the box at the top.", do: [] },
      { say: "Pick what it is: [Task], [Note] or [Remind me]. Or skip that, and the OS picks from your words.", do: [] },
      { say: "Press {Enter} to save it.", do: [] },
      { say: "From any page, press {⌘⇧J} to jot without leaving it.", only: "wide", do: [] },
    ],
  },
  {
    id: "set-a-reminder", q: "How do I set a reminder?", area: "notes", needs: ["jot"], for: ["owner", "caller"], view: "jot", go: "?jot=remind",
    also: ["Remind me", "Reminder", "Don't let me forget", "Alarm"],
    steps: [
      { open: "jot" },
      { say: "Click [Remind me] above the box.", do: [] },
      { say: "Type what and when, like: call the dentist tomorrow 9am.", do: [] },
      { say: "Press {Enter}. It shows under [Reminders] until it's done.", do: [] },
    ],
  },
  {
    id: "what-needs-me", q: "What needs me today?", area: "notes", view: "command", go: "?view=command", lands: "Needs You",
    also: ["What's waiting?", "To do", "Needs you"],
    steps: [
      { open: "command" },
      { say: "Read [Needs You] at the top. That's everything waiting on you.", do: [{ see: "Needs You" }] },
      { say: "Click one to go to it.", do: [] },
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
      { say: "Click [Find another] again for the next three, or [Use a link] to paste the right video. Sounds right to you? Click [It's right].", do: [{ see: "Use a link" }] },
      { say: "The … beside [Add a song] finds others for every flagged song at once. Shazam keeps checking the rest meanwhile.", do: [{ see: "Add a song" }] },
    ],
  },

  // ── Everyday work ────────────────────────────────────
  {
    id: "family-calendar", q: "Where's the family calendar?", area: "work", needs: ["family"], view: "family", go: "?view=family",
    also: ["Calendar", "Family plans", "Date night", "Outings"],
    steps: [
      { open: "family" },
      { say: "The month is on the page. Work meetings show as busy.", do: [] },
      { say: "Click a day to see what's on it.", do: [] },
    ],
  },
  {
    id: "family-kitchen", q: "Where's tonight's dinner and the shopping list?", area: "work", needs: ["family", "kitchen"], view: "family", go: "?family=kitchen",
    also: ["Kitchen", "Dinner plan", "Meal plan", "Grocery list", "Shopping list", "Food budget", "Fridge clean-out", "Quick dinner"],
    steps: [
      { open: "family" },
      { say: "Click [Kitchen] on the left. Tonight's dinner is first, with [Quick dinner] for a short night.", phone: "Tap [Kitchen] at the top. Tonight's dinner is first, with [Quick dinner] for a short night.", do: [{ see: "Kitchen" }] },
      { say: "Tap a night to change it. What you set stays; the plan only fills empty nights.", do: [] },
      { say: "Check things off the shopping list in the store, then press [Trip done].", do: [{ see: "Trip done" }] },
    ],
  },
  {
    id: "make-a-picture", q: "How do I make a picture?", area: "work", needs: ["studio"], for: ["owner", "caller"], view: "studio", go: "?studio=generate",
    also: ["Make an image", "Generate a picture", "Studio", "AI image"],
    steps: [
      { open: "studio" },
      { say: "Type what you want in the box. Say what's in it and how it looks.", do: [] },
      { say: "Click [Make it]. The picture shows up below and goes into the Library.", do: [{ see: "Make it" }] },
    ],
  },
  {
    id: "give-a-task", q: "How do I hand a project task to {agent}?", area: "work", needs: ["projects", "crew"], for: ["owner"], view: "projects", go: "?view=projects",
    also: ["Give to agent", "Assign a task to an agent", "Let my agent do a task", "Someone wants to do this", "Poke", "Take a task back"],
    intro: "Your agent does the task on your OS, in a chat of its own. Only you can start one.",
    steps: [
      { open: "projects" },
      "Open the project, then its Tasks.",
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
      { say: "Click [Preview]. Pick Phone, Tablet or Desktop at the top to see it at that size.", do: [] },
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
      { say: "Click [Edit Bay], then a film. It plays live: Space plays, the arrows step a frame.", do: [{ click: "Edit Bay" }] },
      { say: "Pause where something's wrong. Click the frame, or circle it, and say what's wrong in one line.", do: [] },
      { say: "Click Send, under the notes. Claude or Codex reads every note with its picture and makes the next version.", do: [] },
      { say: "[Check fixes] goes through what it says it fixed. When it's right, click [Render]: the MP4 goes to the Library.", do: [] },
      { say: "A computer you connected in Settings renders faster. Pick it beside Render.", do: [] },
    ],
  },
  {
    id: "picture-reference", q: "How do I use a picture as a reference, or download it?", area: "work", needs: ["studio"], for: ["owner", "caller"], view: "studio", go: "?studio=generate",
    also: ["Reference image", "Download a picture", "Save a picture", "Use my picture", "@ a picture"],
    steps: [
      { open: "studio" },
      "Click a picture. Click [Reference] to put it in the box at the bottom, or [Download] to save it to this computer.",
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

  // ── Your setup ───────────────────────────────────────
  {
    id: "light-or-dark", q: "How do I switch between light and dark?", area: "setup", view: "settings", go: "?view=settings&section=appearance", lands: "Theme",
    also: ["Dark mode", "Light mode", "Theme", "Too dark", "Too bright"],
    steps: [
      { open: "settings" },
      "Click [Look], then [Appearance] at the top of the page.",
      "Next to [Theme], click [Light], [Dark] or [System].",
    ],
  },
  {
    id: "ai-access-connect", q: "How do I connect ChatGPT, Grok, or Claude with scoped permissions?", area: "setup", for: ["owner"], view: "settings", go: "?view=settings&section=aiAccess", lands: "Add AI connection",
    also: ["Remote MCP", "ChatGPT connector", "Grok connector", "Scoped AI", "Athena", "API key"],
    steps: [
      { open: "settings" },
      "Click [Crew and AI], then [AI Access] at the top of the page.",
      "Click [Add AI connection] and pick only the areas that AI should see.",
      "Copy the Remote MCP address and key to connect your AI.",
    ],
    tip: "Family stays off by default. You can pause, change areas, or remove a connection anytime.",
  },
  {
    id: "memory-notes", q: "Where do my AIs save shared Memory notes?", area: "work", needs: ["memory"], for: ["owner"], view: "memory", go: "?view=memory", lands: "Memory",
    also: ["Obsidian memory", "AI memory", "What Claude said", "What Codex said"],
    steps: [
      { open: "memory" },
      "Filter by AI on the left or search across every note.",
      "Click [New note] to add a note yourself, or open the folder in Obsidian.",
    ],
  },
  {
    id: "notifications", q: "Where are my notifications?", area: "setup", needs: ["notifications"], view: "command", go: "?view=command",
    also: ["Alerts", "The bell", "Messages from the crew"],
    steps: [
      { say: "Click <Notifications> at the top right.", do: [{ click: "Notifications" }] },
      { say: "Each one says what happened. Click it to go there.", do: [{ key: "Escape" }] },
      { say: "To get them on your phone too, click <Settings>, then [Phones and Alerts], then [Notifications].", phone: "On this phone, tap <More>, then [Settings], then [Phones and Alerts], then [Notifications].", do: [] },
    ],
  },
];
placeInto<HelpTopic>(HELP_TOPICS, CLIENTS.flatMap((c) => (c.help?.topics ?? []) as unknown as (HelpTopic & { after?: string })[]), (h) => h.id); // the add-ons' answers
