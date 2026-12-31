import { ME, has } from "./instance";
import { HELP_TOPICS } from "./help-topics";
import { hostOf, shown } from "./help";

/** The answers this OS has for this person (`config`: what the OS told the page about its machine, useData().config). */
export const helpTopics = (config?: Parameters<typeof hostOf>[0]) => HELP_TOPICS.filter((t) => shown(t, { has, role: ME.role, host: hostOf(config) }));
