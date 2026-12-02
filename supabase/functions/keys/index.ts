import { readEnv } from "../_shared/env.ts";
import { keysHandler } from "./handler.ts";

const deno = (globalThis as unknown as { Deno: { serve(handler: (req: Request) => Promise<Response>): unknown } }).Deno;
deno.serve(keysHandler(await readEnv()));
