// Test-only preload. Never loaded by the app/production configuration.
// Node's permission model fences fs; this additionally fences ALL outgoing net and subprocess collectors.
import net from 'node:net';
import tls from 'node:tls';
import cp from 'node:child_process';
import {syncBuiltinESMExports,registerHooks} from 'node:module';
// Explicitly isolated surfaces, not application auth/Calendar: background schedules and unused terminal addon.
registerHooks({resolve(specifier,context,next){if(specifier==='node-pty')return {url:'data:text/javascript,export default {spawn(){throw Error("Fixture terminal disabled")}}',shortCircuit:true};if(specifier==='./models.ts')return {url:'data:text/javascript,export const modelsFor=()=>({models:[],default:null});export const pickModel=()=>"";export const CLAUDE_MODELS=[];',shortCircuit:true};if(specifier.endsWith('/timers.ts')||specifier==='./timers.ts')return {url:'data:text/javascript,export const every=()=>async()=>{};export const wake=()=>{};export const list=()=>[];',shortCircuit:true};return next(specifier,context);}});
const violation=(kind:string)=>{const error=Error('Isolated test collector denied: '+kind);console.error('CALENDAR_FENCE_VIOLATION '+kind+' '+error.stack);throw error;};
const loopback=(host:unknown)=>['127.0.0.1','localhost','::1'].includes(String(host));
const orig=net.Socket.prototype.connect;
net.Socket.prototype.connect=function(...args:any[]){const a=Array.isArray(args[0])?args[0]:args;const opt=a[0];const host=typeof opt==='object'?opt.host??'localhost':typeof a[1]==='string'?a[1]:'localhost';if(!loopback(host))return violation('network');return orig.apply(this,args as any);};
const origTLS=tls.connect;
(tls as any).connect=(...args:any[])=>{const a=args[0];if(!a||typeof a!=='object'||!loopback(a.host))return violation('tls');return (origTLS as any)(...args);};
for(const k of ['spawn','spawnSync','exec','execSync','execFile','execFileSync','fork'])(cp as any)[k]=()=>violation('subprocess');
const f=globalThis.fetch;globalThis.fetch=(input,init)=>{const u=new URL(typeof input==='string'||input instanceof URL?String(input):input.url);if(!loopback(u.hostname))return violation('fetch');return f(input,init);};
syncBuiltinESMExports();
