// The page works without this file: it adds copy buttons, the header's light and dark toggle, the
// Mac or Windows setup steps, and points out the download that matches the visitor's computer.

const calm = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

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
  if (/Windows/.test(ua)) return "win";
  return /Macintosh|Mac OS X/.test(ua) ? "mac" : "other";
}

const match = (link) => {
  if (!link) return;
  link.classList.add("is-match");
  link.querySelector(".dl-match").hidden = false;
};

async function markDownload() {
  const kind = platform();
  const note = document.getElementById("not-mac");
  if (kind === "win") return match(document.querySelector('.dl[data-platform="win"]'));
  if (kind !== "mac") {
    note.textContent =
      kind === "mobile"
        ? "Orchestrator runs on a Mac or a Windows PC. Open this page on your computer to download it."
        : "Orchestrator runs on macOS and Windows; there is no Linux version yet.";
    note.hidden = false;
    return;
  }
  const arch = await detectArch();
  match(arch && document.querySelector(`.dl[data-arch="${arch}"]`));
}

/** The setup steps for the visitor's system, Mac or Windows, and the switch between them. */
function osSwitch() {
  const buttons = document.querySelectorAll(".os-switch button");
  const show = (os) => {
    document.documentElement.dataset.os = os;
    for (const b of buttons) b.setAttribute("aria-pressed", String(b.dataset.show === os));
  };
  for (const b of buttons) {
    b.addEventListener("click", () => {
      const os = b.dataset.show;
      if (os === document.documentElement.dataset.os) return;
      show(os);
      if (calm()) return;
      // The steps just shown rise into place; restarting the animation needs a style flush between.
      const shown = document.querySelectorAll(`.steps [data-os="${os}"]`);
      for (const el of shown) el.classList.remove("os-in");
      void document.body.offsetWidth;
      for (const el of shown) el.classList.add("os-in");
    });
  }
  show(platform() === "win" ? "win" : "mac");
}

/** The header's toggle: the other theme from the one showing, remembered for the next visit (theme.js). */
function themeToggle() {
  const button = document.getElementById("theme");
  const light = matchMedia("(prefers-color-scheme: light)");
  const showing = () => document.documentElement.dataset.theme ?? (light.matches ? "light" : "dark");
  const label = () => button.setAttribute("aria-label", `Switch to the ${showing() === "dark" ? "light" : "dark"} theme`);
  const apply = (next) => {
    document.documentElement.dataset.theme = next;
    try {
      localStorage.setItem("theme", next);
    } catch {
      // Not remembered; it still switches.
    }
    label();
  };
  button.addEventListener("click", () => {
    const next = showing() === "dark" ? "light" : "dark";
    if (calm()) return apply(next);
    if (!document.startViewTransition) {
      // No view transitions (an older Firefox or Safari): the colours fade instead.
      const root = document.documentElement;
      root.classList.add("theme-fading");
      apply(next);
      clearTimeout(themeToggle.fade);
      themeToggle.fade = setTimeout(() => root.classList.remove("theme-fading"), 400);
      return;
    }
    // The new theme spreads in a circle from the toggle until it covers the window.
    const box = button.getBoundingClientRect();
    const x = box.left + box.width / 2;
    const y = box.top + box.height / 2;
    const radius = Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y));
    const change = document.startViewTransition(() => apply(next));
    change.ready
      .then(() =>
        document.documentElement.animate(
          { clipPath: [`circle(0px at ${x}px ${y}px)`, `circle(${radius}px at ${x}px ${y}px)`] },
          { duration: 560, easing: "cubic-bezier(0.2, 0.7, 0.2, 1)", pseudoElement: "::view-transition-new(root)" },
        ),
      )
      .catch(() => {
        // Skipped (another switch began, or the tab was hidden): the theme has still changed.
      });
  });
  light.addEventListener("change", label);
  label();
}

addCopyButtons();
themeToggle();
osSwitch();
void markDownload();
