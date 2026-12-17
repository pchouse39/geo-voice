// GeoVoice Capacitor Boot Module (CSP strict, zero inline script)
try {
  const savedTheme = localStorage.getItem("@geovoice/theme_mode");
  if (savedTheme === "light" || savedTheme === "dark") {
    document.documentElement.dataset.theme = savedTheme;
  } else {
    delete document.documentElement.dataset.theme;
  }
} catch {
  // Ignore storage restrictions
}
document.documentElement.dataset.appReady = "1";
