// Who makes a model, for the small mark beside its name in the two places the brain is picked in Crew chat:
// the composer's model chip and each row of the model picker list. Pure, so it can be tested.
//
// The mark is the maker's own, unchanged: its official single-colour shape in black (light theme) or white (dark theme),
// never stretched, with the clear space the maker asks for, never an agent's face or the app icon. A maker that isn't
// switched on, a model whose maker can't be told for sure, and anything unknown get the plain neutral mark: a wrong
// logo is worse than none. The talk, the chat list and the agents' faces never show these.
//
// Paths copied unchanged from bw-app/app/test/fixtures/makers/ (checked 2026-12-09).

export const MARK_PATHS = {
  openai: "M508.749 317.399C516.777 287.314 508.991 253.884 485.389 230.282C461.788 206.681 428.36 198.895 398.273 206.923C376.231 184.928 343.39 174.956 311.148 183.596C278.906 192.234 255.45 217.292 247.36 247.361C217.291 255.451 192.233 278.91 183.595 311.149C174.957 343.391 184.927 376.232 206.924 398.274C198.896 428.359 206.683 461.789 230.284 485.391C253.885 508.992 287.313 516.779 317.401 508.75C339.442 530.745 372.286 540.717 404.525 532.079C436.767 523.441 460.223 498.384 468.313 468.315C498.383 460.224 523.44 436.766 532.078 404.526C540.716 372.285 530.747 339.443 508.749 317.402V317.399ZM470.899 244.776C486.892 260.77 493.488 282.601 490.687 303.412L415.577 260.046C412.411 258.218 408.509 258.218 405.345 260.046L317.401 310.82V277.526C317.401 275.191 318.652 273.005 320.676 271.837L387.644 233.174C414.178 218.353 448.346 222.223 470.901 244.776H470.899ZM357.837 311.144L398.275 334.491V381.185L357.837 404.532L317.398 381.185V334.491L357.837 311.144ZM264.776 269.693C265.207 239.305 285.644 211.649 316.453 203.393C338.3 197.54 360.505 202.744 377.127 215.573L302.014 258.937C298.848 260.764 296.898 264.144 296.898 267.798V369.346L268.065 352.699C266.043 351.531 264.776 349.353 264.776 347.017V269.691V269.693ZM203.391 316.454C209.244 294.608 224.854 277.978 244.276 269.999V356.73C244.276 360.384 246.226 363.763 249.392 365.591L337.337 416.365L308.503 433.013C306.481 434.181 303.961 434.188 301.939 433.02L234.971 394.357C208.868 378.789 195.138 347.261 203.391 316.454ZM244.775 470.9C228.781 454.906 222.186 433.075 224.986 412.264L300.096 455.63C303.263 457.457 307.164 457.457 310.328 455.63L398.273 404.856V438.149C398.273 440.485 397.022 442.671 394.997 443.839L328.029 482.502C301.495 497.322 267.327 493.452 244.772 470.9H244.775ZM450.897 445.982C450.466 476.371 430.029 504.027 399.22 512.283C377.373 518.136 355.168 512.932 338.547 500.102L413.659 456.738C416.826 454.911 418.775 451.532 418.775 447.877V346.329L447.609 362.977C449.631 364.145 450.897 366.323 450.897 368.659V445.985V445.982ZM512.282 399.221C506.429 421.068 490.819 437.697 471.397 445.676V358.946C471.397 355.292 469.448 351.912 466.281 350.085L378.336 299.311L407.17 282.663C409.192 281.495 411.712 281.487 413.734 282.655L480.702 321.318C506.805 336.887 520.536 368.415 512.282 399.221Z",
  mistral: "M17.143 3.429v3.428h-3.429v3.429h-3.428V6.857H6.857V3.43H3.43v13.714H0v3.428h10.286v-3.428H6.857v-3.429h3.429v3.429h3.429v-3.429h3.428v3.429h-3.428v3.428H24v-3.428h-3.43V3.429z",
  deepseek: "M23.748 4.651c-.254-.124-.364.113-.512.233-.051.04-.094.09-.137.137-.372.397-.806.657-1.373.626-.829-.046-1.537.214-2.163.848-.133-.782-.575-1.248-1.247-1.548-.352-.155-.708-.311-.955-.65-.172-.24-.219-.509-.305-.774-.055-.16-.11-.323-.293-.35-.2-.031-.278.136-.356.276-.313.572-.434 1.202-.422 1.84.027 1.436.633 2.58 1.838 3.393.137.094.172.187.129.323-.082.28-.18.553-.266.833-.055.179-.137.218-.328.14a5.5 5.5 0 0 1-1.737-1.179c-.857-.828-1.631-1.743-2.597-2.46a12 12 0 0 0-.689-.47c-.985-.957.13-1.743.387-1.836.27-.098.094-.433-.778-.428-.872.003-1.67.295-2.687.685a3 3 0 0 1-.465.136 9.6 9.6 0 0 0-2.883-.101c-1.885.21-3.39 1.1-4.497 2.622C.082 8.776-.231 10.854.152 13.02c.403 2.284 1.568 4.175 3.36 5.653 1.857 1.533 3.997 2.284 6.438 2.14 1.482-.085 3.132-.284 4.994-1.86.47.234.962.328 1.78.398.629.058 1.235-.031 1.705-.129.735-.155.684-.836.418-.961-2.155-1.004-1.682-.595-2.112-.926 1.095-1.295 2.768-3.598 3.284-6.733.05-.346.115-.834.108-1.114-.004-.171.035-.238.23-.257a4.2 4.2 0 0 0 1.545-.475c1.397-.763 1.96-2.016 2.093-3.517.02-.23-.004-.467-.247-.588M11.58 18.168c-2.088-1.642-3.101-2.183-3.52-2.16-.39.024-.32.472-.234.763.09.288.207.487.371.74.114.167.192.416-.113.603-.673.416-1.842-.14-1.897-.168-1.361-.801-2.5-1.86-3.301-3.306-.775-1.393-1.225-2.888-1.299-4.482-.02-.385.094-.522.477-.592a4.7 4.7 0 0 1 1.53-.038c2.131.311 3.946 1.264 5.467 2.774.868.86 1.525 1.887 2.202 2.89.72 1.066 1.494 2.082 2.48 2.915.348.291.626.513.892.677-.802.09-2.14.109-3.055-.615zm1.001-6.44a.306.306 0 0 1 .415-.287.3.3 0 0 1 .113.074.3.3 0 0 1 .086.214c0 .17-.136.307-.308.307a.303.303 0 0 1-.306-.307m3.11 1.596c-.2.081-.4.151-.591.16a1.25 1.25 0 0 1-.798-.254c-.274-.23-.47-.358-.551-.758a1.7 1.7 0 0 1 .015-.588c.07-.327-.007-.537-.238-.727-.188-.156-.426-.199-.689-.199a.6.6 0 0 1-.254-.078.253.253 0 0 1-.114-.358 1 1 0 0 1 .192-.21c.356-.202.767-.136 1.146.016.352.144.618.408 1.001.782.392.451.462.576.685.915.176.264.336.536.446.848.066.194-.02.353-.25.45",
  qwen: "M23.919 14.545 20.817 9.17l1.47-2.544a.56.56 0 0 0 0-.566l-1.633-2.83a.57.57 0 0 0-.49-.283h-6.207L12.487.402a.57.57 0 0 0-.49-.284H8.732a.56.56 0 0 0-.49.284L5.139 5.775h-2.94a.56.56 0 0 0-.49.284L.077 8.887a.56.56 0 0 0 0 .567L3.18 14.83l-1.47 2.545a.56.56 0 0 0 0 .566l1.634 2.83a.57.57 0 0 0 .49.283h6.205l1.47 2.545a.57.57 0 0 0 .49.284h3.266a.57.57 0 0 0 .49-.284l3.104-5.375h2.94a.57.57 0 0 0 .49-.283l1.634-2.828a.55.55 0 0 0-.004-.568M8.733.686l1.634 2.828-1.634 2.828H21.8L20.164 9.17H7.425L5.63 6.06Zm1.306 19.801-6.205-.002 1.634-2.83h3.265L2.201 6.344h3.267q3.182 5.517 6.367 11.032zm10.124-5.66L18.53 12l-6.532 11.315-1.634-2.83c2.129-3.673 4.25-7.351 6.373-11.028h3.592l3.102 5.374z",
  moonshot: "m1.053 16.91 9.538 2.55a21 20.981 0 0 0 .06 2.031l5.956 1.592a12 11.99 0 0 1-15.554-6.172m-1.02-5.79 11.352 3.035a21 20.981 0 0 0-.469 2.01l10.817 2.89a12 11.99 0 0 1-1.845 2.004L.658 15.918a12 11.99 0 0 1-.625-4.796m1.593-5.146L13.573 9.17a21 20.981 0 0 0-1.01 1.874l11.297 3.02a21 20.981 0 0 1-.67 2.362l-11.55-3.087L.125 10.26a12 11.99 0 0 1 1.499-4.285ZM6.067 1.58l11.285 3.016a21 20.981 0 0 0-1.688 1.719l7.824 2.091a21 20.981 0 0 1 .513 2.664L2.107 5.218a12 11.99 0 0 1 3.96-3.638M21.68 4.866 7.222 1.003A12 11.99 0 0 1 21.68 4.866",
  zai: "M12.606 1.806l-1.677 2.388c-0.258 0.374-0.697 0.606-1.161 0.606h-9.162V1.794C0.594 1.806 12.606 1.806 12.606 1.806zM24 1.806L9.6 22.206 0 22.206 14.4 1.806zM11.394 22.206l1.69-2.4c0.258-0.374 0.697-0.606 1.161-0.606h9.149v3.006H11.394z",
  anthropic: "M17.3041 3.541h-3.6718l6.696 16.918H24Zm-10.6082 0L0 20.459h3.7442l1.3693-3.5527h7.0052l1.3693 3.5528h3.7442L10.5363 3.5409Zm-.3712 10.2232 2.2914-5.9456 2.2914 5.9456Z",
  google: "M12.48 10.92v3.28h7.84c-.24 1.84-.853 3.187-1.787 4.133-1.147 1.147-2.933 2.4-6.053 2.4-4.827 0-8.6-3.893-8.6-8.72s3.773-8.72 8.6-8.72c2.6 0 4.507 1.027 5.907 2.347l2.307-2.307C18.747 1.44 16.133 0 12.48 0 5.867 0 .307 5.387.307 12s5.56 12 12.173 12c3.573 0 6.267-1.173 8.373-3.36 2.16-2.16 2.84-5.213 2.84-7.667 0-.76-.053-1.467-.173-2.053H12.48z",
  meta: "M6.915 4.03c-1.968 0-3.683 1.28-4.871 3.113C.704 9.208 0 11.883 0 14.449c0 .706.07 1.369.21 1.973a6.624 6.624 0 0 0 .265.86 5.297 5.297 0 0 0 .371.761c.696 1.159 1.818 1.927 3.593 1.927 1.497 0 2.633-.671 3.965-2.444.76-1.012 1.144-1.626 2.663-4.32l.756-1.339.186-.325c.061.1.121.196.183.3l2.152 3.595c.724 1.21 1.665 2.556 2.47 3.314 1.046.987 1.992 1.22 3.06 1.22 1.075 0 1.876-.355 2.455-.843a3.743 3.743 0 0 0 .81-.973c.542-.939.861-2.127.861-3.745 0-2.72-.681-5.357-2.084-7.45-1.282-1.912-2.957-2.93-4.716-2.93-1.047 0-2.088.467-3.053 1.308-.652.57-1.257 1.29-1.82 2.05-.69-.875-1.335-1.547-1.958-2.056-1.182-.966-2.315-1.303-3.454-1.303zm10.16 2.053c1.147 0 2.188.758 2.992 1.999 1.132 1.748 1.647 4.195 1.647 6.4 0 1.548-.368 2.9-1.839 2.9-.58 0-1.027-.23-1.664-1.004-.496-.601-1.343-1.878-2.832-4.358l-.617-1.028a44.908 44.908 0 0 0-1.255-1.98c.07-.109.141-.224.211-.327 1.12-1.667 2.118-2.602 3.358-2.602zm-10.201.553c1.265 0 2.058.791 2.675 1.446.307.327.737.871 1.234 1.579l-1.02 1.566c-.757 1.163-1.882 3.017-2.837 4.338-1.191 1.649-1.81 1.817-2.486 1.817-.524 0-1.038-.237-1.383-.794-.263-.426-.464-1.13-.464-2.046 0-2.221.63-4.535 1.66-6.088.454-.687.964-1.226 1.533-1.533a2.264 2.264 0 0 1 1.088-.285z",
} as const;

export type MakerId = "openai" | "anthropic" | "google" | "xai" | "meta" | "mistral" | "deepseek" | "qwen" | "moonshot" | "zai";

export type Shape = {
  d: string; seen: [number, number, number, number]; optical: number; clear: number;
  source: string; fetched: string;
};
type Maker = { name: string; show: boolean; shape?: Shape };

const FETCHED = "2026-12-09";
const SI = "Simple Icons 16.40.0, cdn.jsdelivr.net/npm/simple-icons@16.40.0/icons/";

export const MAKERS: Record<MakerId, Maker> = {
  openai: {
    name: "OpenAI", show: true,
    shape: { d: MARK_PATHS.openai, seen: [180.49, 180.49, 535.18, 535.18], optical: 1, clear: 0.51, source: "openai.com/brand OAI_OpenAI-Blossom_Black.svg", fetched: FETCHED },
  },
  mistral: {
    name: "Mistral AI", show: true,
    shape: { d: MARK_PATHS.mistral, seen: [0, 3.42, 24, 20.58], optical: 0.92, clear: 0.5, source: `${SI}mistralai.svg`, fetched: FETCHED },
  },
  deepseek: {
    name: "DeepSeek", show: true,
    shape: { d: MARK_PATHS.deepseek, seen: [0, 3.16, 24.01, 20.84], optical: 1, clear: 0, source: `${SI}deepseek.svg`, fetched: FETCHED },
  },
  qwen: {
    name: "Qwen", show: true,
    shape: { d: MARK_PATHS.qwen, seen: [-0.01, 0.11, 24.01, 23.89], optical: 0.94, clear: 0, source: `${SI}qwen.svg`, fetched: FETCHED },
  },
  moonshot: {
    name: "Moonshot AI", show: true,
    shape: { d: MARK_PATHS.moonshot, seen: [0, -0.01, 24.01, 24], optical: 0.94, clear: 0, source: `${SI}moonshotai.svg`, fetched: FETCHED },
  },
  zai: {
    name: "Z.ai", show: true,
    shape: { d: MARK_PATHS.zai, seen: [0, 1.79, 24, 22.21], optical: 0.9, clear: 0, source: `${SI}zdotai.svg`, fetched: FETCHED },
  },
  // The owner's pick (2026-12-09: "Use their real marks"): single `show:` switch per maker.
  anthropic: {
    name: "Anthropic", show: true,
    shape: { d: MARK_PATHS.anthropic, seen: [0, 3.54, 24, 20.46], optical: 0.94, clear: 0.5, source: `${SI}anthropic.svg`, fetched: FETCHED },
  },
  google: {
    name: "Google", show: true,
    shape: { d: MARK_PATHS.google, seen: [0.3, 0, 23.7, 24], optical: 0.94, clear: 0.98, source: `${SI}google.svg`, fetched: FETCHED },
  },
  // Meta stays off (its clear space leaves the mark under 9 px readable floor); xAI stays off until its official file is saved.
  meta: {
    name: "Meta", show: false,
    shape: { d: MARK_PATHS.meta, seen: [0, 4.02, 24, 19.98], optical: 1, clear: 1.33, source: `${SI}meta.svg`, fetched: FETCHED },
  },
  xai: { name: "xAI", show: false },
};

export const SMALLEST_MARK = 9;

export function markOf(maker: MakerId | null): Shape | null {
  const m = maker ? MAKERS[maker] : null;
  return m?.show && m.shape ? m.shape : null;
}

export function frameOf(shape: Shape): string {
  const [x0, y0, x1, y1] = shape.seen;
  const side = Math.max(x1 - x0, y1 - y0);
  const r = (n: number) => Math.round(n * 1000) / 1000;
  return `${r((x0 + x1 - side) / 2)} ${r((y0 + y1 - side) / 2)} ${r(side)} ${r(side)}`;
}

export function seenSize(shape: Shape, size: number): [number, number] {
  const [x0, y0, x1, y1] = shape.seen;
  const side = Math.max(x1 - x0, y1 - y0);
  return [(size * (x1 - x0)) / side, (size * (y1 - y0)) / side];
}

export function drawnSize(shape: Shape, slot: number, room: number): number | null {
  const [wide, tall] = seenSize(shape, 1);
  const fits = (slot / 2 + room) / (shape.clear + wide / 2);
  const size = Math.floor(Math.min(slot * shape.optical, fits));
  return size * Math.min(wide, tall) >= SMALLEST_MARK ? size : null;
}

type Publisher = MakerId | [MakerId, RegExp];
const OPENROUTER_PUBLISHERS = new Map<string, Publisher>([
  ["openai", "openai"], ["anthropic", "anthropic"], ["google", "google"], ["meta-llama", "meta"], ["x-ai", "xai"],
  ["mistralai", "mistral"], ["deepseek", "deepseek"], ["qwen", "qwen"], ["moonshotai", "moonshot"], ["z-ai", "zai"],
  ["meta", "meta"],
]);
const CATALOGS = new Map<string, Map<string, Publisher>>([
  ["openrouter", OPENROUTER_PUBLISHERS],
  ["kilocode", OPENROUTER_PUBLISHERS],
  ["nous", OPENROUTER_PUBLISHERS],
  ["ai-gateway", new Map<string, Publisher>([
    ["openai", "openai"], ["anthropic", "anthropic"], ["google", "google"], ["meta", "meta"], ["xai", "xai"],
    ["mistral", "mistral"], ["deepseek", "deepseek"], ["moonshotai", "moonshot"], ["zai", "zai"],
    ["alibaba", ["qwen", /^(?:qwen|qwq|qvq)/]], ["qwen", "qwen"],
  ])],
]);

const NAMED: [MakerId, RegExp][] = [
  ["openai", /^(?:gpt|chatgpt|openai)\d*[a-z]?$/], ["anthropic", /^(?:claude|anthropic)\d*$/], ["google", /^(?:gemini|gemma|google)\d*$/],
  ["xai", /^(?:grok|xai)\d*$/], ["meta", /^(?:llama|meta)\d*$/],
  ["mistral", /^(?:mistral|mixtral|codestral|devstral|magistral|ministral|pixtral|voxtral)\d*$/], ["deepseek", /^deepseek\d*$/],
  ["qwen", /^(?:qwen|qwq|qvq)\d*$/], ["moonshot", /^(?:kimi|moonshot)\d*$/], ["zai", /^(?:glm|zai|zhipu)\d*$/],
];
const othersNamed = (name: string, maker: MakerId) =>
  name.split(/[^a-z0-9]+/).some((word) => NAMED.some(([m, re]) => m !== maker && re.test(word)));

const V = "\\d+(?:\\.\\d+)?";
const DATE = "(?:-\\d{4}-\\d{2}-\\d{2})?";
const FAMILIES: [MakerId, RegExp][] = [
  ["openai", new RegExp(`^(?:gpt-${V}o?(?:-(?:mini|nano|pro|turbo|codex|chat|latest|preview|instant|thinking|max|search-api|search|audio|realtime|instruct|transcribe|tts|oss|120b|20b|16k|32k|900k|sol|astra|terra|luna|spark|fast|flex))*${DATE}|o[1-9](?:-(?:mini|pro|preview|deep-research))*${DATE}|codex-mini(?:-latest)?)$`)],
  ["anthropic", new RegExp(`^claude-(?:(?:fable|opus|sonnet|haiku)-\\d+(?:-\\d+)?|\\d+(?:-\\d+)?-(?:fable|opus|sonnet|haiku))(?:-\\d{8}|-latest)?$`)],
  ["google", new RegExp(`^(?:gemini-${V}(?:-(?:pro|flash|lite|ultra|nano|neon|image|live|exp|preview|thinking|tts|latest|\\d{2}-\\d{2}|\\d{4}))*|gemma-${V}(?:-\\d+(?:\\.\\d+)?[bm])?(?:-(?:it|pt))?)$`)],
  ["xai", new RegExp(`^grok-${V}(?:-(?:mini|fast|beta|vision|heavy|reasoning|non-reasoning|latest|\\d{4}))*$`)],
  ["meta", new RegExp(`^llama-${V}(?:-(?:\\d+b|\\d+e|instruct|scout|maverick|vision|fp8|turbo))*$`)],
  ["mistral", new RegExp(`^(?:mistral|codestral|devstral|magistral|ministral|pixtral|voxtral|open-mistral|open-mixtral|mixtral)-(?:large|medium|small|tiny|nemo|saba|latest|\\d+b|\\d+x\\d+b|\\d{4}|\\d+)(?:-(?:large|medium|small|latest|instruct|\\d+b|\\d{4}|\\d+))*$`)],
  ["deepseek", /^deepseek-(?:chat|reasoner)$/],
  ["qwen", new RegExp(`^(?:qwen(?:${V})?|qwq|qvq)(?:-(?:max|plus|turbo|flash|coder|vl|long|instruct|thinking|latest|preview|\\d+b|a\\d+b|\\d{4}|\\d{2}-\\d{2}))+$`)],
  ["moonshot", new RegExp(`^(?:kimi-k${V}(?:-(?:turbo|thinking|preview|instruct|\\d{4}))*|moonshot-v1-(?:8k|32k|128k|auto)(?:-vision-preview)?)$`)],
  ["zai", new RegExp(`^glm-${V}(?:-(?:air|airx|flash|x|v|plus|long|\\d{4}))*$`)],
];
const OWN_PROVIDERS = new Map<string, MakerId>([
  ["openai", "openai"], ["openai-api", "openai"], ["openai-codex", "openai"], ["anthropic", "anthropic"], ["gemini", "google"],
  ["xai", "xai"], ["mistral", "mistral"], ["deepseek", "deepseek"], ["alibaba", "qwen"], ["qwen-oauth", "qwen"],
  ["kimi-coding", "moonshot"], ["kimi-coding-cn", "moonshot"], ["zai", "zai"],
]);

const BEDROCK_CLAUDE = /^(?:(?:us|eu|apac|au|jp|ca|global|us-gov)\.)?anthropic\.(claude-[a-z0-9-]+?)(?:-v\d+(?::\d+)?)?$/;
const PROVIDER = /^[a-z0-9][a-z0-9._-]{0,40}$/;
const ROUTE = /^[a-z0-9][a-z0-9._:+-]{0,119}(?:\/[a-z0-9][a-z0-9._:+-]{0,119})?(?::[A-Z]{2})?$/;
const family = (bare: string) => FAMILIES.find(([, re]) => re.test(bare))?.[0] ?? null;

/** The maker of a model, from `(provider, model)` or `"provider|model"`. Null when uncertain: never guesses. */
export function makerOf(provider: string, model: string): MakerId | null {
  const p = provider.trim(), m = model.trim();
  if (!p || !m || !/^[\x21-\x7e]+$/.test(p) || !/^[\x21-\x7e]+$/.test(m)) return null;
  if (!PROVIDER.test(p) || !ROUTE.test(m) || /(?:^|[/:])ft[:-]/.test(m)) return null;
  const slash = m.indexOf("/");
  if (slash >= 0) {
    const name = m.slice(slash + 1);
    const pub = CATALOGS.get(p)?.get(m.slice(0, slash));
    const [maker, only] = Array.isArray(pub) ? pub : [pub, null];
    if (!maker || (only && !only.test(name)) || othersNamed(name, maker)) return null;
    return maker;
  }
  if (p === "bedrock") {
    const claude = m.match(BEDROCK_CLAUDE)?.[1];
    return claude && family(claude) === "anthropic" ? "anthropic" : null;
  }
  const maker = family(m);
  return maker && OWN_PROVIDERS.get(p) === maker ? maker : null;
}
