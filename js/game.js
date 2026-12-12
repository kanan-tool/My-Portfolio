(() => {
  "use strict";

  const root = document.querySelector("[data-journey]");
  if (!(root instanceof HTMLElement)) {
    console.error("The operator journey could not start because its root element is missing.");
    return;
  }

  const prologue = root.querySelector("[data-prologue]");
  const journey = root.querySelector("[data-journey-app]");
  const stream = root.querySelector("[data-chapter-stream]");
  const finale = root.querySelector("[data-finale]");
  const enterButton = root.querySelector("[data-enter-journey]");
  const enterLabel = root.querySelector("[data-enter-label]");
  const prevButton = root.querySelector("[data-journey-previous]");
  const nextButton = root.querySelector("[data-journey-next]");
  const progressBar = root.querySelector('[role="progressbar"]');
  const progressFill = root.querySelector("[data-progress-fill]");
  const completedCount = root.querySelector("[data-completed-count]");
  const chapterLabel = root.querySelector("[data-current-chapter]");
  const xpTotal = root.querySelector("[data-xp-total]");
  const storageNotice = root.querySelector("[data-storage-notice]");
  const restartDialog = root.querySelector("[data-restart-dialog]");
  const restartConfirm = root.querySelector("[data-confirm-restart]");
  const restartCancel = root.querySelector("[data-cancel-restart]");
  const reviewButton = root.querySelector("[data-review-journey]");
  const toast = root.querySelector("[data-journey-toast]");
  const announcement = root.querySelector("[data-live-announcement]");
  const chapterElements = [...root.querySelectorAll("[data-chapter]")];
  const chapterButtons = [...root.querySelectorAll("[data-chapter-step]")];

  const requiredElements = [
    prologue, journey, stream, finale, enterButton, enterLabel, prevButton, nextButton,
    progressBar, progressFill, completedCount, chapterLabel, xpTotal, storageNotice,
    restartDialog, restartConfirm, restartCancel, reviewButton, toast, announcement
  ];
  if (
    requiredElements.some((element) => !(element instanceof HTMLElement)) ||
    !(restartDialog instanceof HTMLDialogElement) ||
    !(enterButton instanceof HTMLButtonElement) ||
    !(prevButton instanceof HTMLButtonElement) ||
    !(nextButton instanceof HTMLButtonElement) ||
    !(restartConfirm instanceof HTMLButtonElement) ||
    !(restartCancel instanceof HTMLButtonElement) ||
    chapterElements.length !== 6 ||
    chapterButtons.length !== 6
  ) {
    console.error("The operator journey could not start because required page controls are missing.");
    return;
  }

  const chapters = chapterElements.map((element, index) => ({
    id: element.dataset.chapter,
    element,
    index,
    title: element.querySelector("h1")?.textContent?.trim() || element.dataset.chapter,
    items: [...element.querySelectorAll("[data-reveal-item]")]
  }));
  const chapterIds = chapters.map((chapter) => chapter.id);
  const chapterById = new Map(chapters.map((chapter, index) => [chapter.id, { ...chapter, index }]));
  const itemIds = new Map(chapters.map((chapter) => [
    chapter.id,
    new Set(chapter.items.map((item) => item.dataset.revealItem))
  ]));
  if (
    chapters.some((chapter) => !chapter.id || chapter.items.length === 0) ||
    chapters.some((chapter) => chapter.items.some((item) => !item.dataset.revealItem)) ||
    chapters.some((chapter) => new Set(chapter.items.map((item) => item.dataset.revealItem)).size !== chapter.items.length) ||
    chapterIds.some((id, index) => !itemIds.get(id).size || chapterIds.indexOf(id) !== index)
  ) {
    console.error("The operator journey has an invalid or incomplete chapter reveal map.");
    return;
  }

  const currentStorageKey = "cyberOpsOperatorJourney:v2";
  const legacyStorageKey = "cyberOpsOperatorJourney:v1";
  const stateVersion = 2;
  const xpPerChapter = 100;
  const dwellRequiredMs = 3500;
  const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
  const seen = Object.fromEntries(chapters.map(({ id }) => [id, new Set()]));
  const dwell = Object.fromEntries(chapters.map(({ id }) => [id, 0]));
  let state = {
    version: stateVersion,
    started: false,
    index: 0,
    completed: [],
    xp: 0,
    seen: Object.fromEntries(chapters.map(({ id }) => [id, []]))
  };
  let activeId = null;
  let lastTick = 0;
  let scrollFrame = 0;
  let dwellTimer = 0;
  let toastTimer = 0;
  let announcementFrame = 0;
  let dialogFocusFrame = 0;
  let startFrame = 0;
  let startTimer = 0;
  let focusTimer = 0;
  let lockRedirectTimer = 0;
  let revealObserver = null;
  let redirectingLockedChapter = false;
  let resetting = false;
  let storageUnavailable = false;
  let previousFocus = null;
  let touchStart = null;

  const setNotice = (message) => {
    storageNotice.textContent = message;
    storageNotice.hidden = !message;
  };

  const showToast = (message) => {
    toast.textContent = message;
    toast.classList.add("is-visible");
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => toast.classList.remove("is-visible"), 3300);
  };

  const announce = (message) => {
    announcement.textContent = "";
    window.cancelAnimationFrame(announcementFrame);
    announcementFrame = window.requestAnimationFrame(() => {
      announcementFrame = 0;
      announcement.textContent = message;
    });
  };

  const cancelPendingTransitions = () => {
    window.cancelAnimationFrame(scrollFrame);
    window.cancelAnimationFrame(announcementFrame);
    window.cancelAnimationFrame(dialogFocusFrame);
    window.cancelAnimationFrame(startFrame);
    window.clearTimeout(startTimer);
    window.clearTimeout(focusTimer);
    window.clearTimeout(lockRedirectTimer);
    scrollFrame = 0;
    announcementFrame = 0;
    dialogFocusFrame = 0;
    startFrame = 0;
    startTimer = 0;
    focusTimer = 0;
    lockRedirectTimer = 0;
    redirectingLockedChapter = false;
  };

  const makeInitialState = () => ({
    version: stateVersion,
    started: false,
    index: 0,
    completed: [],
    xp: 0,
    seen: Object.fromEntries(chapters.map(({ id }) => [id, []]))
  });

  const validCompleted = (completed) =>
    Array.isArray(completed) &&
    completed.length <= chapters.length &&
    completed.every((id, index) => id === chapterIds[index]);

  const hydrateSeen = (savedSeen) => {
    if (!savedSeen || typeof savedSeen !== "object" || Array.isArray(savedSeen)) return null;
    const result = {};
    for (const id of chapterIds) {
      const savedItems = savedSeen[id];
      if (
        !Array.isArray(savedItems) ||
        savedItems.some((item) => typeof item !== "string" || !itemIds.get(id).has(item)) ||
        new Set(savedItems).size !== savedItems.length
      ) return null;
      result[id] = [...savedItems];
    }
    return result;
  };

  const validateCurrentState = (saved) => {
    if (
      !saved || typeof saved !== "object" || saved.version !== stateVersion ||
      typeof saved.started !== "boolean" || !Number.isInteger(saved.index) ||
      saved.index < 0 || saved.index > chapters.length ||
      !validCompleted(saved.completed) || !Number.isInteger(saved.xp) ||
      saved.xp !== saved.completed.length * xpPerChapter
    ) return null;

    const savedSeen = hydrateSeen(saved.seen);
    if (!savedSeen) return null;
    const normalized = {
      version: stateVersion,
      started: saved.started,
      index: saved.index,
      completed: [...saved.completed],
      xp: saved.xp,
      seen: savedSeen
    };
    if (
      normalized.index > normalized.completed.length ||
      (normalized.index === chapters.length && normalized.completed.length !== chapters.length) ||
      (!normalized.started && (normalized.completed.length > 0 || normalized.xp > 0))
    ) return null;
    for (const id of normalized.completed) {
      if (normalized.seen[id].length !== itemIds.get(id).size) return null;
    }
    return normalized;
  };

  const migrateLegacyState = (saved) => {
    if (
      !saved || typeof saved !== "object" || saved.version !== 1 ||
      typeof saved.started !== "boolean" || !validCompleted(saved.completed) ||
      !Number.isInteger(saved.xp) || saved.xp !== saved.completed.length * xpPerChapter
    ) return null;
    const migrated = makeInitialState();
    migrated.started = saved.started;
    migrated.completed = [...saved.completed];
    migrated.xp = saved.xp;
    for (const id of migrated.completed) migrated.seen[id] = [...itemIds.get(id)];
    const oldIndex = Number.isInteger(saved.currentChapter) ? saved.currentChapter - 1 : 0;
    migrated.index = Math.min(Math.max(0, oldIndex), migrated.completed.length);
    if (migrated.completed.length === chapters.length) migrated.index = chapters.length;
    return migrated;
  };

  const persist = () => {
    if (storageUnavailable) return;
    const saved = {
      ...state,
      seen: Object.fromEntries(chapters.map(({ id }) => [id, [...seen[id]]]))
    };
    try {
      window.localStorage.setItem(currentStorageKey, JSON.stringify(saved));
    } catch (error) {
      storageUnavailable = true;
      console.error("Unable to save operator journey progress.", error);
      setNotice("Progress could not be saved in this browser. You can continue this journey for this visit.");
    }
  };

  const loadState = () => {
    let serialized;
    try {
      serialized = window.localStorage.getItem(currentStorageKey);
    } catch (error) {
      storageUnavailable = true;
      console.error("Unable to read the saved operator journey.", error);
      setNotice("Saved progress is unavailable in this browser. You can still explore this journey in the current visit.");
      return;
    }
    if (serialized !== null) {
      try {
        const parsed = JSON.parse(serialized);
        const restored = validateCurrentState(parsed);
        if (restored) {
          state = restored;
          return;
        }
        console.error("Saved operator journey data is invalid; starting a fresh journey.");
        setNotice("The saved journey could not be read. Starting a fresh journey in this browser.");
        return;
      } catch (error) {
        console.error("Saved operator journey data could not be parsed.", error);
        setNotice("The saved journey could not be read. Starting a fresh journey in this browser.");
        return;
      }
    }

    let legacySerialized;
    try {
      legacySerialized = window.localStorage.getItem(legacyStorageKey);
    } catch (error) {
      storageUnavailable = true;
      console.error("Unable to check for previous operator journey progress.", error);
      setNotice("Saved progress is unavailable in this browser. You can still explore this journey in the current visit.");
      return;
    }
    if (legacySerialized === null) return;
    try {
      const migrated = migrateLegacyState(JSON.parse(legacySerialized));
      if (!migrated) {
        setNotice("Previous journey progress could not be verified. Starting a fresh journey.");
        return;
      }
      state = migrated;
      for (const id of migrated.completed) seen[id] = new Set(migrated.seen[id]);
      persist();
      showToast("Previous chapter progress restored.");
    } catch (error) {
      console.error("Previous operator journey data could not be migrated.", error);
      setNotice("Previous journey progress could not be read. Starting a fresh journey.");
    }
  };

  const isChapterCompleted = (id) => state.completed.includes(id);
  const allItemsSeen = (chapter) => seen[chapter.id].size === chapter.items.length;
  const currentUnlockedIndex = () => Math.min(state.completed.length, chapters.length - 1);
  const visibleProgressIndex = () => activeId === "finale" ? chapters.length : chapterById.get(activeId)?.index ?? state.index;

  const setChapterStatus = (chapter) => {
    const status = root.querySelector(`[data-chapter-status="${chapter.id}"]`);
    if (!(status instanceof HTMLElement)) return;
    status.classList.remove("is-earned");
    if (isChapterCompleted(chapter.id)) {
      status.textContent = `CHAPTER CLEARED / +${xpPerChapter} XP / ${chapter.index + 1} OF ${chapters.length} BADGES`;
      status.classList.add("is-earned");
    } else if (allItemsSeen(chapter)) {
      const remaining = Math.max(0, dwellRequiredMs - dwell[chapter.id]);
      status.textContent = activeId === chapter.id
        ? `FIELD LOG COMPLETE / ${Math.ceil(remaining / 1000)}s TO CLEAR`
        : "FIELD LOG COMPLETE / RETURN TO THIS CHAPTER TO CLEAR";
    } else {
      const remaining = chapter.items.length - seen[chapter.id].size;
      status.textContent = `FIELD LOG ${String(seen[chapter.id].size).padStart(2, "0")} / ${String(chapter.items.length).padStart(2, "0")} / SCROLL TO EXPLORE`;
    }
  };

  const render = () => {
    const count = state.completed.length;
    completedCount.textContent = String(count).padStart(2, "0");
    xpTotal.textContent = String(state.xp).padStart(3, "0");
    progressFill.style.width = `${(count / chapters.length) * 100}%`;
    progressBar.setAttribute("aria-valuenow", String(count));
    const displayIndex = Math.min(visibleProgressIndex(), chapters.length - 1);
    chapterLabel.textContent = activeId === "finale"
      ? "JOURNEY COMPLETE / 06"
      : `CHAPTER ${String(displayIndex + 1).padStart(2, "0")} / 06`;

    chapterButtons.forEach((button, index) => {
      const id = button.dataset.chapterStep;
      const chapterIndex = chapterById.get(id)?.index ?? index;
      button.disabled = chapterIndex > count;
      button.classList.toggle("is-current", id === activeId);
      button.classList.toggle("is-complete", isChapterCompleted(id));
      button.setAttribute("aria-current", id === activeId ? "step" : "false");
    });

    const activeIndex = visibleProgressIndex();
    prevButton.disabled = activeIndex <= 0;
    const atCurrent = activeIndex === count && activeIndex < chapters.length;
    const currentChapter = atCurrent ? chapters[activeIndex] : null;
    const unseen = currentChapter && currentChapter.items.find((item) => !seen[currentChapter.id].has(item.dataset.revealItem));
    nextButton.disabled = activeId === "finale";
    const caption = nextButton.querySelector(".ops-arrow-caption");
    if (caption) {
      caption.textContent = activeId === "finale"
        ? "COMPLETE"
        : activeIndex < count || count === chapters.length
          ? "CONTINUE"
          : unseen
            ? "EXPLORE"
            : "HOLD";
    }

    chapters.forEach(setChapterStatus);
  };

  const revealItem = (item) => {
    if (resetting || journey.hidden) return false;
    const chapterElement = item.closest("[data-chapter]");
    const chapterId = chapterElement?.dataset.chapter;
    const revealId = item.dataset.revealItem;
    if (!chapterId || !revealId || !seen[chapterId] || seen[chapterId].has(revealId)) return true;
    const chapter = chapterById.get(chapterId);
    if (!chapter || chapter.index > currentUnlockedIndex()) return false;
    seen[chapterId].add(revealId);
    item.classList.add("is-revealed");
    state.seen[chapterId] = [...seen[chapterId]];
    persist();
    setChapterStatus(chapter);
    if (allItemsSeen(chapter) && activeId === chapterId) lastTick = performance.now();
    return true;
  };

  const completeChapter = (chapter) => {
    if (isChapterCompleted(chapter.id) || !allItemsSeen(chapter)) return;
    state.completed.push(chapter.id);
    state.xp += xpPerChapter;
    state.index = Math.max(state.index, chapter.index);
    dwell[chapter.id] = 0;
    persist();
    render();
    showToast(`${chapter.title} cleared. +${xpPerChapter} XP and badge earned.`);
    announce(`${chapter.title} cleared. ${xpPerChapter} experience points and a badge earned.`);
  };

  const updateDwell = (now) => {
    if (lastTick && activeId && document.visibilityState === "visible") {
      const chapter = chapterById.get(activeId);
      if (chapter && !isChapterCompleted(activeId) && allItemsSeen(chapter)) {
        dwell[activeId] += Math.min(now - lastTick, 500);
        if (dwell[activeId] >= dwellRequiredMs) completeChapter(chapter);
        else setChapterStatus(chapter);
      }
    }
    lastTick = now;
  };

  const setActive = (id) => {
    if (resetting || !id || id === activeId) return;
    updateDwell(performance.now());
    if (id !== "finale") {
      const chapter = chapterById.get(id);
      if (!chapter) return;
      if (chapter.index > currentUnlockedIndex()) {
        const unlocked = chapters[currentUnlockedIndex()];
        if (!redirectingLockedChapter) {
          redirectingLockedChapter = true;
          showToast("Complete the active field log before entering the next chapter.");
          announce(`Chapter locked. Complete ${unlocked.title} first.`);
          unlocked.element.scrollIntoView({ behavior: reduceMotion.matches ? "auto" : "smooth", block: "start" });
          lockRedirectTimer = window.setTimeout(() => {
            lockRedirectTimer = 0;
            redirectingLockedChapter = false;
          }, reduceMotion.matches ? 50 : 900);
        }
        return;
      }
      activeId = id;
      lastTick = performance.now();
      chapterElements.forEach((element) => element.classList.toggle("is-active", element.dataset.chapter === id));
      state.index = chapter.index;
      state.started = true;
      persist();
    } else {
      activeId = id;
      lastTick = performance.now();
      finale.hidden = false;
      chapterElements.forEach((element) => element.classList.remove("is-active"));
      renderFinale();
    }
    render();
  };

  const revealVisibleItems = () => {
    if (revealObserver || !activeId || activeId === "finale") return;
    const chapter = chapterById.get(activeId);
    if (!chapter) return;
    for (const item of chapter.items) {
      if (seen[chapter.id].has(item.dataset.revealItem)) continue;
      const rect = item.getBoundingClientRect();
      if (rect.bottom > 0 && rect.top < window.innerHeight) revealItem(item);
    }
  };

  const elementAtJourneyCenter = () => {
    const x = Math.floor(window.innerWidth / 2);
    const y = Math.floor(Math.min(window.innerHeight * .48, window.innerHeight - 100));
    const target = document.elementFromPoint(x, Math.max(1, y));
    const section = target?.closest("[data-chapter], [data-finale]");
    if (section instanceof HTMLElement) return section.dataset.chapter || (section.hasAttribute("data-finale") ? "finale" : null);
    let closest = null;
    let closestDistance = Infinity;
    const center = y + window.scrollY;
    for (const element of [...chapterElements, finale]) {
      const rect = element.getBoundingClientRect();
      const top = rect.top + window.scrollY;
      const bottom = top + rect.height;
      if (center >= top && center <= bottom) return element.dataset.chapter || "finale";
      const distance = Math.min(Math.abs(center - top), Math.abs(center - bottom));
      if (distance < closestDistance) { closest = element; closestDistance = distance; }
    }
    return closest?.dataset.chapter || (closest === finale ? "finale" : null);
  };

  const updateActiveFromScroll = () => {
    scrollFrame = 0;
    if (resetting || journey.hidden || !state.started || redirectingLockedChapter) return;
    const id = elementAtJourneyCenter();
    if (id) setActive(id);
    revealVisibleItems();
  };

  const requestScrollUpdate = () => {
    if (!scrollFrame) scrollFrame = window.requestAnimationFrame(updateActiveFromScroll);
  };

  const scrollToChapter = (index, focusHeading) => {
    if (resetting || journey.hidden || index < 0 || index > state.completed.length || index >= chapters.length) return;
    const chapter = chapters[index];
    state.index = index;
    state.started = true;
    persist();
    chapter.element.scrollIntoView({ behavior: reduceMotion.matches ? "auto" : "smooth", block: "start" });
    activeId = chapter.id;
    chapterElements.forEach((element) => element.classList.toggle("is-active", element === chapter.element));
    lastTick = performance.now();
    render();
    if (focusHeading) {
      const heading = chapter.element.querySelector("h1");
      if (heading instanceof HTMLElement) {
        heading.setAttribute("tabindex", "-1");
        window.clearTimeout(focusTimer);
        focusTimer = window.setTimeout(() => {
          focusTimer = 0;
          if (!resetting && !journey.hidden) heading.focus({ preventScroll: true });
        }, reduceMotion.matches ? 0 : 350);
      }
    }
  };

  const scrollToNextUnseen = (chapter) => {
    const nextItem = chapter.items.find((item) => !seen[chapter.id].has(item.dataset.revealItem));
    if (nextItem) {
      nextItem.scrollIntoView({ behavior: reduceMotion.matches ? "auto" : "smooth", block: "center" });
      return true;
    }
    return false;
  };

  const startJourney = () => {
    if (resetting || !journey.hidden) return;
    state.started = true;
    persist();
    prologue.hidden = true;
    journey.hidden = false;
    document.body.classList.add("ops-journey-active");
    if (state.completed.length === chapters.length) {
      finale.hidden = false;
      activeId = "finale";
      renderFinale();
      render();
      window.scrollTo({ top: journey.offsetTop, behavior: reduceMotion.matches ? "auto" : "smooth" });
      return;
    }
    const index = Math.min(state.index, state.completed.length);
    startFrame = window.requestAnimationFrame(() => {
      startFrame = 0;
      if (!resetting && !journey.hidden && state.started) scrollToChapter(index, true);
    });
    startTimer = window.setTimeout(() => {
      startTimer = 0;
      if (!resetting && !journey.hidden && state.started) requestScrollUpdate();
    }, 250);
  };

  const handleNext = () => {
    if (journey.hidden) return;
    if (activeId === "finale") return;
    const activeIndex = chapterById.get(activeId)?.index ?? state.index;
    const chapter = chapters[activeIndex];
    if (activeIndex < state.completed.length) {
      if (activeIndex + 1 === chapters.length) {
        activeId = "finale";
        finale.hidden = false;
        finale.scrollIntoView({ behavior: reduceMotion.matches ? "auto" : "smooth", block: "start" });
        renderFinale();
        render();
      } else {
        scrollToChapter(activeIndex + 1, true);
      }
      return;
    }
    if (activeIndex === state.completed.length && chapter) {
      if (isChapterCompleted(chapter.id)) {
        if (activeIndex + 1 === chapters.length) {
          activeId = "finale";
          finale.hidden = false;
          finale.scrollIntoView({ behavior: reduceMotion.matches ? "auto" : "smooth", block: "start" });
          renderFinale();
          render();
        } else scrollToChapter(activeIndex + 1, true);
      } else if (!scrollToNextUnseen(chapter)) {
        showToast("Field log complete. Stay with the scene briefly to clear this chapter.");
      }
      return;
    }
    if (activeIndex < state.completed.length) scrollToChapter(activeIndex + 1, true);
  };

  const handlePrevious = () => {
    if (journey.hidden) return;
    if (activeId === "finale") {
      finale.hidden = true;
      scrollToChapter(chapters.length - 1, true);
      return;
    }
    const activeIndex = chapterById.get(activeId)?.index ?? state.index;
    if (activeIndex > 0) scrollToChapter(activeIndex - 1, true);
  };

  const renderFinale = (focusTitle = true) => {
    const chaptersOut = root.querySelector("[data-finale-chapters]");
    const xpOut = root.querySelector("[data-finale-xp]");
    const badgesOut = root.querySelector("[data-finale-badges]");
    const badgeList = root.querySelector("[data-finale-badge-list]");
    if (!(chaptersOut instanceof HTMLElement) || !(xpOut instanceof HTMLElement) ||
      !(badgesOut instanceof HTMLElement) || !(badgeList instanceof HTMLElement)) {
      console.error("The final operator journey summary is incomplete.");
      return;
    }
    chaptersOut.textContent = String(state.completed.length).padStart(2, "0");
    xpOut.textContent = String(state.xp).padStart(3, "0");
    badgesOut.textContent = String(state.completed.length).padStart(2, "0");
    badgeList.replaceChildren();
    for (const id of state.completed) {
      const chapter = chapterById.get(id);
      const badge = document.createElement("span");
      badge.className = "ops-earned-badge";
      badge.textContent = `${String(chapter.index + 1).padStart(2, "0")} / ${chapter.title.toUpperCase()}`;
      badgeList.append(badge);
    }
    const title = root.querySelector("#finale-title");
    if (focusTitle && title instanceof HTMLElement) title.focus({ preventScroll: true });
  };

  const openRestartDialog = (trigger) => {
    previousFocus = trigger;
    if (typeof restartDialog.showModal === "function") restartDialog.showModal();
    else {
      if (window.confirm("Restart the journey? Your saved progress, XP, and badges will be cleared from this browser.")) resetJourney();
    }
  };

  const closeRestartDialog = () => {
    restartDialog.close();
    if (previousFocus instanceof HTMLElement) previousFocus.focus();
  };

  const resetJourney = () => {
    if (resetting) return;
    resetting = true;
    cancelPendingTransitions();
    window.clearTimeout(toastTimer);
    toastTimer = 0;
    toast.classList.remove("is-visible");
    toast.textContent = "";
    if (restartDialog.open) restartDialog.close();

    let storageReset = true;
    try {
      window.localStorage.removeItem(currentStorageKey);
      window.localStorage.removeItem(legacyStorageKey);
    } catch (error) {
      storageReset = false;
      console.error("Unable to clear saved operator journey progress.", error);
      storageUnavailable = true;
      setNotice("Saved progress could not be removed from this browser. The journey has restarted for this visit.");
    }
    if (storageReset) {
      storageUnavailable = false;
      setNotice("");
    }

    revealObserver?.disconnect();
    revealObserver?.takeRecords();
    state = makeInitialState();
    for (const chapter of chapters) {
      seen[chapter.id].clear();
      dwell[chapter.id] = 0;
      chapter.element.classList.remove("is-active");
      chapter.items.forEach((item) => item.classList.remove("is-revealed"));
      const status = root.querySelector(`[data-chapter-status="${chapter.id}"]`);
      if (status instanceof HTMLElement) status.textContent = "";
    }
    journey.hidden = true;
    finale.hidden = true;
    renderFinale(false);
    prologue.hidden = false;
    activeId = null;
    lastTick = 0;
    touchStart = null;
    previousFocus = null;
    document.body.classList.remove("ops-journey-active");
    enterLabel.textContent = "ENTER THE SYSTEM";
    announcement.textContent = "";
    render();
    const previousScrollBehavior = document.documentElement.style.scrollBehavior;
    document.documentElement.style.scrollBehavior = "auto";
    window.scrollTo(0, 0);
    document.documentElement.style.scrollBehavior = previousScrollBehavior;

    const initializationLines = [...prologue.querySelectorAll(".ops-terminal-line")];
    initializationLines.forEach((line) => line.classList.remove("is-initializing"));
    void prologue.offsetWidth;
    initializationLines.forEach((line) => line.classList.add("is-initializing"));

    observeUnrevealedItems();
    enterButton.focus({ preventScroll: true });
    resetting = false;
  };

  const restorePersistedReveals = () => {
    for (const chapter of chapters) {
      const savedIds = state.seen[chapter.id] || [];
      for (const id of savedIds) {
        const item = chapter.items.find((candidate) => candidate.dataset.revealItem === id);
        if (item) {
          seen[chapter.id].add(id);
          item.classList.add("is-revealed");
        }
      }
    }
  };

  const observeUnrevealedItems = () => {
    if (!revealObserver) return;
    revealObserver.disconnect();
    revealObserver.takeRecords();
    for (const chapter of chapters) {
      for (const item of chapter.items) {
        if (!seen[chapter.id].has(item.dataset.revealItem)) revealObserver.observe(item);
      }
    }
  };

  const populateResumeLabel = () => {
    if (state.started || state.completed.length > 0) enterLabel.textContent = "RESUME THE JOURNEY";
  };

  loadState();
  restorePersistedReveals();
  populateResumeLabel();
  render();

  revealObserver = "IntersectionObserver" in window
    ? new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (entry.isIntersecting && revealItem(entry.target)) {
          revealObserver.unobserve(entry.target);
        }
      }
    }, { rootMargin: "0px", threshold: .04 })
    : null;
  for (const chapter of chapters) {
    for (const item of chapter.items) {
      if (seen[chapter.id].has(item.dataset.revealItem)) continue;
      if (revealObserver) revealObserver.observe(item);
      else item.classList.add("is-revealed");
    }
  }

  enterButton.addEventListener("click", startJourney);
  prevButton.addEventListener("click", handlePrevious);
  nextButton.addEventListener("click", handleNext);
  chapterButtons.forEach((button) => {
    button.addEventListener("click", () => {
      const target = chapterById.get(button.dataset.chapterStep);
      if (target && target.index <= state.completed.length) scrollToChapter(target.index, true);
    });
  });
  reviewButton.addEventListener("click", () => scrollToChapter(0, true));

  root.querySelectorAll("[data-request-restart]").forEach((button) => {
    button.addEventListener("click", () => openRestartDialog(button));
  });
  restartConfirm.addEventListener("click", () => {
    closeRestartDialog();
    resetJourney();
  });
  restartCancel.addEventListener("click", closeRestartDialog);
  restartDialog.addEventListener("click", (event) => {
    if (event.target === restartDialog) closeRestartDialog();
  });
  restartDialog.addEventListener("cancel", () => {
    window.cancelAnimationFrame(dialogFocusFrame);
    dialogFocusFrame = window.requestAnimationFrame(() => {
      dialogFocusFrame = 0;
      if (previousFocus instanceof HTMLElement) previousFocus.focus();
    });
  });

  window.addEventListener("scroll", requestScrollUpdate, { passive: true });
  window.addEventListener("resize", requestScrollUpdate, { passive: true });
  dwellTimer = window.setInterval(() => updateDwell(performance.now()), 250);
  document.addEventListener("visibilitychange", () => { lastTick = performance.now(); });

  document.addEventListener("keydown", (event) => {
    if (journey.hidden || restartDialog.open) return;
    const target = event.target;
    const isInteractive = target instanceof Element && target.closest("a, button, input, textarea, select, summary, [contenteditable='true']");
    if (isInteractive) return;
    if (event.key === "ArrowRight" || event.key === " " || event.key === "Enter") {
      event.preventDefault();
      handleNext();
    } else if (event.key === "ArrowLeft") {
      event.preventDefault();
      handlePrevious();
    }
  });

  root.addEventListener("touchstart", (event) => {
    if (event.touches.length !== 1) { touchStart = null; return; }
    const target = event.target;
    if (target instanceof Element && target.closest("a, button, input, textarea, select, summary")) {
      touchStart = null;
      return;
    }
    touchStart = { x: event.touches[0].clientX, y: event.touches[0].clientY };
  }, { passive: true });
  root.addEventListener("touchend", (event) => {
    if (!touchStart || event.changedTouches.length !== 1) return;
    const deltaX = event.changedTouches[0].clientX - touchStart.x;
    const deltaY = event.changedTouches[0].clientY - touchStart.y;
    if (Math.abs(deltaX) > 65 && Math.abs(deltaX) > Math.abs(deltaY) * 1.25) {
      if (deltaX < 0) handleNext();
      else handlePrevious();
    }
    touchStart = null;
  }, { passive: true });

  const savedChapter = chapters[Math.min(state.index, chapters.length - 1)];
  if (state.completed.length === chapters.length) finale.hidden = true;
  if (savedChapter && allItemsSeen(savedChapter) && state.started) setChapterStatus(savedChapter);
})();
