// Loaded before the page paints, so a theme chosen with the header's toggle shows from the first frame.
// Without a choice the page follows the system's light or dark setting.
try {
  const theme = localStorage.getItem("theme");
  if (theme === "light" || theme === "dark") document.documentElement.dataset.theme = theme;
} catch {
  // Storage blocked: the system setting applies.
}
