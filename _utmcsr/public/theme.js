// Loaded as a blocking script in <head> so the theme is set before the first paint.
{
  const root = document.documentElement;
  const system = matchMedia("(prefers-color-scheme: dark)");
  let saved = null;
  try { saved = localStorage.getItem("theme"); } catch { /* storage blocked */ }
  if (saved !== "dark" && saved !== "light") saved = null;

  const apply = () => {
    const theme = saved ?? (system.matches ? "dark" : "light");
    root.dataset.theme = theme;
    const button = document.getElementById("theme-toggle");
    if (!button) return;
    const label = `Switch to ${theme === "dark" ? "light" : "dark"} mode`;
    button.textContent = theme === "dark" ? "\u2600\uFE0E" : "\u263E\uFE0E";
    button.title = label;
    button.setAttribute("aria-label", label);
  };

  apply();
  system.addEventListener("change", apply);
  document.addEventListener("DOMContentLoaded", () => {
    apply();
    document.getElementById("theme-toggle").addEventListener("click", () => {
      saved = root.dataset.theme === "dark" ? "light" : "dark";
      try { localStorage.setItem("theme", saved); } catch { /* storage blocked */ }
      apply();
    });
  });
}
