// The owner's own OS, by name (plan Phase E, 2026-11-17: an OS whose config names nobody is a plain one, never his). No side
// effects: the server tests' sandbox config uses CONFIG (test/helpers.ts), and test/bruce-page.ts gives the UI's modules
// PAGE, what his server writes into the page.
/** His config's `instance` block. */
export const CONFIG = { product: "Bruce Works OS", owner: "Bruce", brand: "Bruce Works", short: "OS", pronoun: "he", stock: true } as const;
/** What his server hands the page (server/instance.ts payload().instance): his names and his crew. */
export const PAGE = {
  ...CONFIG, agent: "Mira", agentProfile: "default", agentId: "mira", nav: [] as string[],
  profiles: [{ id: "default", name: "Mira" }, { id: "apollo", name: "Apollo" }, { id: "jade", name: "Jade" }, { id: "otto", name: "Otto" }, { id: "vulcan", name: "Vulcan" }],
};
