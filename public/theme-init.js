let theme = window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
try {
  const override = localStorage.getItem("qt-hook-theme-override");
  if (override === "light" || override === "dark") theme = override;
} catch {
  // Keep the system preference when storage is unavailable.
}
document.documentElement.dataset.theme = theme;
