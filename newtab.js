const STORAGE_KEY = "shortcuts";
const extensionStorage = globalThis.chrome?.storage?.sync
  ?? globalThis.chrome?.storage?.local;
const storage = extensionStorage ?? {
  async get(key) {
    const value = localStorage.getItem(key);
    return { [key]: value ? JSON.parse(value) : undefined };
  },
  async set(values) {
    for (const [key, value] of Object.entries(values)) {
      localStorage.setItem(key, JSON.stringify(value));
    }
  }
};

const grid = document.querySelector("#shortcut-grid");
const emptyState = document.querySelector("#empty-state");
const template = document.querySelector("#shortcut-template");
const dialog = document.querySelector("#add-dialog");
const form = document.querySelector("#add-form");
const urlInput = document.querySelector("#site-url");
const titleInput = document.querySelector("#site-title");
const formError = document.querySelector("#form-error");

let shortcuts = [];
let draggedId = null;

function normalizeUrl(value) {
  const trimmed = value.trim();
  const withProtocol = /^[a-z][a-z\d+.-]*:\/\//i.test(trimmed)
    ? trimmed
    : `https://${trimmed}`;
  const url = new URL(withProtocol);

  if (!["http:", "https:"].includes(url.protocol)) {
    throw new Error("Разрешены только адреса http и https.");
  }

  return url;
}

function makeId() {
  return crypto.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

async function loadShortcuts() {
  const data = await storage.get(STORAGE_KEY);
  shortcuts = Array.isArray(data[STORAGE_KEY]) ? data[STORAGE_KEY] : [];
  render();
}

async function saveShortcuts() {
  await storage.set({ [STORAGE_KEY]: shortcuts });
}

function siteFaviconUrl(siteUrl) {
  return new URL("/favicon.ico", siteUrl).href;
}

function browserFaviconUrl(siteUrl) {
  if (!globalThis.chrome?.runtime?.getURL) {
    return siteFaviconUrl(siteUrl);
  }

  const params = new URLSearchParams({
    pageUrl: siteUrl,
    size: "64"
  });
  return chrome.runtime.getURL(`/_favicon/?${params}`);
}

function setFallback(icon, fallback, title) {
  icon.hidden = true;
  fallback.textContent = title.trim().charAt(0).toLocaleUpperCase() || "?";
  fallback.classList.add("visible");
}

function configureIcon(icon, fallback, shortcut) {
  const candidates = [
    siteFaviconUrl(shortcut.url),
    browserFaviconUrl(shortcut.url)
  ];
  let candidateIndex = 0;

  icon.hidden = false;
  fallback.classList.remove("visible");

  icon.addEventListener("error", () => {
    candidateIndex += 1;

    if (candidateIndex < candidates.length) {
      icon.src = candidates[candidateIndex];
      return;
    }

    setFallback(icon, fallback, shortcut.title);
  });

  icon.src = candidates[candidateIndex];
}

function render() {
  grid.replaceChildren();
  emptyState.hidden = shortcuts.length !== 0;

  for (const shortcut of shortcuts) {
    const node = template.content.firstElementChild.cloneNode(true);
    const link = node.querySelector(".shortcut-link");
    const icon = node.querySelector(".shortcut-icon");
    const fallback = node.querySelector(".shortcut-fallback");
    const title = node.querySelector(".shortcut-title");
    const removeButton = node.querySelector(".shortcut-remove");

    node.dataset.id = shortcut.id;
    link.href = shortcut.url;
    link.title = shortcut.url;
    title.textContent = shortcut.title;
    removeButton.setAttribute("aria-label", `Удалить ярлык «${shortcut.title}»`);
    configureIcon(icon, fallback, shortcut);

    removeButton.addEventListener("click", async () => {
      shortcuts = shortcuts.filter((item) => item.id !== shortcut.id);
      render();
      await saveShortcuts();
    });

    node.addEventListener("dragstart", (event) => {
      draggedId = shortcut.id;
      node.classList.add("dragging");
      event.dataTransfer.effectAllowed = "move";
    });

    node.addEventListener("dragend", () => {
      draggedId = null;
      node.classList.remove("dragging");
      document.querySelectorAll(".drag-over").forEach((item) => {
        item.classList.remove("drag-over");
      });
    });

    node.addEventListener("dragover", (event) => {
      if (draggedId && draggedId !== shortcut.id) {
        event.preventDefault();
        node.classList.add("drag-over");
      }
    });

    node.addEventListener("dragleave", () => {
      node.classList.remove("drag-over");
    });

    node.addEventListener("drop", async (event) => {
      event.preventDefault();
      node.classList.remove("drag-over");

      const fromIndex = shortcuts.findIndex((item) => item.id === draggedId);
      const toIndex = shortcuts.findIndex((item) => item.id === shortcut.id);

      if (fromIndex < 0 || toIndex < 0 || fromIndex === toIndex) {
        return;
      }

      const [moved] = shortcuts.splice(fromIndex, 1);
      shortcuts.splice(toIndex, 0, moved);
      render();
      await saveShortcuts();
    });

    grid.append(node);
  }
}

function openDialog() {
  form.reset();
  formError.hidden = true;
  dialog.showModal();
  urlInput.focus();
}

function closeDialog() {
  dialog.close();
}

document.querySelector("#open-add-dialog").addEventListener("click", openDialog);
document.querySelector("#close-dialog").addEventListener("click", closeDialog);
document.querySelector("#cancel-add").addEventListener("click", closeDialog);

dialog.addEventListener("click", (event) => {
  if (event.target === dialog) {
    closeDialog();
  }
});

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  formError.hidden = true;

  try {
    const url = normalizeUrl(urlInput.value);
    const title = titleInput.value.trim() || url.hostname.replace(/^www\./, "");

    shortcuts.push({
      id: makeId(),
      title,
      url: url.href
    });

    await saveShortcuts();
    render();
    closeDialog();
  } catch (error) {
    formError.textContent = error instanceof TypeError
      ? "Введите корректный адрес сайта."
      : error.message;
    formError.hidden = false;
    urlInput.focus();
  }
});

loadShortcuts().catch((error) => {
  console.error("Не удалось загрузить ярлыки:", error);
  emptyState.textContent = "Не удалось загрузить сохранённые ярлыки.";
  emptyState.hidden = false;
});
