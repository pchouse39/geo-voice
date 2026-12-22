export function byId<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Missing element #${id}`);
  return el as T;
}

let snackbarTimer: ReturnType<typeof setTimeout> | null = null;

export function showSnackbar(
  msg: string,
  action?: { label: string; onClick: () => void },
  durationMs = 4200
): void {
  const bar = byId<HTMLElement>("global-toast");
  const msgEl = document.getElementById("snackbar-msg");
  const actionBtn = document.getElementById("snackbar-action") as HTMLButtonElement | null;

  if (msgEl) {
    msgEl.textContent = msg;
  } else {
    bar.textContent = msg;
  }

  if (actionBtn) {
    if (action) {
      actionBtn.textContent = action.label;
      actionBtn.classList.remove("hidden");
      actionBtn.onclick = () => {
        bar.classList.add("hidden");
        if (snackbarTimer) {
          clearTimeout(snackbarTimer);
          snackbarTimer = null;
        }
        action.onClick();
      };
    } else {
      actionBtn.classList.add("hidden");
      actionBtn.onclick = null;
    }
  }

  bar.classList.remove("hidden");
  if (snackbarTimer) clearTimeout(snackbarTimer);
  snackbarTimer = setTimeout(() => {
    bar.classList.add("hidden");
    if (actionBtn) {
      actionBtn.classList.add("hidden");
      actionBtn.onclick = null;
    }
    snackbarTimer = null;
  }, durationMs);
}

export function showToast(msg: string): void {
  showSnackbar(msg, undefined, 3600);
}

export function closeAnyOpenDialog(): boolean {
  const openDialog = document.querySelector<HTMLDialogElement>("dialog[open]");
  if (openDialog) {
    openDialog.close();
    return true;
  }
  return false;
}
