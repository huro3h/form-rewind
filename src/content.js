(() => {
  "use strict";

  const F = window.FormRewindFields;
  const UI = window.FormRewindUI;
  const IS_TOP = window === window.top;
  const SETTINGS_KEY = globalThis.FORM_REWIND_SETTINGS_KEY;
  const AUTOLOAD_DEBOUNCE_MS = 300;

  let settings = { ...globalThis.FORM_REWIND_DEFAULTS };
  let fieldSet = null;
  let autoFilled = new WeakSet();
  const loadedEls = new WeakSet();
  let loadedCount = 0;
  let autoloadTimer = null;
  let observer = null;

  async function send(message) {
    try {
      return await chrome.runtime.sendMessage(message);
    } catch {
      return null;
    }
  }

  function writeAll(pairs) {
    const undos = [];
    let applied = 0;
    pairs.forEach(([el, f]) => {
      const undo = F.captureUndo(el);
      if (F.writeValue(el, f)) {
        undos.push(undo);
        applied++;
      }
    });
    const undoAll = () => {
      undos.reverse().forEach((fn) => fn());
      UI.showToast("元に戻しました");
    };
    return { applied, undoAll };
  }

  function setKeyOf(el, f) {
    const form = el.form ? el.form.getAttribute("name") || el.form.id || "" : "";
    const ident = f.name || f.id || (f.label ? `label:${f.label}` : `path:${location.origin + location.pathname}|${f.path}`);
    const choice = f.type === "checkbox" || f.type === "radio" ? `=${f.value}` : "";
    return `${form}@${f.tag}:${f.type}@${ident}${choice}`;
  }

  function entryOf(f) {
    const { tag, type, value, checked, values, text, rich, label } = f;
    return { tag, type, value, checked, values, text, rich, label };
  }

  function savableItems() {
    return F.collect().filter(({ el, field: f }) => {
      if (!F.isRendered(el)) return false;
      if (f.type === "radio") return f.checked;
      if (f.type === "checkbox" || f.tag === "SELECT") return true;
      return F.displayOf(f).trim() !== "";
    });
  }

  async function saveFieldSet() {
    const items = savableItems();
    if (!items.length) {
      if (IS_TOP && !document.querySelector("iframe, frame")) UI.showToast("保存できる項目がありません");
      return;
    }
    const entries = {};
    const radioGroups = [];
    items.forEach(({ el, field }) => {
      const key = setKeyOf(el, field);
      entries[key] = entryOf(field);
      if (field.type === "radio") radioGroups.push({ keep: key, prefix: key.slice(0, key.lastIndexOf("=") + 1) });
    });
    const res = await send({ type: "SAVE_FIELD_SET", origin: location.origin, entries, radioGroups });
    if (!res || !res.ok) {
      UI.showToast("保存できませんでした");
      return;
    }
    fieldSet = res.entries;
    UI.showToast(`${items.length}項目を保存しました`);
    startAutoloadObserver();
  }

  async function fetchFieldSet() {
    const res = await send({ type: "GET_FIELD_SET", origin: location.origin });
    fieldSet = res && res.ok && res.entries && Object.keys(res.entries).length ? res.entries : null;
    return fieldSet;
  }

  function loadFieldSet({ onlyEmpty = false, auto = false } = {}) {
    if (!fieldSet) return 0;
    const pairs = [];
    F.collect().forEach(({ el, field }) => {
      const entry = fieldSet[setKeyOf(el, field)];
      if (!entry) return;
      if (auto) {
        if (entry.auto === false) return;
        if (autoFilled.has(el)) return;
        autoFilled.add(el);
        if (F.isFilled(el)) return;
      } else if (onlyEmpty && F.isFilled(el)) {
        return;
      }
      if (entry.type === "radio" && !entry.checked) return;
      if (F.displayOf(entry) === F.displayOfElement(el)) return;
      pairs.push([el, entry]);
    });
    const { applied, undoAll } = writeAll(pairs);
    reportLoaded(pairs.map(([el]) => el));
    if (applied) {
      const what = auto ? "保存したフィールドを" : "";
      UI.showToast(`${what}${applied}項目を読み込みました`, { onUndo: undoAll });
    }
    return applied;
  }

  function reportLoaded(els) {
    const before = loadedCount;
    els.forEach((el) => {
      if (loadedEls.has(el)) return;
      loadedEls.add(el);
      loadedCount++;
    });
    if (loadedCount !== before) send({ type: "FIELDS_LOADED", count: loadedCount });
  }

  async function loadFieldSetManually(onlyEmpty) {
    await fetchFieldSet();
    if (!fieldSet) {
      if (IS_TOP) UI.showToast("このサイトに保存したフィールドはありません");
      return;
    }
    const applied = loadFieldSet({ onlyEmpty });
    if (!applied && IS_TOP) UI.showToast("読み込める項目がありませんでした");
  }

  async function clearFieldSet() {
    const res = await send({ type: "CLEAR_FIELD_SET", origin: location.origin });
    fieldSet = null;
    stopAutoloadObserver();
    if (IS_TOP) UI.showToast(res && res.ok ? "このサイトの保存したフィールドを消去しました" : "消去できませんでした");
  }

  function scheduleAutoload() {
    clearTimeout(autoloadTimer);
    autoloadTimer = setTimeout(() => loadFieldSet({ auto: true }), AUTOLOAD_DEBOUNCE_MS);
  }

  function addsField(node) {
    return node.nodeType === Node.ELEMENT_NODE && (node.matches(F.FIELD_SELECTOR) || node.querySelector(F.FIELD_SELECTOR));
  }

  function startAutoloadObserver() {
    if (!settings.autoload || !fieldSet || observer) return;
    observer = new MutationObserver((mutations) => {
      if (mutations.some((m) => Array.from(m.addedNodes).some(addsField))) scheduleAutoload();
    });
    observer.observe(document.documentElement, { childList: true, subtree: true });
  }

  function stopAutoloadObserver() {
    observer?.disconnect();
    observer = null;
    clearTimeout(autoloadTimer);
  }

  async function initAutoload() {
    if (!settings.autoload) return;
    if (!(await fetchFieldSet())) return;
    loadFieldSet({ auto: true });
    startAutoloadObserver();
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    switch (msg && msg.type) {
      case "FIELD_SET_SAVE":
        saveFieldSet();
        sendResponse({ ok: true });
        return false;
      case "FIELD_SET_LOAD":
        loadFieldSetManually(!!msg.onlyEmpty);
        sendResponse({ ok: true });
        return false;
      case "FIELD_SET_CLEAR":
        clearFieldSet();
        sendResponse({ ok: true });
        return false;
      default:
        return false;
    }
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local" || !changes[SETTINGS_KEY]) return;
    settings = { ...globalThis.FORM_REWIND_DEFAULTS, ...changes[SETTINGS_KEY].newValue };
    if (!settings.autoload) stopAutoloadObserver();
  });

  (async () => {
    try {
      const stored = await chrome.storage.local.get(SETTINGS_KEY);
      settings = { ...globalThis.FORM_REWIND_DEFAULTS, ...stored[SETTINGS_KEY] };
    } catch {
      return;
    }
    await initAutoload();
  })();
})();
