// For a test that loads the UI's modules in Node and means the owner's own OS (his names, his crew, his own lines): the page as
// his server writes it (window.__BWOS_INSTANCE__, server/instance.ts). Import it FIRST, before anything from src/, so
// lib/instance.ts reads it when it loads. Without it a test gets the plain OS (DEFAULT_INSTANCE), nobody's.
import { PAGE } from "./bruce-instance.ts";
const g = globalThis as { window?: Record<string, unknown> };
g.window = { ...(g.window ?? {}), __BWOS_INSTANCE__: { instance: PAGE } };
