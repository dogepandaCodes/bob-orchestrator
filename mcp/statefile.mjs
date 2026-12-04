import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

/** The app's own folder: change records, conversation records, settings. */
export const ORCHESTRATOR_HOME = process.env.ORCHESTRATOR_HOME || join(homedir(), ".orchestrator");

/**
 * A small JSON file every copy of the server shares, kept in ORCHESTRATOR_HOME
 * rather than next to the code, which is read-only inside the desktop app.
 * `legacy`: where an earlier version kept it, read until the first write.
 */
export function stateFile(name, legacy) {
  const file = join(ORCHESTRATOR_HOME, name);
  return {
    file,
    read() {
      for (const f of legacy ? [file, legacy] : [file]) {
        try {
          const parsed = JSON.parse(readFileSync(f, "utf8"));
          return parsed && typeof parsed === "object" ? parsed : {};
        } catch (e) {
          // Only a missing file falls back to the old place; a damaged one reads as empty.
          if (e?.code !== "ENOENT") return {};
        }
      }
      return {};
    },
    // Write-then-rename, so another copy never reads half a file.
    write(data) {
      mkdirSync(dirname(file), { recursive: true });
      const tmp = `${file}.${process.pid}.tmp`;
      writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`);
      renameSync(tmp, file);
    },
  };
}
