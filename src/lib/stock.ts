// Is this the owner's own OS? The same answer as lib/instance.ts STOCK, read straight from the page with nothing else loaded.
// For the modules an add-on's samples use as it loads (lib/demo-art.ts, by way of lib/demo-helpers.ts): instance.ts leads
// to the add-ons (its spaces), and a loop there means the OS doesn't start (test/addon-import-cycle.test.ts).
import { isStock, type InstancePayload } from "./instance-defs.ts";

const given: Partial<InstancePayload> = (typeof window !== "undefined" && (window as any).__BWOS_INSTANCE__) || {};
export const STOCK = isStock({ stock: given.instance?.stock === true });
