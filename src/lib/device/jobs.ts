import type { DeviceVoice } from './pack.ts';
export type Request =
  | { action: 'prepare'; voice: DeviceVoice }
  | { action: 'say'; voice: DeviceVoice; text: string }
  | { action: 'cutout'; data: Uint8Array; w: number; h: number };
export type Answer = { progress: string } | { error: string } | { result: Uint8Array };
