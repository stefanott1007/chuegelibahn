(() => {
  "use strict";

  const pages = {
    start: "index.html",
    petition: "petition.html",
    spenden: "spenden.html",
    transparenz: "transparenz.html",
  };

  // Keep previously shared links such as /#petition working.
  function redirectLegacyLink() {
    const page = location.hash.slice(1);
    if (Object.hasOwn(pages, page) && page !== document.body.dataset.page) {
      location.replace(new URL(pages[page], location.href));
      return true;
    }
    return false;
  }

  if (redirectLegacyLink()) return;
  window.addEventListener("hashchange", redirectLegacyLink);

  // This original browser-styled button keeps its native appearance.
  document.querySelector("[data-go]")?.addEventListener("click", (event) => {
    location.href = pages[event.currentTarget.dataset.go];
  });

  const menu = document.getElementById("menu");
  const navigation = document.getElementById("navlinks");
  menu.addEventListener("click", () => {
    navigation.classList.toggle("open");
    menu.setAttribute("aria-expanded", String(navigation.classList.contains("open")));
  });

  const toast = document.getElementById("toast");
  let toastTimeout;
  function notify(message) {
    toast.textContent = message;
    toast.classList.add("show");
    clearTimeout(toastTimeout);
    toastTimeout = setTimeout(() => toast.classList.remove("show"), 3800);
  }

  const petitionForm = document.getElementById("petition-form");
  if (petitionForm) {
    const submit = petitionForm.querySelector('[type="submit"]');
    const modeNote = document.getElementById("petition-mode");
    const error = document.getElementById("petition-error");
    const result = document.getElementById("petition-result");
    const pilotFields = document.getElementById("petition-pilot");
    const pilotCode = document.getElementById("petition-pilot-code");
    let petitionMode;
    let submitting = false;

    function updatePetitionForm() {
      const pilot = Boolean(pilotFields && pilotCode && petitionMode === "closed" && location.hash === "#petition-pilot");
      if (pilotFields && pilotCode) {
        pilotFields.hidden = !pilot;
        pilotCode.disabled = !pilot;
        pilotCode.required = pilot;
        if (!pilot) pilotCode.value = "";
      }
      submit.disabled = submitting || !petitionMode || (petitionMode === "closed" && !pilot);
      submit.textContent = pilot || petitionMode === "preview" ? "Testunterschrift speichern →" : "Petition unterschreiben →";
    }

    async function refreshPetition() {
      try {
        const response = await fetch(petitionForm.action, { cache: "no-store" });
        if (!response.ok) throw new Error();
        const { count, mode } = await response.json();
        if (!Number.isSafeInteger(count) || !["preview", "live", "closed"].includes(mode)) throw new Error();

        petitionMode = mode;
        modeNote.textContent = mode === "preview"
          ? "Vorschau: Bitte verwende erfundene Namen und eine Adresse wie name@example.test. Es werden keine E-Mails versendet."
          : mode === "closed"
            ? "Die Unterschriftensammlung ist noch nicht freigeschaltet."
            : "Für deine Unterschrift erhältst du einmalig eine Bestätigung per E-Mail.";
        document.querySelector("[data-petition-count]").textContent = count.toLocaleString("de-CH");
        document.querySelector("[data-petition-count-label]").textContent = mode === "preview" ? "Gespeicherte Testunterschriften" : "Gespeicherte Unterschriften";
        document.querySelector("[data-petition-progress]").style.width = Math.min(100, (count / 20000) * 100) + "%";
      } catch {
        if (!petitionMode) modeNote.textContent = "Der aktuelle Stand konnte nicht geladen werden.";
      }
    }

    updatePetitionForm();
    window.addEventListener("hashchange", updatePetitionForm);
    refreshPetition().finally(updatePetitionForm);
    petitionForm.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (submit.disabled || !petitionForm.reportValidity()) return;
      submitting = true;
      updatePetitionForm();
      error.hidden = true;
      result.classList.remove("visible");

      try {
        const body = new URLSearchParams(new FormData(petitionForm));
        if (pilotCode) pilotCode.value = "";
        const response = await fetch(petitionForm.action, {
          method: "POST",
          redirect: "error",
          headers: { Accept: "application/json" },
          body,
        });
        const { message } = await response.json();
        if (!response.ok) {
          error.textContent = message;
          error.hidden = false;
          return;
        }
        document.getElementById("petition-result-message").textContent = message;
        result.classList.add("visible");
        petitionForm.reset();
        await refreshPetition();
      } catch {
        error.textContent = "Die Petition ist vorübergehend nicht erreichbar. Bitte versuche es später erneut.";
        error.hidden = false;
      } finally {
        submitting = false;
        updatePetitionForm();
      }
    });
  }

  const newsletterForm = document.getElementById("newsletter-form");
  if (newsletterForm) {
    const submit = newsletterForm.querySelector('[type="submit"]');
    const note = document.getElementById("newsletter-mode");
    const error = document.getElementById("newsletter-error");
    const result = document.getElementById("newsletter-result");
    const unavailable = "Die Anmeldung ist gerade nicht erreichbar. Bitte versuche es später noch einmal.";
    submit.disabled = true;
    fetch(newsletterForm.action, { cache: "no-store" })
      .then(async (response) => {
        if (!response.ok) throw new Error();
        const { mode } = await response.json();
        if (mode === "preview") {
          note.textContent = "Vorschau: Bitte verwende erfundene Daten, zum Beispiel name@example.test. Es werden keine Kontakte angelegt.";
        } else if (mode === "closed") {
          note.textContent = "Die Newsletter-Anmeldung ist noch nicht freigeschaltet.";
          return;
        } else if (mode !== "live") {
          throw new Error();
        }
        submit.disabled = false;
      })
      .catch(() => { note.textContent = unavailable; });

    newsletterForm.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (submit.disabled) return;
      submit.disabled = true;
      error.hidden = true;
      result.classList.remove("visible");
      try {
        const response = await fetch(newsletterForm.action, {
          method: "POST",
          redirect: "error",
          headers: { Accept: "application/json" },
          body: new URLSearchParams(new FormData(newsletterForm)),
        });
        const { message } = await response.json();
        if (!response.ok) {
          error.textContent = message;
          error.hidden = false;
          return;
        }
        newsletterForm.reset();
        result.textContent = message;
        result.classList.add("visible");
        result.focus();
      } catch {
        error.textContent = unavailable;
        error.hidden = false;
      } finally {
        submit.disabled = false;
      }
    });
  }

  // Public Chügelibahn donation wall. All user text is inserted with textContent.
  const wallForm = document.getElementById("wall-form");
  if (wallForm) {
    const submit = wallForm.querySelector('[type="submit"]');
    const error = document.getElementById("wall-error");
    wallForm.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (!wallForm.reportValidity()) return;
      submit.disabled = true;
      error.hidden = true;
      try {
        const response = await fetch(wallForm.action, {
          method: "POST",
          headers: { Accept: "application/json" },
          redirect: "error",
          body: new URLSearchParams(new FormData(wallForm)),
        });
        const result = await response.json();
        if (!response.ok) throw new Error(result.message || "Bitte versuche es nochmals.");
        window.location.assign("pinnwand.html?neu=" + encodeURIComponent(result.id));
      } catch (reason) {
        error.textContent = reason.message || "Das hat leider nicht geklappt.";
        error.hidden = false;
        submit.disabled = false;
      }
    });
  }

  const wallGrid = document.getElementById("wall-messages");
  if (wallGrid) {
    const status = document.getElementById("wall-status");
    const more = document.getElementById("wall-more");
    const highlight = new URLSearchParams(location.search).get("neu");
    let currentPage = 0;
    async function showMessages() {
      more.disabled = true;
      try {
        const response = await fetch("/api/wall?page=" + currentPage);
        if (!response.ok) throw new Error();
        const result = await response.json();
        if (!Array.isArray(result.messages)) throw new Error();
        status.textContent = currentPage === 0 && result.messages.length === 0
          ? "Hier erscheinen bald die ersten Botschaften." : "";
        for (const item of result.messages) {
          const card = document.createElement("article");
          card.className = "wall-paper wall-paper-" + ((wallGrid.childElementCount % 6) + 1);
          if (item.id === highlight) card.classList.add("wall-paper-new");
          const text = document.createElement("p");
          text.className = "wall-paper-text";
          text.textContent = "«" + item.message + "»";
          const byline = document.createElement("p");
          byline.className = "wall-paper-byline";
          byline.textContent = "– " + item.name;
          card.append(text, byline);
          wallGrid.append(card);
        }
        currentPage++;
        more.hidden = !result.hasMore;
      } catch {
        status.textContent = "Die Botschaften konnten gerade nicht geladen werden.";
      } finally {
        more.disabled = false;
      }
    }
    more.addEventListener("click", showMessages);
    showMessages();
  }

  function shareUrl(page) {
    return new URL(pages[page], location.href).href;
  }

  document.querySelectorAll("[data-share]").forEach((button) => {
    button.addEventListener("click", () => {
      const message =
        "Schau dir dieses Kügelibahn-Projekt für Winterthur an: " + shareUrl(button.dataset.share);
      if (button.dataset.shareKind === "email") {
        location.href =
          "mailto:?subject=" +
          encodeURIComponent("Kügelibahn für Winterthur") +
          "&body=" +
          encodeURIComponent(message);
      } else {
        window.open(
          "https://wa.me/?text=" + encodeURIComponent(message),
          "_blank",
          "noopener,noreferrer",
        );
      }
    });
  });

  document.querySelectorAll("[data-copy]").forEach((button) => {
    button.addEventListener("click", async () => {
      const target = button.dataset.copy === "#petition" ? "petition" : "start";
      const url = shareUrl(target);
      try {
        await navigator.clipboard.writeText(url);
        notify("Link kopiert!");
      } catch {
        notify("Link: " + url);
      }
    });
  });

})();
