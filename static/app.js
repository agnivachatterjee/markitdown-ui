(() => {
  "use strict";

  const API_HEADERS = { "X-MarkItDown-UI": "1" };

  const state = {
    items: [],
    activeId: null,
    viewMode: "split",
    wrap: true,
    nextId: 1,
    findMatches: [],
    findIndex: -1,
    maxUploadBytes: 50 * 1024 * 1024,
  };

  const els = {
    versionPill: document.getElementById("versionPill"),
    themeBtn: document.getElementById("themeBtn"),
    optionsBtn: document.getElementById("optionsBtn"),
    optionsPopover: document.getElementById("optionsPopover"),
    optKeepDataUris: document.getElementById("optKeepDataUris"),
    optEnablePlugins: document.getElementById("optEnablePlugins"),
    popoverMeta: document.getElementById("popoverMeta"),

    tabBtns: Array.from(document.querySelectorAll(".tab-btn")),
    tabPanels: {
      files: document.getElementById("panel-files"),
      paste: document.getElementById("panel-paste"),
      youtube: document.getElementById("panel-youtube"),
    },
    extHintWrap: document.getElementById("extHintWrap"),
    extHint: document.getElementById("extHint"),

    dropzone: document.getElementById("dropzone"),
    fileInput: document.getElementById("fileInput"),

    pasteFormat: document.getElementById("pasteFormat"),
    pasteFilename: document.getElementById("pasteFilename"),
    pasteInput: document.getElementById("pasteInput"),
    convertPasteBtn: document.getElementById("convertPasteBtn"),

    youtubeInput: document.getElementById("youtubeInput"),
    convertYoutubeBtn: document.getElementById("convertYoutubeBtn"),

    queueCount: document.getElementById("queueCount"),
    queueList: document.getElementById("queueList"),
    downloadZipBtn: document.getElementById("downloadZipBtn"),
    clearAllBtn: document.getElementById("clearAllBtn"),

    outputEmpty: document.getElementById("outputEmpty"),
    outputActive: document.getElementById("outputActive"),
    activeFilename: document.getElementById("activeFilename"),
    activeTitleChip: document.getElementById("activeTitleChip"),
    segBtns: Array.from(document.querySelectorAll(".seg-btn")),
    wrapBtn: document.getElementById("wrapBtn"),
    copyBtn: document.getElementById("copyBtn"),
    downloadBtn: document.getElementById("downloadBtn"),

    statChars: document.getElementById("statChars"),
    statWords: document.getElementById("statWords"),
    statLines: document.getElementById("statLines"),
    statTokens: document.getElementById("statTokens"),
    statTime: document.getElementById("statTime"),

    findInput: document.getElementById("findInput"),
    findCount: document.getElementById("findCount"),
    findPrevBtn: document.getElementById("findPrevBtn"),
    findNextBtn: document.getElementById("findNextBtn"),

    errorBanner: document.getElementById("errorBanner"),
    errorMessage: document.getElementById("errorMessage"),
    loadingBanner: document.getElementById("loadingBanner"),

    viewer: document.getElementById("viewer"),
    rawOutput: document.getElementById("rawOutput"),
    previewOutput: document.getElementById("previewOutput"),

    footerServer: document.getElementById("footerServer"),
    footerConverters: document.getElementById("footerConverters"),
    toastStack: document.getElementById("toastStack"),
  };

  /* -------------------- Utilities -------------------- */

  function formatBytes(bytes) {
    if (!Number.isFinite(bytes) || bytes < 0) return "—";
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  }

  function formatNum(n) {
    return Number(n || 0).toLocaleString();
  }

  function showToast(message, isError = false) {
    const el = document.createElement("div");
    el.className = isError ? "toast toast-error" : "toast";
    el.textContent = message;
    els.toastStack.appendChild(el);
    window.setTimeout(() => el.remove(), 3200);
  }

  function getOptions() {
    return {
      keepDataUris: els.optKeepDataUris.checked,
      enablePlugins: els.optEnablePlugins.checked,
    };
  }

  function persistPreferences() {
    try {
      localStorage.setItem("md_ui_keep_data_uris", String(els.optKeepDataUris.checked));
      localStorage.setItem("md_ui_enable_plugins", String(els.optEnablePlugins.checked));
      localStorage.setItem("md_ui_view_mode", state.viewMode);
      localStorage.setItem("md_ui_wrap", String(state.wrap));
    } catch {
      // Ignore storage failures.
    }
  }

  function loadPreferences() {
    try {
      const savedTheme = localStorage.getItem("md_ui_theme");
      if (savedTheme === "dark" || savedTheme === "light") {
        document.documentElement.setAttribute("data-theme", savedTheme);
      } else if (window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches) {
        document.documentElement.setAttribute("data-theme", "dark");
      }
      if (localStorage.getItem("md_ui_keep_data_uris") === "true") {
        els.optKeepDataUris.checked = true;
      }
      if (localStorage.getItem("md_ui_enable_plugins") === "true") {
        els.optEnablePlugins.checked = true;
      }
      const vm = localStorage.getItem("md_ui_view_mode");
      if (vm === "raw" || vm === "split" || vm === "preview") {
        state.viewMode = vm;
      }
      const wrap = localStorage.getItem("md_ui_wrap");
      if (wrap === "false") {
        state.wrap = false;
      }
    } catch {
      // Ignore storage failures.
    }
    applyViewMode();
    applyWrap();
  }

  function copyText(text, successMsg = "Copied Markdown to clipboard") {
    if (!text) return;
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(
        () => showToast(successMsg),
        () => fallbackCopy(text, successMsg)
      );
    } else {
      fallbackCopy(text, successMsg);
    }
  }

  function fallbackCopy(text, successMsg) {
    const temp = document.createElement("textarea");
    temp.value = text;
    temp.setAttribute("readonly", "");
    temp.style.position = "fixed";
    temp.style.left = "-9999px";
    document.body.appendChild(temp);
    temp.select();
    try {
      document.execCommand("copy");
      showToast(successMsg);
    } catch {
      showToast("Copy failed — please select text manually.", true);
    } finally {
      temp.remove();
    }
  }

  /* -------------------- Safe DOM Markdown Renderer -------------------- */
  // Strictly uses createElement/textContent with URL protocol allowlisting.
  // Zero innerHTML assignment of untrusted content.

  function isSafeHref(rawUrl) {
    if (!rawUrl) return false;
    const trimmed = rawUrl.trim();
    if (trimmed.startsWith("#")) return true;
    try {
      const parsed = new URL(trimmed, window.location.origin);
      return parsed.protocol === "http:" || parsed.protocol === "https:" || parsed.protocol === "mailto:";
    } catch {
      return false;
    }
  }

  function appendInlineNodes(parent, text) {
    // Handles inline code, links, bold+italic, bold, italic, strikethrough.
    const tokenRe = /(`[^`]+`)|(\[([^\]]+)\]\(([^)\s]+)\))|(\*\*\*([^*]+)\*\*\*)|(\*\*([^*]+)\*\*)|(__([^_]+)__)|(\*([^*]+)\*)|(_([^_]+)_)|(~~([^~]+)~~)/g;
    let last = 0;
    let match;
    while ((match = tokenRe.exec(text)) !== null) {
      if (match.index > last) {
        parent.appendChild(document.createTextNode(text.slice(last, match.index)));
      }
      if (match[1]) {
        const code = document.createElement("code");
        code.textContent = match[1].slice(1, -1);
        parent.appendChild(code);
      } else if (match[2]) {
        const label = match[3];
        const href = match[4];
        if (isSafeHref(href)) {
          const a = document.createElement("a");
          a.href = href;
          a.target = "_blank";
          a.rel = "noopener noreferrer";
          a.textContent = label;
          parent.appendChild(a);
        } else {
          parent.appendChild(document.createTextNode(label));
        }
      } else if (match[5]) {
        const strong = document.createElement("strong");
        const em = document.createElement("em");
        em.textContent = match[6];
        strong.appendChild(em);
        parent.appendChild(strong);
      } else if (match[7] || match[9]) {
        const strong = document.createElement("strong");
        strong.textContent = match[8] || match[10];
        parent.appendChild(strong);
      } else if (match[11] || match[13]) {
        const em = document.createElement("em");
        em.textContent = match[12] || match[14];
        parent.appendChild(em);
      } else if (match[15]) {
        const del = document.createElement("del");
        del.textContent = match[16];
        parent.appendChild(del);
      }
      last = tokenRe.lastIndex;
    }
    if (last < text.length) {
      parent.appendChild(document.createTextNode(text.slice(last)));
    }
  }

  function splitTableRow(line) {
    let s = line.trim();
    if (s.startsWith("|")) s = s.slice(1);
    if (s.endsWith("|")) s = s.slice(0, -1);
    return s.split("|").map((cell) => cell.trim());
  }

  function isTableSeparator(line) {
    const cells = splitTableRow(line);
    return cells.length > 0 && cells.every((c) => /^:?-{3,}:?$/.test(c));
  }

  function renderMarkdownSafe(container, markdown) {
    container.replaceChildren();
    if (!markdown || !markdown.trim()) {
      const empty = document.createElement("p");
      empty.textContent = "(Empty output)";
      empty.style.color = "var(--text-faint)";
      container.appendChild(empty);
      return;
    }

    const lines = markdown.replace(/\r\n/g, "\n").split("\n");
    let i = 0;

    while (i < lines.length) {
      const line = lines[i];

      // Blank line
      if (!line.trim()) {
        i++;
        continue;
      }

      // Fenced code block
      const fenceMatch = line.match(/^(`{3,}|~{3,})(.*)$/);
      if (fenceMatch) {
        const fence = fenceMatch[1];
        const lang = (fenceMatch[2] || "").trim() || "text";
        const codeLines = [];
        i++;
        while (i < lines.length && !lines[i].startsWith(fence)) {
          codeLines.push(lines[i]);
          i++;
        }
        i++; // skip closing fence
        const codeText = codeLines.join("\n");
        const wrapper = document.createElement("div");
        wrapper.className = "md-code-block";

        const head = document.createElement("div");
        head.className = "md-code-head";
        const langSpan = document.createElement("span");
        langSpan.textContent = lang;
        const copyBtn = document.createElement("button");
        copyBtn.type = "button";
        copyBtn.className = "md-code-copy";
        copyBtn.textContent = "Copy";
        copyBtn.addEventListener("click", () => copyText(codeText, "Copied code block"));
        head.append(langSpan, copyBtn);

        const pre = document.createElement("pre");
        const code = document.createElement("code");
        code.textContent = codeText;
        pre.appendChild(code);

        wrapper.append(head, pre);
        container.appendChild(wrapper);
        continue;
      }

      // Heading
      const headingMatch = line.match(/^(#{1,6})\s+(.*)$/);
      if (headingMatch) {
        const level = headingMatch[1].length;
        const h = document.createElement(`h${level}`);
        appendInlineNodes(h, headingMatch[2].replace(/\s+#+$/, ""));
        container.appendChild(h);
        i++;
        continue;
      }

      // Horizontal rule
      if (/^(\*{3,}|-{3,}|_{3,})\s*$/.test(line.trim())) {
        container.appendChild(document.createElement("hr"));
        i++;
        continue;
      }

      // GFM Table
      if (line.includes("|") && i + 1 < lines.length && isTableSeparator(lines[i + 1])) {
        const headerCells = splitTableRow(line);
        const table = document.createElement("table");
        const thead = document.createElement("thead");
        const headTr = document.createElement("tr");
        for (const cellText of headerCells) {
          const th = document.createElement("th");
          appendInlineNodes(th, cellText);
          headTr.appendChild(th);
        }
        thead.appendChild(headTr);
        table.appendChild(thead);

        const tbody = document.createElement("tbody");
        i += 2;
        while (i < lines.length && lines[i].trim() && lines[i].includes("|")) {
          const rowCells = splitTableRow(lines[i]);
          const tr = document.createElement("tr");
          for (let c = 0; c < Math.max(headerCells.length, rowCells.length); c++) {
            const td = document.createElement("td");
            appendInlineNodes(td, rowCells[c] || "");
            tr.appendChild(td);
          }
          tbody.appendChild(tr);
          i++;
        }
        table.appendChild(tbody);
        container.appendChild(table);
        continue;
      }

      // Blockquote
      if (/^>\s?/.test(line)) {
        const quoteLines = [];
        while (i < lines.length && /^>\s?/.test(lines[i])) {
          quoteLines.push(lines[i].replace(/^>\s?/, ""));
          i++;
        }
        const bq = document.createElement("blockquote");
        renderMarkdownSafe(bq, quoteLines.join("\n"));
        container.appendChild(bq);
        continue;
      }

      // Unordered list (including task list)
      if (/^\s*[-*+]\s+/.test(line)) {
        const ul = document.createElement("ul");
        while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) {
          const rawItem = lines[i].replace(/^\s*[-*+]\s+/, "");
          const li = document.createElement("li");
          const taskMatch = rawItem.match(/^\[([ xX])\]\s+(.*)$/);
          if (taskMatch) {
            li.className = "md-task-item";
            const cb = document.createElement("input");
            cb.type = "checkbox";
            cb.disabled = true;
            cb.checked = taskMatch[1].toLowerCase() === "x";
            li.appendChild(cb);
            appendInlineNodes(li, taskMatch[2]);
          } else {
            appendInlineNodes(li, rawItem);
          }
          ul.appendChild(li);
          i++;
        }
        container.appendChild(ul);
        continue;
      }

      // Ordered list
      if (/^\s*\d+[.)]\s+/.test(line)) {
        const ol = document.createElement("ol");
        while (i < lines.length && /^\s*\d+[.)]\s+/.test(lines[i])) {
          const rawItem = lines[i].replace(/^\s*\d+[.)]\s+/, "");
          const li = document.createElement("li");
          appendInlineNodes(li, rawItem);
          ol.appendChild(li);
          i++;
        }
        container.appendChild(ol);
        continue;
      }

      // Paragraph
      const paraLines = [];
      while (
        i < lines.length &&
        lines[i].trim() &&
        !/^(#{1,6}\s|`{3,}|~{3,}|>\s?|[-*+]\s|\d+[.)]\s|(\*{3,}|-{3,}|_{3,})\s*$)/.test(lines[i]) &&
        !(lines[i].includes("|") && i + 1 < lines.length && isTableSeparator(lines[i + 1]))
      ) {
        paraLines.push(lines[i]);
        i++;
      }
      if (paraLines.length > 0) {
        const p = document.createElement("p");
        paraLines.forEach((pLine, idx) => {
          if (idx > 0) p.appendChild(document.createElement("br"));
          appendInlineNodes(p, pLine);
        });
        container.appendChild(p);
      } else {
        // Safety fallback to prevent infinite loops on unusual syntax.
        const p = document.createElement("p");
        appendInlineNodes(p, line);
        container.appendChild(p);
        i++;
      }
    }
  }

  /* -------------------- State & Rendering -------------------- */

  function getActiveItem() {
    return state.items.find((it) => it.id === state.activeId) || null;
  }

  function applyViewMode() {
    els.viewer.className = `viewer view-${state.viewMode}`;
    for (const btn of els.segBtns) {
      btn.classList.toggle("active", btn.dataset.view === state.viewMode);
    }
  }

  function applyWrap() {
    els.rawOutput.classList.toggle("wrap-on", state.wrap);
    els.wrapBtn.classList.toggle("active", state.wrap);
  }

  function renderQueue() {
    els.queueCount.textContent = String(state.items.length);
    const doneItems = state.items.filter((it) => it.status === "done");
    els.clearAllBtn.classList.toggle("hidden", state.items.length === 0);
    els.downloadZipBtn.classList.toggle("hidden", doneItems.length < 2);

    els.queueList.replaceChildren();
    if (state.items.length === 0) {
      const empty = document.createElement("div");
      empty.className = "queue-empty";
      const p = document.createElement("p");
      p.textContent = "No files yet.";
      const span = document.createElement("span");
      span.textContent = "Uploaded documents and results will appear here.";
      empty.append(p, span);
      els.queueList.appendChild(empty);
      return;
    }

    for (const item of state.items) {
      const row = document.createElement("div");
      row.className = `queue-item${item.id === state.activeId ? " active" : ""}`;
      row.setAttribute("role", "button");
      row.tabIndex = 0;

      const dot = document.createElement("span");
      dot.className = `status-dot ${
        item.status === "done"
          ? "dot-done"
          : item.status === "error"
          ? "dot-error"
          : "dot-busy"
      }`;

      const body = document.createElement("div");
      body.className = "queue-item-body";
      const name = document.createElement("div");
      name.className = "queue-item-name";
      name.textContent = item.filename;
      name.title = item.filename;

      const meta = document.createElement("div");
      meta.className = "queue-item-meta";
      if (item.status === "converting") {
        meta.textContent = `Converting… · ${formatBytes(item.inputBytes)}`;
      } else if (item.status === "error") {
        meta.textContent = `Failed · ${formatBytes(item.inputBytes)}`;
      } else {
        meta.textContent = `${formatNum(item.stats.words)} words · ${formatBytes(item.inputBytes)}`;
      }
      body.append(name, meta);

      const rm = document.createElement("button");
      rm.type = "button";
      rm.className = "queue-remove";
      rm.title = "Remove";
      rm.setAttribute("aria-label", `Remove ${item.filename}`);
      rm.textContent = "×";
      rm.addEventListener("click", (ev) => {
        ev.stopPropagation();
        removeItem(item.id);
      });

      row.append(dot, body, rm);
      row.addEventListener("click", () => selectItem(item.id));
      row.addEventListener("keydown", (ev) => {
        if (ev.key === "Enter" || ev.key === " ") {
          ev.preventDefault();
          selectItem(item.id);
        }
      });

      els.queueList.appendChild(row);
    }
  }

  function renderOutput() {
    const item = getActiveItem();
    if (!item) {
      els.outputEmpty.classList.remove("hidden");
      els.outputActive.classList.add("hidden");
      return;
    }
    els.outputEmpty.classList.add("hidden");
    els.outputActive.classList.remove("hidden");

    els.activeFilename.textContent = item.filename;
    if (item.title && item.title.trim()) {
      els.activeTitleChip.textContent = item.title.trim();
      els.activeTitleChip.classList.remove("hidden");
    } else {
      els.activeTitleChip.classList.add("hidden");
    }

    const isDone = item.status === "done";
    const isErr = item.status === "error";
    const isBusy = item.status === "converting";

    els.loadingBanner.classList.toggle("hidden", !isBusy);
    els.errorBanner.classList.toggle("hidden", !isErr);
    els.viewer.classList.toggle("hidden", !isDone);
    els.copyBtn.disabled = !isDone;
    els.downloadBtn.disabled = !isDone;

    if (isErr) {
      els.errorMessage.textContent = item.error || "Unknown conversion error.";
    }

    if (isDone) {
      const s = item.stats;
      els.statChars.textContent = `${formatNum(s.chars)} chars`;
      els.statWords.textContent = `${formatNum(s.words)} words`;
      els.statLines.textContent = `${formatNum(s.lines)} lines`;
      els.statTokens.textContent = `~${formatNum(s.tokens)} tokens`;
      els.statTime.textContent = `${s.elapsedMs} ms`;
      els.rawOutput.value = item.markdown;
      renderMarkdownSafe(els.previewOutput, item.markdown);
      updateFindMatches(false);
    } else {
      els.statChars.textContent = "— chars";
      els.statWords.textContent = "— words";
      els.statLines.textContent = "— lines";
      els.statTokens.textContent = "— tokens";
      els.statTime.textContent = isBusy ? "…" : "failed";
      els.rawOutput.value = "";
      els.previewOutput.replaceChildren();
      state.findMatches = [];
      state.findIndex = -1;
      els.findCount.textContent = "";
    }
  }

  function selectItem(id) {
    state.activeId = id;
    renderQueue();
    renderOutput();
  }

  function removeItem(id) {
    const idx = state.items.findIndex((it) => it.id === id);
    if (idx === -1) return;
    state.items.splice(idx, 1);
    if (state.activeId === id) {
      const next = state.items[Math.min(idx, state.items.length - 1)];
      state.activeId = next ? next.id : null;
    }
    renderQueue();
    renderOutput();
  }

  function clearAll() {
    state.items = [];
    state.activeId = null;
    renderQueue();
    renderOutput();
    showToast("Cleared conversion list");
  }

  /* -------------------- Find in Raw Markdown -------------------- */

  function updateFindMatches(jumpToFirst = true) {
    const query = els.findInput.value;
    const text = els.rawOutput.value;
    state.findMatches = [];
    state.findIndex = -1;

    if (!query || !text) {
      els.findCount.textContent = "";
      return;
    }
    const lowerText = text.toLowerCase();
    const lowerQ = query.toLowerCase();
    let pos = 0;
    while (state.findMatches.length < 5000) {
      const found = lowerText.indexOf(lowerQ, pos);
      if (found === -1) break;
      state.findMatches.push({ start: found, end: found + query.length });
      pos = found + Math.max(1, query.length);
    }

    if (state.findMatches.length === 0) {
      els.findCount.textContent = "0/0";
      return;
    }
    if (jumpToFirst) {
      state.findIndex = 0;
      selectCurrentMatch();
    } else {
      els.findCount.textContent = `${state.findMatches.length}`;
    }
  }

  function selectCurrentMatch() {
    if (state.findMatches.length === 0) return;
    const match = state.findMatches[state.findIndex];
    els.findCount.textContent = `${state.findIndex + 1}/${state.findMatches.length}`;
    if (state.viewMode === "preview") {
      state.viewMode = "split";
      applyViewMode();
    }
    els.rawOutput.focus();
    els.rawOutput.setSelectionRange(match.start, match.end);
    // Scroll approximate line into view.
    const before = els.rawOutput.value.slice(0, match.start);
    const lineNum = before.split("\n").length;
    const lineHeight = 20.4;
    els.rawOutput.scrollTop = Math.max(0, (lineNum - 4) * lineHeight);
  }

  function stepMatch(delta) {
    if (state.findMatches.length === 0) {
      updateFindMatches(true);
      return;
    }
    state.findIndex =
      (state.findIndex + delta + state.findMatches.length) % state.findMatches.length;
    selectCurrentMatch();
  }

  /* -------------------- API Calls -------------------- */

  async function loadServerInfo() {
    try {
      const resp = await fetch("/api/info", { cache: "no-store" });
      if (!resp.ok) throw new Error("Failed to read server info");
      const data = await resp.json();
      els.versionPill.textContent = `v${data.version}`;
      if (data.maxUploadBytes) {
        state.maxUploadBytes = data.maxUploadBytes;
        els.popoverMeta.textContent = `Max upload: ${Math.round(
          data.maxUploadBytes / (1024 * 1024)
        )} MB per file.`;
      }
      els.footerServer.textContent = `Local server · http://${data.host}:${data.port} · Python ${data.pythonVersion} · MarkItDown ${data.version}`;
      if (Array.isArray(data.converters)) {
        els.footerConverters.textContent = `${data.converters.length} built-in converters ready`;
      }
    } catch {
      els.footerServer.textContent = "Disconnected from local server — restart start_ui.bat";
    }
  }

  function enqueueItem(filename, inputBytes) {
    const item = {
      id: state.nextId++,
      filename,
      suggestedName: `${filename.replace(/\.[^.]+$/, "") || "document"}.md`,
      title: null,
      status: "converting",
      inputBytes,
      markdown: "",
      stats: null,
      error: null,
    };
    state.items.unshift(item);
    state.activeId = item.id;
    renderQueue();
    renderOutput();
    return item;
  }

  function finalizeSuccess(item, data) {
    item.filename = data.filename || item.filename;
    item.suggestedName = data.suggestedName || item.suggestedName;
    item.title = data.title || null;
    item.markdown = data.markdown || "";
    item.stats = data.stats;
    item.status = "done";
    renderQueue();
    if (state.activeId === item.id) renderOutput();
  }

  function finalizeError(item, message) {
    item.status = "error";
    item.error = message || "Conversion failed.";
    renderQueue();
    if (state.activeId === item.id) renderOutput();
    showToast(`${item.filename}: ${item.error}`, true);
  }

  async function convertFile(file) {
    const item = enqueueItem(file.name, file.size);
    if (file.size > state.maxUploadBytes) {
      finalizeError(
        item,
        `File exceeds the ${Math.round(state.maxUploadBytes / (1024 * 1024))} MB limit.`
      );
      return;
    }

    const opts = getOptions();
    const extHint = els.extHint.value;
    const headers = {
      ...API_HEADERS,
      "Content-Type": "application/octet-stream",
      "X-Filename": encodeURIComponent(file.name),
      "X-Keep-Data-Uris": String(opts.keepDataUris),
      "X-Enable-Plugins": String(opts.enablePlugins),
    };
    if (extHint && extHint !== "auto") headers["X-Extension"] = extHint;
    if (file.type) headers["X-Mimetype"] = file.type;

    try {
      const resp = await fetch("/api/convert", {
        method: "POST",
        headers,
        body: file,
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok || !data.ok) {
        finalizeError(item, data.error || `HTTP ${resp.status}`);
        return;
      }
      finalizeSuccess(item, data);
    } catch {
      finalizeError(item, "Could not reach the local server.");
    }
  }

  async function handleFiles(fileList) {
    const files = Array.from(fileList || []);
    if (files.length === 0) return;
    for (const file of files) {
      // Convert sequentially so progress updates cleanly without spiking CPU/RAM.
      await convertFile(file);
    }
  }

  async function handleConvertPaste() {
    const content = els.pasteInput.value;
    if (!content.trim()) {
      showToast("Paste some content first.", true);
      els.pasteInput.focus();
      return;
    }
    const extension = els.pasteFormat.value || ".html";
    const filenameRaw = els.pasteFilename.value.trim() || `pasted${extension}`;
    const bytes = new TextEncoder().encode(content).length;
    const item = enqueueItem(filenameRaw, bytes);
    const opts = getOptions();

    els.convertPasteBtn.disabled = true;
    try {
      const resp = await fetch("/api/convert-text", {
        method: "POST",
        headers: { ...API_HEADERS, "Content-Type": "application/json" },
        body: JSON.stringify({
          content,
          extension,
          filename: filenameRaw,
          keepDataUris: opts.keepDataUris,
          enablePlugins: opts.enablePlugins,
        }),
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok || !data.ok) {
        finalizeError(item, data.error || `HTTP ${resp.status}`);
        return;
      }
      finalizeSuccess(item, data);
      showToast("Converted pasted content");
    } catch {
      finalizeError(item, "Could not reach the local server.");
    } finally {
      els.convertPasteBtn.disabled = false;
    }
  }

  async function handleConvertYoutube() {
    const url = els.youtubeInput.value.trim();
    if (!url) {
      showToast("Enter a YouTube video URL.", true);
      els.youtubeInput.focus();
      return;
    }
    const item = enqueueItem(url, 0);
    const opts = getOptions();

    els.convertYoutubeBtn.disabled = true;
    try {
      const resp = await fetch("/api/convert-youtube", {
        method: "POST",
        headers: { ...API_HEADERS, "Content-Type": "application/json" },
        body: JSON.stringify({ url, enablePlugins: opts.enablePlugins }),
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok || !data.ok) {
        finalizeError(item, data.error || `HTTP ${resp.status}`);
        return;
      }
      finalizeSuccess(item, data);
      showToast("Fetched YouTube transcript");
    } catch {
      finalizeError(item, "Could not reach the local server.");
    } finally {
      els.convertYoutubeBtn.disabled = false;
    }
  }

  function downloadActiveMarkdown() {
    const item = getActiveItem();
    if (!item || item.status !== "done") return;
    const blob = new Blob([item.markdown], { type: "text/markdown;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = item.suggestedName || "document.md";
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    showToast(`Downloaded ${a.download}`);
  }

  async function downloadAllZip() {
    const doneItems = state.items.filter((it) => it.status === "done");
    if (doneItems.length === 0) return;
    els.downloadZipBtn.disabled = true;
    try {
      const resp = await fetch("/api/download-zip", {
        method: "POST",
        headers: { ...API_HEADERS, "Content-Type": "application/json" },
        body: JSON.stringify({
          items: doneItems.map((it) => ({
            filename: it.suggestedName || it.filename,
            markdown: it.markdown,
          })),
        }),
      });
      if (!resp.ok) {
        const err = await resp.json().catch(() => ({}));
        showToast(err.error || "ZIP export failed.", true);
        return;
      }
      const blob = await resp.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = "markitdown-export.zip";
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      showToast(`Downloaded ${doneItems.length} files as ZIP`);
    } catch {
      showToast("ZIP export failed.", true);
    } finally {
      els.downloadZipBtn.disabled = false;
    }
  }

  /* -------------------- Wire Events -------------------- */

  els.themeBtn.addEventListener("click", () => {
    const next = document.documentElement.getAttribute("data-theme") === "dark" ? "light" : "dark";
    document.documentElement.setAttribute("data-theme", next);
    try {
      localStorage.setItem("md_ui_theme", next);
    } catch {
      // ignore
    }
  });

  els.optionsBtn.addEventListener("click", (ev) => {
    ev.stopPropagation();
    const isHidden = els.optionsPopover.classList.toggle("hidden");
    els.optionsBtn.setAttribute("aria-expanded", String(!isHidden));
  });

  els.optionsPopover.addEventListener("click", (ev) => ev.stopPropagation());
  document.addEventListener("click", () => {
    els.optionsPopover.classList.add("hidden");
    els.optionsBtn.setAttribute("aria-expanded", "false");
  });
  document.addEventListener("keydown", (ev) => {
    if (ev.key === "Escape") {
      els.optionsPopover.classList.add("hidden");
      els.optionsBtn.setAttribute("aria-expanded", "false");
    }
  });

  els.optKeepDataUris.addEventListener("change", persistPreferences);
  els.optEnablePlugins.addEventListener("change", persistPreferences);

  for (const btn of els.tabBtns) {
    btn.addEventListener("click", () => {
      const target = btn.dataset.tab;
      for (const b of els.tabBtns) {
        const active = b === btn;
        b.classList.toggle("active", active);
        b.setAttribute("aria-selected", String(active));
      }
      for (const [key, panel] of Object.entries(els.tabPanels)) {
        panel.classList.toggle("active", key === target);
      }
      els.extHintWrap.classList.toggle("hidden", target !== "files");
    });
  }

  // Dropzone events
  els.dropzone.addEventListener("click", () => els.fileInput.click());
  els.dropzone.addEventListener("keydown", (ev) => {
    if (ev.key === "Enter" || ev.key === " ") {
      ev.preventDefault();
      els.fileInput.click();
    }
  });
  els.fileInput.addEventListener("change", () => {
    handleFiles(els.fileInput.files);
    els.fileInput.value = "";
  });

  // Prevent browser from opening dropped files outside the dropzone.
  window.addEventListener("dragover", (ev) => ev.preventDefault());
  window.addEventListener("drop", (ev) => ev.preventDefault());

  els.dropzone.addEventListener("dragenter", (ev) => {
    ev.preventDefault();
    els.dropzone.classList.add("dragover");
  });
  els.dropzone.addEventListener("dragover", (ev) => {
    ev.preventDefault();
    els.dropzone.classList.add("dragover");
  });
  els.dropzone.addEventListener("dragleave", (ev) => {
    if (!els.dropzone.contains(ev.relatedTarget)) {
      els.dropzone.classList.remove("dragover");
    }
  });
  els.dropzone.addEventListener("drop", (ev) => {
    ev.preventDefault();
    els.dropzone.classList.remove("dragover");
    if (ev.dataTransfer && ev.dataTransfer.files) {
      handleFiles(ev.dataTransfer.files);
    }
  });

  els.convertPasteBtn.addEventListener("click", handleConvertPaste);
  els.convertYoutubeBtn.addEventListener("click", handleConvertYoutube);
  els.youtubeInput.addEventListener("keydown", (ev) => {
    if (ev.key === "Enter") handleConvertYoutube();
  });

  for (const btn of els.segBtns) {
    btn.addEventListener("click", () => {
      state.viewMode = btn.dataset.view;
      applyViewMode();
      persistPreferences();
    });
  }

  els.wrapBtn.addEventListener("click", () => {
    state.wrap = !state.wrap;
    applyWrap();
    persistPreferences();
  });

  els.copyBtn.addEventListener("click", () => {
    const item = getActiveItem();
    if (item && item.status === "done") copyText(item.markdown);
  });
  els.downloadBtn.addEventListener("click", downloadActiveMarkdown);
  els.downloadZipBtn.addEventListener("click", downloadAllZip);
  els.clearAllBtn.addEventListener("click", clearAll);

  els.findInput.addEventListener("input", () => updateFindMatches(true));
  els.findInput.addEventListener("keydown", (ev) => {
    if (ev.key === "Enter") {
      ev.preventDefault();
      stepMatch(ev.shiftKey ? -1 : 1);
    }
  });
  els.findNextBtn.addEventListener("click", () => stepMatch(1));
  els.findPrevBtn.addEventListener("click", () => stepMatch(-1));

  /* -------------------- Init -------------------- */
  loadPreferences();
  renderQueue();
  renderOutput();
  loadServerInfo();
})();
