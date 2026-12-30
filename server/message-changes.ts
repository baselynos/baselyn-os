import { EventEmitter } from "node:events";

// In-process only. Both transports decide independently which sessions can hear it.
export const messageChanges = new EventEmitter();
