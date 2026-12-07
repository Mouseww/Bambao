// Imported first by main.ts so every later request in this process already goes through the user's proxy.
import { enableGlobalProxy } from "./proxy.ts";

const active = await enableGlobalProxy();
if (active) console.log(`[bambao] 对外请求使用代理 ${active.replace(/\/\/[^@/]*@/, "//***@")}`);
