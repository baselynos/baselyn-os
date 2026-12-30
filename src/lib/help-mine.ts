import { ME, has } from "./instance";
import { HELP_TOPICS } from "./help-topics";
import { shown } from "./help";

/** The answers this OS has for this person. */
export const helpTopics = () => HELP_TOPICS.filter((t) => shown(t, { has, role: ME.role }));
