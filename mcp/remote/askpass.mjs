import net from "node:net";

/**
 * ssh's SSH_ASKPASS program while the app connects to a remote host: ssh runs
 * it for each question it has (a password, a key's passphrase, whether to trust
 * a host it has not seen), with the question as its argument. It passes the
 * question to the app over the socket named in ORCHESTRATOR_ASKPASS_SOCK, which
 * shows it in the page, and prints the answer for ssh. Cancelling exits 1,
 * which ssh takes as no answer.
 *
 * SSH_ASKPASS_PROMPT says what kind of question it is: "confirm" wants yes or
 * no by exit status; "none" is a notice (touch your security key) that ssh
 * ends by killing this program.
 */

const sock = process.env.ORCHESTRATOR_ASKPASS_SOCK;
const token = process.env.ORCHESTRATOR_ASKPASS_TOKEN;
if (!sock || !token) process.exit(1);

const prompt = process.argv.slice(2).join(" ");
const kind = process.env.SSH_ASKPASS_PROMPT ?? "";

const conn = net.connect(sock);
let buffer = "";
let answered = false;
conn.setEncoding("utf8");
conn.on("connect", () => conn.write(`${JSON.stringify({ token, prompt, kind })}\n`));
conn.on("data", (chunk) => {
  buffer += chunk;
  const nl = buffer.indexOf("\n");
  if (nl === -1) return;
  let reply = null;
  try {
    reply = JSON.parse(buffer.slice(0, nl));
  } catch {
    // treated as a cancel
  }
  answered = true;
  conn.end();
  if (reply && typeof reply.answer === "string") {
    process.stdout.write(`${reply.answer}\n`, () => process.exit(0));
  } else {
    process.exit(1);
  }
});
conn.on("error", () => answered || process.exit(1));
conn.on("close", () => answered || process.exit(1));
