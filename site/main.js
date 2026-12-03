// The page works without this file: it adds copy buttons, and points out the download that matches
// the visitor's Mac when the browser says which chip it has.

function addCopyButtons() {
  for (const box of document.querySelectorAll(".cmd")) {
    const code = box.querySelector("code");
    const button = document.createElement("button");
    button.type = "button";
    button.className = "copy";
    button.textContent = "Copy";
    button.setAttribute("aria-label", `Copy: ${code.textContent}`);
    button.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(code.textContent);
        button.textContent = "Copied";
        button.classList.add("done");
      } catch {
        // No clipboard access (an old browser, or not https): select the command to copy by hand.
        const range = document.createRange();
        range.selectNodeContents(code);
        const selection = getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
        button.textContent = "Press ⌘C";
      }
      setTimeout(() => {
        button.textContent = "Copy";
        button.classList.remove("done");
      }, 1800);
    });
    box.append(button);
  }
}

/**
 * "arm64", "x64" or null. Chrome and Edge name the architecture outright. Elsewhere, a graphics
 * renderer named "Apple M…" means Apple silicon; nothing here is trusted to mean Intel, since some
 * browsers report a generic renderer.
 */
async function detectArch() {
  try {
    const hints = await navigator.userAgentData?.getHighEntropyValues?.(["architecture"]);
    if (hints?.architecture === "arm") return "arm64";
    if (hints?.architecture === "x86") return "x64";
  } catch {
    // The browser declined; fall through.
  }
  try {
    const gl = document.createElement("canvas").getContext("webgl");
    const info = gl?.getExtension("WEBGL_debug_renderer_info");
    const renderer = info ? String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL)) : "";
    if (/Apple M\d/.test(renderer)) return "arm64";
  } catch {
    // No WebGL.
  }
  return null;
}

function platform() {
  const ua = navigator.userAgent;
  if (/iPhone|iPad|Android/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) return "mobile";
  return /Macintosh|Mac OS X/.test(ua) ? "mac" : "other";
}

async function markDownload() {
  const kind = platform();
  const note = document.getElementById("not-mac");
  if (kind !== "mac") {
    note.textContent =
      kind === "mobile"
        ? "Orchestrator runs on a Mac. Open this page on your Mac to download it."
        : "Orchestrator runs on macOS only for now; there is no Windows or Linux version yet.";
    note.hidden = false;
    return;
  }
  const arch = await detectArch();
  const link = arch && document.querySelector(`.dl[data-arch="${arch}"]`);
  if (!link) return;
  link.classList.add("is-match");
  link.querySelector(".dl-match").hidden = false;
}

addCopyButtons();
void markDownload();
