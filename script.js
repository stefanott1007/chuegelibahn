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

  const storageKey = "kuegelibahn-winti-demo-v1";
  const state = { total: 0, amount: 80 };

  try {
    const saved = JSON.parse(localStorage.getItem(storageKey) || "{}");
    state.total = Math.max(0, Math.min(1000000, Number(saved.total) || 0));
  } catch {
    // The demo also works when browser storage is unavailable.
  }

  function save() {
    try {
      const saved = JSON.parse(localStorage.getItem(storageKey) || "{}");
      localStorage.setItem(storageKey, JSON.stringify({ ...saved, total: state.total }));
    } catch {
      // Keep the current page usable without persistent storage.
    }
  }

  function money(value) {
    return "CHF " + Math.round(value).toLocaleString("de-CH");
  }

  function render() {
    document.querySelectorAll("[data-donation-total]").forEach((element) => {
      element.textContent = money(state.total);
    });
    document.querySelectorAll("[data-progress-bar]").forEach((element) => {
      element.style.width = Math.min(100, (state.total / 5800) * 100) + "%";
    });

    const chosenAmount = document.getElementById("chosen-amount");
    if (chosenAmount) chosenAmount.textContent = money(state.amount);

    const rewardNote = document.getElementById("reward-note");
    if (rewardNote) {
      rewardNote.textContent =
        state.amount >= 100
          ? "Ab CHF 100: Einladung zum Eröffnungsapéro und eine speziell angefertigte Holzkugel per Post (geplant)."
          : state.amount >= 80
            ? "Ab CHF 80: Einladung zum geplanten Eröffnungsapéro."
            : "Ab CHF 1: Auf Wunsch erhältst du regelmässig Neuigkeiten zum Projekt.";
    }
  }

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

  const customAmount = document.getElementById("custom-amount");
  document.querySelectorAll("[data-amount]").forEach((button) => {
    button.addEventListener("click", () => {
      state.amount = Number(button.dataset.amount);
      customAmount.value = "";
      document.querySelectorAll("[data-amount]").forEach((option) => {
        option.classList.toggle("selected", option === button);
      });
      render();
    });
  });

  customAmount?.addEventListener("input", (event) => {
    const amount = Number(event.target.value);
    if (amount > 0 && amount <= 100000) {
      state.amount = amount;
      document.querySelectorAll("[data-amount]").forEach((button) => {
        button.classList.remove("selected");
      });
      render();
    }
  });

  document.getElementById("demo-donation")?.addEventListener("click", () => {
    if (!Number.isFinite(state.amount) || state.amount < 1 || state.amount > 100000) {
      notify("Bitte gültigen Betrag auswählen.");
      return;
    }
    state.total += state.amount;
    save();
    render();
    document.getElementById("donation-result").classList.add("visible");
    notify("Nur simuliert: Es wurde kein Geld überwiesen.");
  });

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

  render();
})();
