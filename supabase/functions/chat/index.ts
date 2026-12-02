import { readEnv } from "../_shared/env.ts";
import { chatHandler } from "./handler.ts";

const deno = (globalThis as unknown as { Deno: { serve(handler: (req: Request) => Promise<Response>): unknown } }).Deno;
deno.serve(chatHandler(await readEnv()));
