// Shared types, provider catalogs, transparent pricing, and WebSocket protocol for Baselyn OS Realtime Voice.
// Pure TypeScript (no DOM or Node imports) so server, web client, mobile app parity, and demo fixtures share one contract.

export type RealtimeProvider = "xai" | "openai";
export type XaiRealtimeVoice = "eve" | "ara" | "rex" | "sal" | "leo";
export type OpenaiRealtimeModel = "gpt-realtime-2.1-mini" | "gpt-realtime-2.1";
export type OpenaiRealtimeVoice = "alloy" | "ash" | "ballad" | "coral" | "echo" | "sage" | "shimmer" | "verse";
export type KeySource = "settings" | "none";

export const REALTIME_PROVIDERS: readonly RealtimeProvider[] = ["openai", "xai"];

export const XAI_REALTIME_VOICES: readonly { id: XaiRealtimeVoice; name: string; note: string }[] = [
  { id: "eve", name: "Eve", note: "Warm and natural" },
  { id: "ara", name: "Ara", note: "Bright and expressive" },
  { id: "rex", name: "Rex", note: "Confident and direct" },
  { id: "sal", name: "Sal", note: "Calm and steady" },
  { id: "leo", name: "Leo", note: "Clear and grounded" },
];

export const OPENAI_REALTIME_MODELS: readonly { id: OpenaiRealtimeModel; label: string; note: string }[] = [
  { id: "gpt-realtime-2.1-mini", label: "Realtime Mini", note: "Fast, lower cost (~$0.05–$0.18/min)" },
  { id: "gpt-realtime-2.1", label: "Realtime Flagship", note: "Highest quality (~$0.07–$0.50/min)" },
];

export const OPENAI_REALTIME_VOICES: readonly { id: OpenaiRealtimeVoice; name: string; note: string }[] = [
  { id: "coral", name: "Coral", note: "Warm and clear" },
  { id: "alloy", name: "Alloy", note: "Balanced and neutral" },
  { id: "ash", name: "Ash", note: "Crisp and direct" },
  { id: "ballad", name: "Ballad", note: "Smooth and melodic" },
  { id: "echo", name: "Echo", note: "Steady and deep" },
  { id: "sage", name: "Sage", note: "Calm and thoughtful" },
  { id: "shimmer", name: "Shimmer", note: "Light and friendly" },
  { id: "verse", name: "Verse", note: "Dynamic and conversational" },
];

export type RealtimePricingItem = {
  id: "xai" | "openai-mini" | "openai-flagship";
  provider: RealtimeProvider;
  model: string;
  label: string;
  displayRate: string;
  hourlyRate?: string;
  budgetPerMinUsd: number;
  note: string;
};

export const REALTIME_PRICING: readonly RealtimePricingItem[] = [
  {
    id: "xai",
    provider: "xai",
    model: "grok-voice-realtime",
    label: "xAI Grok Voice",
    displayRate: "$0.08/min",
    hourlyRate: "$4.80/hr",
    budgetPerMinUsd: 0.08,
    note: "Your provider bills this account. Check your available credits.",
  },
  {
    id: "openai-mini",
    provider: "openai",
    model: "gpt-realtime-2.1-mini",
    label: "OpenAI Realtime Mini",
    displayRate: "~$0.05–$0.18/min",
    budgetPerMinUsd: 0.18,
    note: "Your provider bills this account. Check your available credits.",
  },
  {
    id: "openai-flagship",
    provider: "openai",
    model: "gpt-realtime-2.1",
    label: "OpenAI Realtime Flagship",
    displayRate: "~$0.07–$0.50/min",
    budgetPerMinUsd: 0.50,
    note: "Your provider bills this account. Check your available credits.",
  },
];

export const REALTIME_LIMITS = {
  dailyMinutesMin: 1,
  dailyMinutesMax: 240,
  dailyMinutesDefault: 30,
  monthlyCapMin: 1,
  monthlyCapMax: 500,
  monthlyCapDefault: 25,
} as const;

export function pricingFor(provider: RealtimeProvider, openaiModel: OpenaiRealtimeModel): RealtimePricingItem {
  if (provider === "xai") return REALTIME_PRICING[0];
  return openaiModel === "gpt-realtime-2.1" ? REALTIME_PRICING[2] : REALTIME_PRICING[1];
}

export type RealtimeUsageSummary = {
  todayMinutes: number;
  todayUsd: number;
  todaySessions: number;
  monthMinutes: number;
  monthUsd: number;
  monthSessions: number;
  remainingTodayMinutes: number;
  remainingMonthUsd: number;
  blockedReason: string | null;
};

export type AgentVoices = { id: string; name: string; xaiVoice: XaiRealtimeVoice; openaiVoice: OpenaiRealtimeVoice };

export type RealtimeVoiceStatus = {
  agents: AgentVoices[];
  enabled: boolean;
  provider: RealtimeProvider;
  xaiVoice: XaiRealtimeVoice;
  openaiModel: OpenaiRealtimeModel;
  openaiVoice: OpenaiRealtimeVoice;
  dailyLimitMinutes: number;
  monthlyCapUsd: number;
  bargeIn: boolean;
  pushToTalk: boolean;
  hasXaiKey: boolean;
  xaiKeySource: KeySource;
  hasOpenaiKey: boolean;
  openaiKeySource: KeySource;
  activeKeyReady: boolean;
  redlynConfigured: boolean;
  pricing: readonly RealtimePricingItem[];
  usage: RealtimeUsageSummary;
};

export type RealtimeCallState = "connecting" | "listening" | "thinking" | "speaking";

export const VOICE_HEARTBEAT_MS = 10_000;

export type ClientToServerEvent =
  | { type: "pong" }
  | { type: "audio"; pcm16: string }
  | { type: "commit" }
  | { type: "clear" }
  /** Changes this call between Hands Free and Hold to Talk; the OS setting stays as it is. */
  | { type: "mode"; pushToTalk: boolean }
  | { type: "interrupt" }
  | { type: "text"; text: string }
  /** Approve or Not Now on something this call brought up ("needs" with `tap`): the owner's own tap. */
  | { type: "tap"; id: string; yes: boolean }
  | { type: "end" };

export type ServerToClientEvent =
  | { type: "ping" }
  | {
    type: "session_ready";
    sessionId: string;
    provider: RealtimeProvider;
    model: string;
    voice: string;
    budgetPerMinUsd: number;
    remainingTodayMinutes: number;
    remainingMonthUsd: number;
    bargeIn: boolean;
    pushToTalk: boolean;
  }
  | { type: "state"; state: RealtimeCallState }
  | { type: "audio"; pcm16: string }
  | { type: "barge_in" }
  | { type: "transcript"; role: "user" | "assistant"; itemId?: string; delta?: string; text?: string; final: boolean }
  | { type: "tool_status"; callId: string; name: string; label: string; state: "running" | "done" | "error"; summary?: string }
  /** A harder question, looked into by the full agent while the call goes on (server/call-asks.ts, AskUpdate). `chat`:
   *  where the answer is saved. `text`: the whole answer. `title`: what is waiting for the owner's OK. */
  | { type: "ask"; id: string; question: string; state: "waiting" | "working" | "needs" | "settled" | "done" | "failed" | "late";
    text?: string; title?: string; chat?: string; tap?: true; job?: true }
  | { type: "usage_tick"; elapsedSec: number; estUsd: number; remainingTodayMinutes: number; remainingMonthUsd: number }
  | { type: "error"; message: string; code?: string; fatal?: boolean };

export function demoRealtimeVoiceStatus(): RealtimeVoiceStatus {
  return {
    agents: [],
    enabled: false,
    provider: "openai",
    xaiVoice: "eve",
    openaiModel: "gpt-realtime-2.1-mini",
    openaiVoice: "coral",
    dailyLimitMinutes: REALTIME_LIMITS.dailyMinutesDefault,
    monthlyCapUsd: REALTIME_LIMITS.monthlyCapDefault,
    bargeIn: true,
    pushToTalk: false,
    hasXaiKey: false,
    xaiKeySource: "none",
    hasOpenaiKey: false,
    openaiKeySource: "none",
    activeKeyReady: false,
    redlynConfigured: false,
    pricing: REALTIME_PRICING,
    usage: {
      todayMinutes: 0,
      todayUsd: 0,
      todaySessions: 0,
      monthMinutes: 0,
      monthUsd: 0,
      monthSessions: 0,
      remainingTodayMinutes: REALTIME_LIMITS.dailyMinutesDefault,
      remainingMonthUsd: REALTIME_LIMITS.monthlyCapDefault,
      blockedReason: null,
    },
  };
}
