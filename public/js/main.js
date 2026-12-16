import { bootstrapGeoVoiceApp } from "../../src/app_controller.js";

bootstrapGeoVoiceApp().catch((err) => {
  const target = document.getElementById("explore-btn-sub");
  if (target) {
    target.textContent = err instanceof Error ? err.message : "初始化失敗";
  }
});
