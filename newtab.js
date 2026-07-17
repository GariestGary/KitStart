const STORAGE_KEY = "shortcuts";
const ROOT_CONTAINER = "root";
const REORDER_DELAY = 190;
const FOLDER_HOVER_DELAY = 620;
const FOLDER_EXIT_DELAY = 520;
const DRAG_THRESHOLD = 5;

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
const folderGrid = document.querySelector("#folder-grid");
const emptyState = document.querySelector("#empty-state");
const shortcutTemplate = document.querySelector("#shortcut-template");
const folderTemplate = document.querySelector("#folder-template");
const folderOverlay = document.querySelector("#folder-overlay");
const folderPanel = document.querySelector(".folder-panel");
const folderNameInput = document.querySelector("#folder-name");
const dialog = document.querySelector("#add-dialog");
const form = document.querySelector("#add-form");
const urlInput = document.querySelector("#site-url");
const titleInput = document.querySelector("#site-title");
const formError = document.querySelector("#form-error");

let shortcuts = [];
let activeFolderId = null;
let editMode = false;
let dragState = null;
let pendingDragAction = null;

const iconJiggleStates = new Map();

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
  return crypto.randomUUID?.()
    ?? `${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function normalizeSite(item) {
  return {
    id: item.id || makeId(),
    type: "site",
    title: item.title || "Сайт",
    url: item.url
  };
}

function normalizeEntry(item) {
  if (item?.type === "folder" && Array.isArray(item.items)) {
    return {
      id: item.id || makeId(),
      type: "folder",
      title: item.title || "Папка",
      items: item.items
        .filter((child) => child?.url)
        .map(normalizeSite)
    };
  }

  return normalizeSite(item);
}

async function loadShortcuts() {
  const data = await storage.get(STORAGE_KEY);
  const stored = Array.isArray(data[STORAGE_KEY]) ? data[STORAGE_KEY] : [];
  shortcuts = stored.filter(Boolean).map(normalizeEntry);
  collapseSmallFolders();
  render();
}

async function saveShortcuts() {
  await storage.set({ [STORAGE_KEY]: shortcuts });
}

function getFolder(folderId) {
  const entry = shortcuts.find((item) => item.id === folderId);
  return entry?.type === "folder" ? entry : null;
}

function getContainer(containerId) {
  if (containerId === ROOT_CONTAINER) {
    return shortcuts;
  }

  return getFolder(containerId)?.items ?? null;
}

function getEntry(containerId, entryId) {
  return getContainer(containerId)?.find((item) => item.id === entryId) ?? null;
}

function gridForContainer(containerId) {
  return containerId === ROOT_CONTAINER ? grid : folderGrid;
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

function configureIcon(icon, fallback, site) {
  const candidates = [
    siteFaviconUrl(site.url),
    browserFaviconUrl(site.url)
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

    setFallback(icon, fallback, site.title);
  });
  icon.src = candidates[candidateIndex];
}

function render() {
  stopAllIconJiggles();
  grid.replaceChildren();
  folderGrid.replaceChildren();
  emptyState.hidden = shortcuts.length !== 0;

  renderGrid(grid, shortcuts, ROOT_CONTAINER);

  const activeFolder = getFolder(activeFolderId);
  if (activeFolder) {
    folderOverlay.hidden = false;
    folderNameInput.value = activeFolder.title;
    folderNameInput.readOnly = !editMode;
    renderGrid(folderGrid, activeFolder.items, activeFolder.id);
  } else {
    activeFolderId = null;
    folderOverlay.hidden = true;
  }

  restoreDragPlaceholder();

  if (editMode) {
    startIconJiggles();
  }
}

function renderGrid(targetGrid, entries, containerId) {
  for (const entry of entries) {
    const node = entry.type === "folder"
      ? createFolderNode(entry, containerId)
      : createSiteNode(entry, containerId);
    targetGrid.append(node);
  }
}

function setNodeMetadata(node, entry, containerId) {
  node.dataset.id = entry.id;
  node.dataset.containerId = containerId;
  node.dataset.kind = entry.type;
  node.addEventListener("pointerdown", (event) => {
    startPointerDrag(event, node, entry, containerId);
  });
}

function createSiteNode(site, containerId) {
  const node = shortcutTemplate.content.firstElementChild.cloneNode(true);
  const link = node.querySelector(".shortcut-link");
  const icon = node.querySelector(".shortcut-icon");
  const fallback = node.querySelector(".shortcut-fallback");
  const title = node.querySelector(".shortcut-title");
  const removeButton = node.querySelector(".shortcut-remove");

  setNodeMetadata(node, site, containerId);
  link.href = site.url;
  link.title = site.url;
  link.setAttribute("aria-label", site.title);
  title.textContent = site.title;
  removeButton.setAttribute("aria-label", `Удалить ярлык «${site.title}»`);
  configureIcon(icon, fallback, site);

  link.addEventListener("click", (event) => {
    if (editMode) {
      event.preventDefault();
    }
  });

  removeButton.addEventListener("click", async () => {
    removeEntry(containerId, site.id);
    render();
    await saveShortcuts();
  });

  return node;
}

function createFolderNode(folder, containerId) {
  const node = folderTemplate.content.firstElementChild.cloneNode(true);
  const button = node.querySelector(".folder-open-button");
  const preview = node.querySelector(".folder-preview");
  const title = node.querySelector(".shortcut-title");

  setNodeMetadata(node, folder, containerId);
  button.setAttribute("aria-label", `Открыть папку «${folder.title}»`);
  title.textContent = folder.title;
  renderFolderPreview(preview, folder.items);

  button.addEventListener("click", () => {
    if (!editMode) {
      openFolder(folder.id);
    }
  });

  return node;
}

function renderFolderPreview(preview, items) {
  const visibleItems = items.slice(0, 4);
  preview.className = `folder-preview folder-preview--${Math.max(2, visibleItems.length)}`;

  for (const site of visibleItems) {
    const item = document.createElement("span");
    const icon = document.createElement("img");
    const fallback = document.createElement("span");

    item.className = "folder-preview-item";
    fallback.className = "folder-preview-fallback";
    icon.alt = "";
    icon.width = 14;
    icon.height = 14;
    item.append(icon, fallback);
    preview.append(item);
    configureIcon(icon, fallback, site);
  }
}

function openFolder(folderId) {
  if (!getFolder(folderId)) {
    return;
  }

  activeFolderId = folderId;
  render();
}

function closeFolder() {
  if (dragState?.started && dragState.containerId !== ROOT_CONTAINER) {
    return;
  }

  activeFolderId = null;
  render();
}

function removeEntry(containerId, entryId) {
  const container = getContainer(containerId);
  const index = container?.findIndex((item) => item.id === entryId) ?? -1;

  if (index < 0) {
    return;
  }

  container.splice(index, 1);

  if (containerId !== ROOT_CONTAINER) {
    collapseFolder(containerId);
  }
}

function collapseFolder(folderId) {
  const folderIndex = shortcuts.findIndex((item) => item.id === folderId);
  const folder = shortcuts[folderIndex];

  if (folderIndex < 0 || folder?.type !== "folder" || folder.items.length > 1) {
    return;
  }

  shortcuts.splice(folderIndex, 1, ...folder.items);
  if (activeFolderId === folderId) {
    activeFolderId = null;
  }
}

function collapseSmallFolders() {
  for (const entry of [...shortcuts]) {
    if (entry.type === "folder" && entry.items.length <= 1) {
      collapseFolder(entry.id);
    }
  }
}

function startPointerDrag(event, node, entry, containerId) {
  if (
    !editMode
    || event.button !== 0
    || event.target.closest(".shortcut-remove")
  ) {
    return;
  }

  event.preventDefault();
  const bounds = node.getBoundingClientRect();

  dragState = {
    node,
    pointerId: event.pointerId,
    itemId: entry.id,
    itemType: entry.type,
    containerId,
    startX: event.clientX,
    startY: event.clientY,
    grabX: event.clientX - bounds.left,
    grabY: event.clientY - bounds.top,
    started: false,
    avatar: null,
    hoverKey: null,
    suppressExitUntil: 0
  };

  node.setPointerCapture(event.pointerId);
}

function movePointerDrag(event) {
  if (!dragState || event.pointerId !== dragState.pointerId) {
    return;
  }

  const distance = Math.hypot(
    event.clientX - dragState.startX,
    event.clientY - dragState.startY
  );

  if (!dragState.started) {
    if (distance < DRAG_THRESHOLD) {
      return;
    }

    beginDragAvatar();
  }

  event.preventDefault();
  positionDragAvatar(event.clientX, event.clientY);
  updateDragDestination(event.clientX, event.clientY);
}

function beginDragAvatar() {
  const bounds = dragState.node.getBoundingClientRect();
  const avatar = document.createElement("div");
  const visual = dragState.node.querySelector(".shortcut-visual").cloneNode(true);

  avatar.className = "drag-avatar";
  avatar.style.width = `${bounds.width}px`;
  avatar.style.height = `${bounds.height}px`;
  avatar.style.left = `${bounds.left}px`;
  avatar.style.top = `${bounds.top}px`;
  avatar.append(visual);
  document.body.append(avatar);

  dragState.started = true;
  dragState.avatar = avatar;
  dragState.node.classList.add("drag-placeholder");
  stopIconJiggle(dragState.node.querySelector(".shortcut-icon-wrap, .folder-icon"));

  try {
    avatar.setPointerCapture(dragState.pointerId);
  } catch {
    document.body.setPointerCapture(dragState.pointerId);
  }
}

function positionDragAvatar(pointerX, pointerY) {
  dragState.avatar.style.left = `${pointerX - dragState.grabX}px`;
  dragState.avatar.style.top = `${pointerY - dragState.grabY}px`;
}

function findShortcutAtPoint(x, y) {
  for (const element of document.elementsFromPoint(x, y)) {
    const shortcut = element.closest?.(".shortcut");

    if (
      shortcut
      && shortcut !== dragState.node
      && !shortcut.classList.contains("drag-placeholder")
    ) {
      return shortcut;
    }
  }

  return null;
}

function isOverIcon(node, x, y) {
  const icon = node.querySelector(".shortcut-icon-wrap, .folder-icon");
  const bounds = icon?.getBoundingClientRect();

  if (!bounds) {
    return false;
  }

  const margin = 7;
  return (
    x >= bounds.left - margin
    && x <= bounds.right + margin
    && y >= bounds.top - margin
    && y <= bounds.bottom + margin
  );
}

function pointInside(element, x, y) {
  const bounds = element.getBoundingClientRect();
  return x >= bounds.left && x <= bounds.right
    && y >= bounds.top && y <= bounds.bottom;
}

function updateDragDestination(x, y) {
  const targetNode = findShortcutAtPoint(x, y);

  if (dragState.containerId !== ROOT_CONTAINER) {
    if (
      !pointInside(folderPanel, x, y)
      && Date.now() >= dragState.suppressExitUntil
    ) {
      setPendingDragAction({
        key: `exit:${dragState.containerId}`,
        delay: FOLDER_EXIT_DELAY,
        commitOnDrop: false,
        run: moveDraggedItemOutOfFolder
      });
      return;
    }

    if (targetNode?.dataset.containerId === dragState.containerId) {
      setPendingDragAction({
        key: `reorder:${dragState.containerId}:${targetNode.dataset.id}`,
        delay: REORDER_DELAY,
        run: () => reorderDraggedItem(targetNode.dataset.id)
      });
      return;
    }

    clearDragHover();
    return;
  }

  if (targetNode?.dataset.containerId !== ROOT_CONTAINER) {
    clearDragHover();
    return;
  }

  const draggedEntry = getEntry(ROOT_CONTAINER, dragState.itemId);
  const targetEntry = getEntry(ROOT_CONTAINER, targetNode.dataset.id);

  if (
    draggedEntry?.type === "site"
    && targetEntry?.type === "site"
    && isOverIcon(targetNode, x, y)
  ) {
    setPendingDragAction({
      key: `create-folder:${targetEntry.id}`,
      delay: FOLDER_HOVER_DELAY,
      highlightNode: targetNode,
      run: () => createFolderFromDraggedItem(targetEntry.id)
    });
    return;
  }

  if (
    draggedEntry?.type === "site"
    && targetEntry?.type === "folder"
    && isOverIcon(targetNode, x, y)
  ) {
    setPendingDragAction({
      key: `enter-folder:${targetEntry.id}`,
      delay: FOLDER_HOVER_DELAY,
      highlightNode: targetNode,
      run: () => moveDraggedItemIntoFolder(targetEntry.id)
    });
    return;
  }

  if (targetEntry) {
    setPendingDragAction({
      key: `reorder:${ROOT_CONTAINER}:${targetEntry.id}`,
      delay: REORDER_DELAY,
      run: () => reorderDraggedItem(targetEntry.id)
    });
    return;
  }

  clearDragHover();
}

function setPendingDragAction(action) {
  if (dragState?.hoverKey === action.key) {
    return;
  }

  clearPendingDragAction();
  dragState.hoverKey = action.key;
  action.highlightNode?.classList.add("folder-drop-target");
  pendingDragAction = {
    ...action,
    timer: setTimeout(() => {
      const current = pendingDragAction;
      pendingDragAction = null;
      current?.highlightNode?.classList.remove("folder-drop-target");
      current?.run();
    }, action.delay)
  };
}

function clearPendingDragAction() {
  if (pendingDragAction?.timer) {
    clearTimeout(pendingDragAction.timer);
  }
  pendingDragAction?.highlightNode?.classList.remove("folder-drop-target");
  pendingDragAction = null;
}

function clearDragHover() {
  clearPendingDragAction();
  if (dragState) {
    dragState.hoverKey = null;
  }
}

function runPendingDragActionNow() {
  const action = pendingDragAction;
  clearPendingDragAction();
  if (action?.commitOnDrop !== false) {
    action?.run();
  }
}

function reorderDraggedItem(targetId) {
  const container = getContainer(dragState.containerId);
  const fromIndex = container?.findIndex((item) => item.id === dragState.itemId) ?? -1;
  const toIndex = container?.findIndex((item) => item.id === targetId) ?? -1;
  const targetGrid = gridForContainer(dragState.containerId);
  const draggedNode = dragState.node;
  const targetNode = [...targetGrid.children]
    .find((item) => item.dataset.id === targetId);

  if (
    fromIndex < 0
    || toIndex < 0
    || fromIndex === toIndex
    || !draggedNode
    || !targetNode
  ) {
    return;
  }

  const positionsBefore = captureGridPositions(targetGrid);
  const [moved] = container.splice(fromIndex, 1);
  container.splice(toIndex, 0, moved);

  if (fromIndex < toIndex) {
    targetNode.after(draggedNode);
  } else {
    targetNode.before(draggedNode);
  }

  animateGridMovement(targetGrid, positionsBefore, draggedNode);
}

function captureGridPositions(targetGrid) {
  return new Map(
    [...targetGrid.children].map((item) => [
      item.dataset.id,
      item.getBoundingClientRect()
    ])
  );
}

function animateGridMovement(targetGrid, positionsBefore, excludedNode = null) {
  for (const item of targetGrid.children) {
    if (item === excludedNode) {
      continue;
    }

    const before = positionsBefore.get(item.dataset.id);
    const after = item.getBoundingClientRect();

    if (!before || (before.left === after.left && before.top === after.top)) {
      continue;
    }

    item.animate(
      [
        { translate: `${before.left - after.left}px ${before.top - after.top}px` },
        { translate: "0 0" }
      ],
      {
        duration: 230,
        easing: "ease-out"
      }
    );
  }
}

function createFolderFromDraggedItem(targetId) {
  const draggedIndex = shortcuts.findIndex((item) => item.id === dragState.itemId);
  const targetIndex = shortcuts.findIndex((item) => item.id === targetId);
  const dragged = shortcuts[draggedIndex];
  const target = shortcuts[targetIndex];

  if (
    draggedIndex < 0
    || targetIndex < 0
    || dragged?.type !== "site"
    || target?.type !== "site"
  ) {
    return;
  }

  const insertionIndex = shortcuts
    .slice(0, targetIndex)
    .filter((item) => item.id !== dragged.id).length;
  shortcuts = shortcuts.filter(
    (item) => item.id !== dragged.id && item.id !== target.id
  );

  const folder = {
    id: makeId(),
    type: "folder",
    title: "Папка",
    items: [target, dragged]
  };
  shortcuts.splice(insertionIndex, 0, folder);

  dragState.containerId = folder.id;
  dragState.itemType = "site";
  dragState.suppressExitUntil = Date.now() + 800;
  activeFolderId = folder.id;
  clearDragHover();
  render();
}

function moveDraggedItemIntoFolder(folderId) {
  const folder = getFolder(folderId);
  const rootIndex = shortcuts.findIndex((item) => item.id === dragState.itemId);
  const dragged = shortcuts[rootIndex];

  if (!folder || rootIndex < 0 || dragged?.type !== "site") {
    return;
  }

  shortcuts.splice(rootIndex, 1);
  folder.items.push(dragged);
  dragState.containerId = folder.id;
  dragState.suppressExitUntil = Date.now() + 800;
  activeFolderId = folder.id;
  clearDragHover();
  render();
}

function moveDraggedItemOutOfFolder() {
  const folder = getFolder(dragState.containerId);
  const folderIndex = shortcuts.findIndex((item) => item.id === folder?.id);
  const itemIndex = folder?.items.findIndex(
    (item) => item.id === dragState.itemId
  ) ?? -1;

  if (!folder || folderIndex < 0 || itemIndex < 0) {
    return;
  }

  const [dragged] = folder.items.splice(itemIndex, 1);

  if (folder.items.length >= 2) {
    shortcuts.splice(folderIndex + 1, 0, dragged);
  } else if (folder.items.length === 1) {
    shortcuts.splice(folderIndex, 1, folder.items[0], dragged);
  } else {
    shortcuts.splice(folderIndex, 1, dragged);
  }

  dragState.containerId = ROOT_CONTAINER;
  dragState.suppressExitUntil = 0;
  activeFolderId = null;
  clearDragHover();
  render();
}

function restoreDragPlaceholder() {
  if (!dragState?.started) {
    return;
  }

  const targetGrid = gridForContainer(dragState.containerId);
  const node = [...targetGrid.children]
    .find((item) => item.dataset.id === dragState.itemId);

  if (!node) {
    return;
  }

  node.classList.add("drag-placeholder");
  dragState.node = node;
}

function endPointerDrag(event) {
  if (!dragState || event.pointerId !== dragState.pointerId) {
    return;
  }

  event.preventDefault();

  if (!dragState.started) {
    const folderId = dragState.itemType === "folder"
      ? dragState.itemId
      : null;
    releasePointerCapture();
    dragState = null;

    if (folderId) {
      openFolder(folderId);
    }
    return;
  }

  runPendingDragActionNow();
  settleDrag(true);
  saveShortcuts().catch((error) => {
    console.error("Не удалось сохранить расположение ярлыков:", error);
  });
}

function cancelPointerDrag(event) {
  if (!dragState || event.pointerId !== dragState.pointerId) {
    return;
  }

  settleDrag(true);
}

function releasePointerCapture() {
  if (!dragState) {
    return;
  }

  const captureTargets = [dragState.avatar, document.body, dragState.node];
  for (const target of captureTargets) {
    if (target?.hasPointerCapture?.(dragState.pointerId)) {
      target.releasePointerCapture(dragState.pointerId);
    }
  }
}

function settleDrag(animate) {
  clearPendingDragAction();

  if (!dragState) {
    return;
  }

  releasePointerCapture();
  const { avatar, node } = dragState;
  dragState = null;

  if (!avatar) {
    node?.classList.remove("drag-placeholder");
    return;
  }

  const finish = () => {
    avatar.remove();
    node?.classList.remove("drag-placeholder");

    if (editMode && node?.isConnected) {
      startIconJiggle(
        node.querySelector(".shortcut-icon-wrap, .folder-icon")
      );
    }
  };

  if (!animate || !node?.isConnected) {
    finish();
    return;
  }

  const avatarBounds = avatar.getBoundingClientRect();
  const targetBounds = node.getBoundingClientRect();
  const animation = avatar.animate(
    [
      { transform: "translate3d(0, 0, 0)" },
      {
        transform: `translate3d(${targetBounds.left - avatarBounds.left}px, ${targetBounds.top - avatarBounds.top}px, 0)`
      }
    ],
    {
      duration: 180,
      easing: "ease-out",
      fill: "forwards"
    }
  );
  animation.addEventListener("finish", finish, { once: true });
}

function randomBetween(min, max) {
  return min + Math.random() * (max - min);
}

function randomJiggleTransform() {
  const x = randomBetween(-0.75, 0.75).toFixed(2);
  const y = randomBetween(-0.75, 0.75).toFixed(2);
  const angle = randomBetween(-1.15, 1.15).toFixed(2);
  return `translate3d(${x}px, ${y}px, 0) rotate(${angle}deg)`;
}

function startIconJiggles() {
  document
    .querySelectorAll(".shortcut-icon-wrap, .folder-icon")
    .forEach(startIconJiggle);
}

function startIconJiggle(icon) {
  if (
    !icon
    || !editMode
    || icon.closest(".drag-placeholder")
    || iconJiggleStates.has(icon)
  ) {
    return;
  }

  iconJiggleStates.set(icon, {
    animation: null,
    lastTransform: "translate3d(0, 0, 0) rotate(0deg)"
  });
  runRandomJiggle(icon);
}

function runRandomJiggle(icon) {
  const state = iconJiggleStates.get(icon);

  if (!state || !editMode || !icon.isConnected) {
    stopIconJiggle(icon);
    return;
  }

  const keyframes = [{ transform: state.lastTransform }];
  for (let index = 0; index < 6; index += 1) {
    keyframes.push({ transform: randomJiggleTransform() });
  }

  const previousAnimation = state.animation;
  state.lastTransform = keyframes.at(-1).transform;
  const animation = icon.animate(keyframes, {
    duration: randomBetween(390, 540),
    easing: "linear",
    fill: "forwards"
  });

  state.animation = animation;
  previousAnimation?.cancel();
  animation.addEventListener("finish", () => {
    if (iconJiggleStates.get(icon)?.animation === animation) {
      runRandomJiggle(icon);
    }
  }, { once: true });
}

function stopIconJiggle(icon) {
  const state = iconJiggleStates.get(icon);

  if (!state) {
    return;
  }

  state.animation?.cancel();
  iconJiggleStates.delete(icon);
}

function stopAllIconJiggles() {
  for (const icon of [...iconJiggleStates.keys()]) {
    stopIconJiggle(icon);
  }
}

function setEditMode(enabled) {
  editMode = enabled;
  document.body.classList.toggle("edit-mode", editMode);

  document.querySelectorAll(".edit-mode-button").forEach((button) => {
    button.setAttribute("aria-pressed", String(editMode));
  });

  folderNameInput.readOnly = !editMode;

  if (editMode) {
    startIconJiggles();
  } else {
    stopAllIconJiggles();
    settleDrag(true);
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

document.addEventListener("pointermove", movePointerDrag);
document.addEventListener("pointerup", endPointerDrag);
document.addEventListener("pointercancel", cancelPointerDrag);

document.querySelectorAll(".add-site-button").forEach((button) => {
  button.addEventListener("click", openDialog);
});

document.querySelectorAll(".edit-mode-button").forEach((button) => {
  button.addEventListener("click", () => {
    setEditMode(!editMode);
  });
});

document.querySelector("#close-dialog").addEventListener("click", closeDialog);
document.querySelector("#cancel-add").addEventListener("click", closeDialog);

document.addEventListener("click", (event) => {
  if (
    !editMode
    || event.target.closest(
      ".shortcut, .corner-controls, .dialog, .folder-name"
    )
  ) {
    return;
  }

  setEditMode(false);
});

document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && activeFolderId && !dragState) {
    closeFolder();
  }
});

folderOverlay.addEventListener("click", (event) => {
  if (event.target === folderOverlay && !dragState) {
    event.stopPropagation();
    closeFolder();
  }
});

folderNameInput.addEventListener("input", () => {
  const folder = getFolder(activeFolderId);
  if (folder && editMode) {
    folder.title = folderNameInput.value;
  }
});

folderNameInput.addEventListener("change", async () => {
  const folder = getFolder(activeFolderId);
  if (!folder) {
    return;
  }

  folder.title = folderNameInput.value.trim() || "Папка";
  folderNameInput.value = folder.title;
  await saveShortcuts();
});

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

    const destination = getFolder(activeFolderId)?.items ?? shortcuts;
    destination.push({
      id: makeId(),
      type: "site",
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
