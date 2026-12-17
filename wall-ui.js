// Waldspiel Winti's community wall. User messages are always rendered as text.
(() => {
  "use strict";
  const api = "/api/wall";
  const tones = ["mint", "sunny", "peach", "sky", "lilac", "cream"];
  const fonts = ["hand", "marker", "serif"];
  const status = document.getElementById("wall-status");
  const memory = new Map();
  function read(key) {
    try { return localStorage.getItem("waldspiel-wall:" + key); }
    catch { return memory.get(key) || null; }
  }
  function remember(key, value) {
    memory.set(key, value);
    try { localStorage.setItem("waldspiel-wall:" + key, value); } catch { /* Private browsing */ }
  }
  function showError(element, message) {
    element.textContent = message;
    element.hidden = false;
  }
  async function send(fields) {
    const result = await fetch(api, {
      method: "POST", headers: { Accept: "application/json" },
      body: fields, redirect: "error", cache: "no-store",
    });
    const data = await result.json();
    if (!result.ok) throw new Error(data.message || "Das hat leider nicht geklappt.");
    return data;
  }
  const entryForm = document.getElementById("wall-form");
  if (entryForm) {
    const error = document.getElementById("wall-error");
    const submit = entryForm.querySelector('[type="submit"]');
    const preview = document.getElementById("wall-entry-preview");
    const previewText = document.getElementById("wall-entry-preview-text");
    function refreshPreview() {
      const values = new FormData(entryForm);
      const tone = values.get("style");
      const font = values.get("font");
      preview.className = "wall-note-preview wall-tone-" + (tones.includes(tone) ? tone : "mint") +
        " wall-letter-" + (fonts.includes(font) ? font : "hand");
      previewText.textContent = (entryForm.elements.message.value || "").trim() ||
        "Ich freue mich auf die Chügelibahn!";
    }
    const anonymousBox = document.getElementById("wall-anonymous");
    const publishBox = document.getElementById("wall-publish");
    const publishLabel = document.getElementById("wall-publish-label");
    const nameInput = entryForm.elements.namedItem("name");
    function refreshConsent() {
      const anonymous = anonymousBox.checked;
      publishLabel.textContent = anonymous ? publishLabel.dataset.anonymous : publishLabel.dataset.named;
      nameInput.disabled = anonymous;
      publishBox.setCustomValidity(publishBox.checked ? "" :
        "Bitte bestätige, dass deine Botschaft " + (anonymous ? "anonym " : "") + "auf der Pinnwand erscheinen darf.");
    }
    entryForm.addEventListener("input", refreshPreview);
    entryForm.addEventListener("change", () => { refreshConsent(); refreshPreview(); });
    refreshConsent();
    refreshPreview();
    entryForm.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (!entryForm.reportValidity()) return;
      submit.disabled = true;
      error.hidden = true;
      try {
        const values = new URLSearchParams(new FormData(entryForm));
        values.append("action", "create");
        const data = await send(values);
        if (!data.id || !data.editToken) throw new Error("Deine Botschaft konnte nicht bestätigt werden.");
        remember("edit:" + data.id, data.editToken);
        // Fragment never reaches the server. Save this private link if you want to edit from another device.
        location.assign("pinnwand.html?neu=" + encodeURIComponent(data.id) +
          "#edit=" + data.id + "." + data.editToken);
      } catch (errorMessage) {
        showError(error, errorMessage.message || "Bitte versuche es nochmals.");
        submit.disabled = false;
      }
    });
  }

  const grid = document.getElementById("wall-messages");
  if (!grid) return;
  const sentinel = document.getElementById("wall-sentinel");
  let hasMore = false;
  const empty = document.getElementById("wall-empty");
  const dialog = document.getElementById("wall-edit-dialog");
  const editForm = document.getElementById("wall-edit-form");
  const editError = document.getElementById("wall-edit-error");
  const newId = new URLSearchParams(location.search).get("neu");
  const editFragment = /^#edit=([0-9a-f-]{36})\.([0-9a-f]{64})$/i.exec(location.hash);
  if (editFragment) remember("edit:" + editFragment[1], editFragment[2]);
  let page = 0, editing = null, loading = false;
  const visitor = (() => {
    let value = read("visitor");
    if (!value && crypto.randomUUID) { value = crypto.randomUUID(); remember("visitor", value); }
    return value;
  })();
  function displayDate(date) {
    const parsed = new Date(date);
    return Number.isNaN(parsed.getTime()) ? "" :
      new Intl.DateTimeFormat("de-CH", { day: "numeric", month: "short", year: "numeric" }).format(parsed);
  }
  function element(tag, className, value) {
    const item = document.createElement(tag);
    item.className = className;
    if (value !== undefined) item.textContent = value;
    return item;
  }
  function editMessage(note) {
    const token = read("edit:" + note.id);
    if (!token) return;
    editing = { id: note.id, token };
    editForm.elements.namedItem("name").value = note.name === "Anonym" ? "" : note.name;
    editForm.elements.namedItem("message").value = note.message;
    editForm.elements.namedItem("anonymous").checked = note.name === "Anonym";
    editForm.elements.namedItem("style").value = tones.includes(note.noteStyle) ? note.noteStyle : "mint";
    editForm.elements.namedItem("font").value = fonts.includes(note.fontStyle) ? note.fontStyle : "hand";
    editError.hidden = true;
    dialog.showModal();
  }
  function noteCard(note, index) {
    const tone = tones.includes(note.noteStyle) ? note.noteStyle : tones[index % tones.length];
    const font = fonts.includes(note.fontStyle) ? note.fontStyle : fonts[index % fonts.length];
    const card = element("article", "wall-note wall-tone-" + tone + " wall-letter-" + font);
    if (note.id === newId) card.classList.add("wall-note-new");
    const noteText = element("p", "wall-note-text", note.message);
    const meta = element("div", "wall-note-meta");
    const byline = element("span", "wall-note-byline", "– " + note.name);
    const date = element("span", "wall-note-date", displayDate(note.createdAt));
    meta.append(byline, date);
    const controls = element("div", "wall-note-controls");
    const heart = element("button", "wall-heart");
    heart.type = "button";
    const liked = read("liked:" + note.id) === "yes";
    heart.setAttribute("aria-pressed", String(liked));
    heart.setAttribute("aria-label", liked ? "Herz entfernen" : "Herz für diese Botschaft geben");
    const heartIcon = element("span", "wall-heart-icon", liked ? "♥" : "♡");
    heartIcon.setAttribute("aria-hidden", "true");
    const heartCount = element("span", "wall-heart-count", String(Number(note.hearts) || 0));
    heart.append(heartIcon, heartCount);
    if (!visitor) {
      heart.disabled = true;
      heart.title = "Herz-Reaktionen brauchen eine sichere Browser-Verbindung.";
    } else {
      heart.addEventListener("click", async () => {
        const wasLiked = heart.getAttribute("aria-pressed") === "true";
        heart.disabled = true;
        try {
          const values = new URLSearchParams({
            action: wasLiked ? "unheart" : "heart", id: note.id, voter: visitor,
          });
          const result = await send(values);
          remember("liked:" + note.id, wasLiked ? "no" : "yes");
          heart.setAttribute("aria-pressed", String(!wasLiked));
          heart.setAttribute("aria-label", wasLiked ? "Herz für diese Botschaft geben" : "Herz entfernen");
          heartIcon.textContent = wasLiked ? "♡" : "♥";
          heartCount.textContent = String(result.hearts);
        } catch (error) {
          if (status) status.textContent = error.message || "Die Herz-Reaktion hat nicht geklappt.";
        } finally { heart.disabled = false; }
      });
    }
    controls.append(heart);
    if (read("edit:" + note.id)) {
      const editButton = element("button", "wall-note-edit", "✎ Bearbeiten");
      editButton.type = "button";
      editButton.setAttribute("aria-label", "Deine Botschaft bearbeiten");
      editButton.addEventListener("click", () => editMessage(note));
      controls.append(editButton);
    }
    card.append(noteText, meta, controls);
    return card;
  }
  // Compact, varied card heights in natural reading order, even on mobile.
  function layoutNotes() {
    const style = getComputedStyle(grid);
    const row = parseFloat(style.gridAutoRows) || 8;
    const gap = parseFloat(style.rowGap) || 12;
    for (const card of grid.children) {
      card.style.gridRowEnd = "auto";
      card.style.gridRowEnd = "span " + Math.ceil((card.offsetHeight + gap) / (row + gap));
    }
  }
  let resizeQueued = false;
  window.addEventListener("resize", () => {
    if (resizeQueued) return;
    resizeQueued = true;
    requestAnimationFrame(() => { resizeQueued = false; layoutNotes(); });
  });
  if (document.fonts && document.fonts.ready)
    document.fonts.ready.then(layoutNotes).catch(() => {});

  async function load(reset = false) {
    if (loading) return;
    loading = true;
    if (reset) { page = 0; grid.replaceChildren(); hasMore = false; sentinel.hidden = true; }
    try {
      const source = api + "?page=" + page + ((reset || newId) ? "&fresh=1" : "");
      const response = await fetch(source, { cache: "no-store" });
      if (!response.ok) throw new Error();
      const result = await response.json();
      if (!Array.isArray(result.messages)) throw new Error();
      const baseIndex = page * 18;
      result.messages.forEach((note, index) => grid.append(noteCard(note, baseIndex + index)));
      empty.hidden = Number(result.total) !== 0;
      status.textContent = "";
      page++;
      hasMore = Boolean(result.hasMore);
      requestAnimationFrame(() => {
        layoutNotes();
        sentinel.hidden = !hasMore;
      });
    } catch {
      hasMore = false;
      sentinel.hidden = true;
      status.textContent = "Die Botschaften konnten gerade nicht geladen werden. Bitte lade die Seite nochmals.";
    } finally {
      loading = false;
    }
  }
  if ("IntersectionObserver" in window) {
    const observer = new IntersectionObserver((entries) => {
      if (entries.some(entry => entry.isIntersecting) && hasMore && !loading) load();
    }, { rootMargin: "300px 0px" });
    observer.observe(sentinel);
  } else {
    window.addEventListener("scroll", () => {
      if (hasMore && !loading && sentinel.getBoundingClientRect().top < innerHeight + 300) load();
    }, { passive: true });
  }
  editForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!editing || !editForm.reportValidity()) return;
    const submit = editForm.querySelector('[type="submit"]');
    submit.disabled = true;
    editError.hidden = true;
    try {
      const values = new URLSearchParams(new FormData(editForm));
      values.append("action", "edit");
      values.append("id", editing.id);
      values.append("token", editing.token);
      await send(values);
      dialog.close();
      await load(true);
    } catch (error) {
      showError(editError, error.message || "Bitte versuche es nochmals.");
    } finally { submit.disabled = false; }
  });
  document.getElementById("wall-edit-close").addEventListener("click", () => dialog.close());
  document.getElementById("wall-copy-edit").addEventListener("click", async () => {
    if (!editing) return;
    const link = new URL("pinnwand.html#edit=" + editing.id + "." + editing.token, location.href).href;
    try {
      await navigator.clipboard.writeText(link);
      status.textContent = "Dein persönlicher Bearbeitungslink wurde kopiert. Teile ihn nicht öffentlich.";
      dialog.close();
    } catch {
      window.prompt("Dein persönlicher Bearbeitungslink (bitte privat aufbewahren):", link);
    }
  });
  load();
})();
