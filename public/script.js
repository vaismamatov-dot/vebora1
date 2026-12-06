(() => {
  "use strict";

  const config = window.VEBORA_CONFIG || {};
  const themeToggle = document.querySelector("#themeToggle");
  const themeColorMeta = document.querySelector('meta[name="theme-color"]');
  const themeLabels = {
    ru: { light: "Переключить на тёмную тему", dark: "Переключить на светлую тему" },
    en: { light: "Switch to dark theme", dark: "Switch to light theme" },
    uz: { light: "Qorong‘i mavzuga o‘tish", dark: "Yorug‘ mavzuga o‘tish" }
  };
  const currentLocale = config.locale?.default || "ru";
  const themeText = themeLabels[currentLocale] || themeLabels.ru;
  const applyTheme = (theme, save = false) => {
    const selectedTheme = theme === "light" ? "light" : "dark";
    document.documentElement.dataset.theme = selectedTheme;
    if (themeToggle) {
      themeToggle.hidden = false;
      const label = selectedTheme === "light" ? themeText.light : themeText.dark;
      themeToggle.setAttribute("aria-label", label);
      themeToggle.setAttribute("title", label);
      themeToggle.setAttribute("aria-pressed", String(selectedTheme === "light"));
      themeToggle.innerHTML = `<i class="bi ${selectedTheme === "light" ? "bi-moon" : "bi-sun"}" aria-hidden="true"></i>`;
    }
    if (themeColorMeta) themeColorMeta.content = selectedTheme === "light" ? "#F3FAF7" : "#071310";
    if (save) {
      try { localStorage.setItem("vebora-theme", selectedTheme); } catch {}
    }
  };
  applyTheme(document.documentElement.dataset.theme);
  themeToggle?.addEventListener("click", () => {
    applyTheme(document.documentElement.dataset.theme === "light" ? "dark" : "light", true);
  });
  const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)");

  // ===== i18n =====
  // Русский текст живёт прямо в HTML (SEO и работа без JS). Для другого языка подгружается
  // /i18n/<lang>.json с теми же ключами, что и /i18n/ru.json (его генерирует `npm run i18n:extract`).
  // Язык выбирается параметром ?lang=uz или config.locale.default.
  let messages = {};
  const t = (key, fallback) => (typeof messages[key] === "string" ? messages[key] : fallback);
  const supportedLocales = Array.isArray(config.locale?.supported) ? config.locale.supported : ["ru"];
  const requestedLocale = (() => { try { return new URLSearchParams(window.location.search).get("lang"); } catch { return null; } })();
  const activeLocale = supportedLocales.includes(requestedLocale) ? requestedLocale : (config.locale?.default || "ru");
  // Переводы с разметкой: разрешены только <br>, <span class>, <strong>, <em>; остальное — как текст.
  function sanitizeI18nHtml(html) {
    const template = document.createElement("template");
    template.innerHTML = html;
    const clean = (node) => [...node.childNodes].map((child) => {
      if (child.nodeType === Node.TEXT_NODE) return document.createTextNode(child.textContent);
      if (child.nodeType !== Node.ELEMENT_NODE) return null;
      const tag = child.tagName.toLowerCase();
      if (tag === "br") return document.createElement("br");
      if (!["span", "strong", "em"].includes(tag)) return document.createTextNode(child.textContent);
      const element = document.createElement(tag);
      if (tag === "span" && child.getAttribute("class")) element.className = child.getAttribute("class");
      element.append(...clean(child).filter(Boolean));
      return element;
    }).filter(Boolean);
    return clean(template.content);
  }
  function applyMessages() {
    document.querySelectorAll("[data-i18n-html]").forEach((element) => {
      const value = messages[element.dataset.i18nHtml];
      if (typeof value === "string") element.replaceChildren(...sanitizeI18nHtml(value));
    });
    document.querySelectorAll("[data-i18n]").forEach((element) => {
      const value = messages[element.dataset.i18n];
      if (typeof value === "string") element.textContent = value;
    });
    document.querySelectorAll("[data-i18n-placeholder]").forEach((element) => {
      const value = messages[element.dataset.i18nPlaceholder];
      if (typeof value === "string") element.placeholder = value;
    });
  }
  if (activeLocale !== "ru") {
    fetch(`/i18n/${encodeURIComponent(activeLocale)}.json`, { headers: { Accept: "application/json" } })
      .then((response) => (response.ok ? response.json() : null))
      .then((data) => {
        if (!data || typeof data !== "object") return;
        messages = data;
        document.documentElement.lang = activeLocale;
        applyMessages();
      })
      .catch(() => {});
  }
  const form = document.querySelector("#leadForm");
  const status = document.querySelector("#formStatus");
  const submit = document.querySelector("#submitLead");
  const planField = document.querySelector("#selectedPlan");
  const menuToggle = document.querySelector("#menuToggle");
  const menu = document.querySelector("#mainNav");
  const projectGrid = document.querySelector("#projectGrid");
  const projectDialog = document.querySelector("#projectDialog");
  const projectDialogContent = document.querySelector("#projectDialogContent");
  const siteTypeSelect = document.querySelector("#siteType");
  const siteTypeTrigger = document.querySelector("#siteTypeTrigger");
  const siteTypeDialog = document.querySelector("#siteTypeDialog");
  const siteTypeOptions = document.querySelector("#siteTypeOptions");
  const formStartedAt = form?.elements.formStartedAt;
  const idempotencyField = form?.elements.idempotencyKey;
  let isSubmitting = false;
  let formStartTracked = false;

  function trackEvent(event) {
    if (!navigator.sendBeacon) return;
    const payload = new Blob([JSON.stringify({ event, path: window.location.pathname })], { type: "application/json" });
    navigator.sendBeacon("/api/analytics/events", payload);
  }
  trackEvent("page_view");
  document.addEventListener("click", (event) => {
    if (event.target.closest("[data-hero-create-site],[data-contact-channel],.project-live-link")) trackEvent("cta_click");
    if (event.target.closest("[data-project-slug]")) trackEvent("project_view");
  });
  form?.addEventListener("focusin", () => {
    if (!formStartTracked) { formStartTracked = true; trackEvent("form_start"); }
  });

  const escapeHtml = (value) => String(value ?? "").replace(/[&<>"']/g, (char) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[char]);
  const safeUrl = (value) => {
    try {
      const url = new URL(value);
      return url.protocol === "https:" ? url.href : "";
    } catch { return ""; }
  };

  const locale = config.locale?.default;
  if (locale && config.locale?.supported?.includes(locale)) {
    document.documentElement.lang = locale;
    document.documentElement.dataset.locale = locale;
  }
  document.querySelector("#year").textContent = String(new Date().getFullYear());

  const demoWindow = document.querySelector("[data-demo-window]");
  const demoPanels = [...document.querySelectorAll("[data-demo-panel]")];
  const demoTabs = [...document.querySelectorAll("[data-demo-screen]")];
  const demoHint = document.querySelector("[data-demo-hint]");
  const demoHints = {
    design: () => t("demo.hint.design", "Главный экран NOIR COFFEE. Откройте меню или выберите экран сверху."),
    menu: () => t("demo.hint.menu", "Карточки меню — демонстрационные. Вернитесь на главную, чтобы изучить дизайн."),
    contacts: () => t("demo.hint.contacts", "Адрес и часы в демо — примеры. Кнопка ниже ведёт к форме VEBORA."),
    desktop: () => t("demo.hint.desktop", "Макет демонстрации открыт в режиме Desktop."),
    mobile: () => t("demo.hint.mobile", "Макет демонстрации перестроен для экрана смартфона."),
  };
  const setDemoScreen = (screen) => {
    if (!demoPanels.length) return;
    const selected = demoPanels.some((panel) => panel.dataset.demoPanel === screen) ? screen : "design";
    demoPanels.forEach((panel) => {
      const active = panel.dataset.demoPanel === selected;
      panel.hidden = !active;
      panel.classList.toggle("is-active", active);
    });
    demoTabs.forEach((tab) => {
      const active = tab.dataset.demoScreen === selected;
      tab.classList.toggle("is-active", active);
      tab.setAttribute("aria-selected", String(active));
      tab.tabIndex = active ? 0 : -1;
    });
    if (demoHint) demoHint.textContent = demoHints[selected]();
  };
  demoTabs.forEach((tab) => tab.addEventListener("click", () => setDemoScreen(tab.dataset.demoScreen)));
  demoTabs.forEach((tab) => tab.addEventListener("keydown", (event) => {
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    const current = demoTabs.indexOf(tab);
    const next = event.key === "Home" ? 0 : event.key === "End" ? demoTabs.length - 1
      : (current + (event.key === "ArrowRight" ? 1 : -1) + demoTabs.length) % demoTabs.length;
    demoTabs[next].focus();
    setDemoScreen(demoTabs[next].dataset.demoScreen);
  }));
  document.querySelectorAll("[data-demo-go]").forEach((button) => button.addEventListener("click", () => setDemoScreen(button.dataset.demoGo)));
  document.querySelectorAll("[data-demo-home]").forEach((button) => button.addEventListener("click", () => setDemoScreen("design")));
  document.querySelectorAll("[data-demo-device]").forEach((button) => button.addEventListener("click", () => {
    const mobile = button.dataset.demoDevice === "mobile";
    demoWindow?.classList.toggle("is-mobile", mobile);
    document.querySelectorAll("[data-demo-device]").forEach((option) => {
      const active = option === button;
      option.classList.toggle("is-active", active);
      option.setAttribute("aria-pressed", String(active));
    });
    if (demoHint) demoHint.textContent = demoHints[mobile ? "mobile" : "desktop"]();
  }));
  const exploreDemoLink = document.querySelector('.hero-actions a[href="#heroDemo"]');
  const demoToolbar = document.querySelector(".hero-demo-toolbar");
  let demoHighlightTimer;
  exploreDemoLink?.addEventListener("click", (event) => {
    event.preventDefault();
    heroScene?.scrollIntoView({ behavior: reduceMotion.matches ? "auto" : "smooth", block: "center" });
    if (!demoToolbar) return;
    window.clearTimeout(demoHighlightTimer);
    demoToolbar.classList.remove("is-highlighted");
    window.requestAnimationFrame(() => demoToolbar.classList.add("is-highlighted"));
    demoHighlightTimer = window.setTimeout(() => demoToolbar.classList.remove("is-highlighted"), 1250);
  });
  const goToDemoContactForm = (event) => {
    if (!form?.elements.task || !form.elements.task.value.trim()) {
      if (form?.elements.task) form.elements.task.value = "Хочу сайт для бизнеса в стиле интерактивного демо кофейни VEBORA.";
    }
    if (event.currentTarget.matches("[data-demo-contact-cta]")) setDemoScreen("contacts");
  };
  document.querySelectorAll("[data-demo-contact-cta], [data-hero-create-site]").forEach((link) => link.addEventListener("click", goToDemoContactForm));

  const heroCoffeeImage = document.querySelector("#heroCoffeeImage");
  const heroCoffeeFallback = document.querySelector("#heroCoffeeFallback");
  const showCoffeeFallback = () => {
    if (!heroCoffeeImage || !heroCoffeeFallback) return;
    heroCoffeeImage.hidden = true;
    heroCoffeeFallback.hidden = false;
  };
  heroCoffeeImage?.addEventListener("error", showCoffeeFallback, { once: true });
  if (heroCoffeeImage?.complete && !heroCoffeeImage.naturalWidth) showCoffeeFallback();

  const heroScene = document.querySelector("[data-hero-scene]");
  const heroTiltCard = heroScene?.querySelector("[data-hero-tilt]");
  const finePointer = window.matchMedia("(hover: hover) and (pointer: fine)");
  if (heroScene && heroTiltCard && finePointer.matches && !reduceMotion.matches) {
    let targetX = 0;
    let targetY = 0;
    let currentX = 0;
    let currentY = 0;
    let animationFrame = 0;

    const animateScene = () => {
      currentX += (targetX - currentX) * 0.14;
      currentY += (targetY - currentY) * 0.14;
      heroTiltCard.style.setProperty("--hero-tilt-x", `${(currentX * 2.8).toFixed(2)}deg`);
      heroTiltCard.style.setProperty("--hero-tilt-y", `${(currentY * -2.1).toFixed(2)}deg`);
      heroScene.style.setProperty("--scene-pointer-x", `${(50 + currentX * 28).toFixed(1)}%`);
      heroScene.style.setProperty("--scene-pointer-y", `${(45 + currentY * 24).toFixed(1)}%`);
      if (Math.abs(targetX - currentX) > 0.008 || Math.abs(targetY - currentY) > 0.008) {
        animationFrame = window.requestAnimationFrame(animateScene);
      } else {
        currentX = targetX;
        currentY = targetY;
        animationFrame = 0;
      }
    };
    const requestSceneFrame = () => {
      if (!animationFrame) animationFrame = window.requestAnimationFrame(animateScene);
    };
    const trackPointer = (event) => {
      if (event.pointerType !== "mouse") return;
      const bounds = heroScene.getBoundingClientRect();
      if (!bounds.width || !bounds.height) return;
      targetX = Math.max(-1, Math.min(1, ((event.clientX - bounds.left) / bounds.width - 0.5) * 2));
      targetY = Math.max(-1, Math.min(1, ((event.clientY - bounds.top) / bounds.height - 0.5) * 2));
      requestSceneFrame();
    };
    const resetScene = () => {
      targetX = 0;
      targetY = 0;
      requestSceneFrame();
    };
    heroScene.addEventListener("pointermove", trackPointer, { passive: true });
    heroScene.addEventListener("pointerleave", resetScene, { passive: true });
    heroScene.addEventListener("pointercancel", resetScene, { passive: true });
    window.addEventListener("blur", resetScene);
  }

  const siteTypeMedia = window.matchMedia("(max-width: 767.98px)");
  const canUseSiteTypeSheet = Boolean(siteTypeDialog && typeof siteTypeDialog.showModal === "function");
  const siteTypeDetails = {
    "Сайт для бизнеса": ["bi-building", "Сайт компании и её услуг"],
    "Лендинг": ["bi-window", "Одна страница для продукта или предложения"],
    "Сайт-визитка": ["bi-person", "Краткое представление человека или бизнеса"],
    "Многостраничный сайт": ["bi-files", "Несколько страниц: услуги, цены, работы, контакты"],
    "Портфолио": ["bi-briefcase", "Работы, навыки и личные проекты"],
    "Другое": ["bi-grid", "Нестандартный формат под вашу задачу"]
  };
  function renderSiteTypeOptions() {
    if (!siteTypeSelect || !siteTypeOptions) return;
    siteTypeOptions.replaceChildren();
    [...siteTypeSelect.options].filter((option) => option.value).forEach((option) => {
      const [iconName, description] = siteTypeDetails[option.value] || ["bi-window", "Формат сайта по вашей задаче"];
      const item = document.createElement("button");
      item.type = "button";
      item.className = "site-type-option";
      item.setAttribute("role", "option");
      item.setAttribute("aria-selected", String(option.value === siteTypeSelect.value));
      item.dataset.siteTypeValue = option.value;
      const icon = document.createElement("span");
      icon.className = "site-type-option-icon";
      icon.setAttribute("aria-hidden", "true");
      const glyph = document.createElement("i");
      glyph.className = `bi ${iconName}`;
      icon.append(glyph);
      const text = document.createElement("span");
      text.className = "site-type-option-copy";
      const title = document.createElement("strong");
      title.textContent = option.textContent;
      const note = document.createElement("small");
      note.textContent = description;
      text.append(title, note);
      const check = document.createElement("span");
      check.className = "site-type-option-check";
      check.setAttribute("aria-hidden", "true");
      check.innerHTML = '<i class="bi bi-check2"></i>';
      item.append(icon, text, check);
      siteTypeOptions.append(item);
    });
  }
  function syncSiteTypeControl() {
    if (!siteTypeSelect || !siteTypeTrigger) return;
    const useSheet = canUseSiteTypeSheet;
    document.querySelector("#siteTypeSelection").textContent = siteTypeSelect.selectedOptions[0]?.textContent || "Выберите формат";
    siteTypeTrigger.dataset.empty = String(!siteTypeSelect.value);
    siteTypeTrigger.hidden = !useSheet;
    siteTypeSelect.classList.toggle("site-type-native-hidden", useSheet);
    if (useSheet) {
      siteTypeSelect.setAttribute("aria-hidden", "true");
      siteTypeSelect.tabIndex = -1;
    } else {
      siteTypeSelect.removeAttribute("aria-hidden");
      siteTypeSelect.tabIndex = 0;
      if (siteTypeDialog.open) siteTypeDialog.close();
    }
  }
  function openSiteTypeSheet() {
    if (!canUseSiteTypeSheet || siteTypeTrigger.hidden) return;
    renderSiteTypeOptions();
    siteTypeTrigger.setAttribute("aria-expanded", "true");
    siteTypeDialog.showModal();
    if (!siteTypeMedia.matches) {
      const triggerRect = siteTypeTrigger.getBoundingClientRect();
      const popupWidth = Math.min(triggerRect.width, 360, window.innerWidth - 32);
      const left = Math.max(16, Math.min(triggerRect.left, window.innerWidth - popupWidth - 16));
      const estimatedHeight = Math.min(320, window.innerHeight - 32);
      const top = triggerRect.bottom + estimatedHeight <= window.innerHeight - 16
        ? triggerRect.bottom + 8
        : Math.max(16, triggerRect.top - estimatedHeight - 8);
      siteTypeDialog.style.left = `${left}px`;
      siteTypeDialog.style.top = `${top}px`;
      siteTypeDialog.style.width = `${popupWidth}px`;
      siteTypeDialog.style.maxHeight = `calc(100dvh - 32px)`;
    } else {
      siteTypeDialog.style.removeProperty("left");
      siteTypeDialog.style.removeProperty("top");
      siteTypeDialog.style.removeProperty("width");
      siteTypeDialog.style.removeProperty("max-height");
    }
    const selected = siteTypeOptions.querySelector('[aria-selected="true"]');
    (selected || siteTypeDialog.querySelector(".site-type-sheet-close"))?.focus();
  }
  function closeSiteTypeSheet() {
    if (siteTypeDialog.open) siteTypeDialog.close();
  }
  function chooseSiteType(value) {
    const option = [...siteTypeSelect.options].find((item) => item.value === value);
    if (!option) return;
    siteTypeSelect.value = value;
    siteTypeTrigger.dataset.empty = "false";
    siteTypeSelect.dispatchEvent(new Event("input", { bubbles: true }));
    siteTypeSelect.dispatchEvent(new Event("change", { bubbles: true }));
    siteTypeTrigger.classList.remove("is-invalid");
    siteTypeTrigger.setAttribute("aria-invalid", "false");
    document.querySelector("#siteTypeSelection").textContent = option.textContent;
    siteTypeOptions.querySelectorAll("[role=option]").forEach((item) => {
      item.setAttribute("aria-selected", String(item.dataset.siteTypeValue === value));
    });
    closeSiteTypeSheet();
  }
  renderSiteTypeOptions();
  syncSiteTypeControl();
  siteTypeMedia.addEventListener?.("change", syncSiteTypeControl);
  siteTypeTrigger?.addEventListener("click", openSiteTypeSheet);
  siteTypeDialog?.querySelector(".site-type-sheet-close")?.addEventListener("click", closeSiteTypeSheet);
  siteTypeSelect?.addEventListener("change", () => {
    document.querySelector("#siteTypeSelection").textContent = siteTypeSelect.selectedOptions[0]?.textContent || "Выберите формат";
    siteTypeTrigger.dataset.empty = String(!siteTypeSelect.value);
    siteTypeTrigger.classList.remove("is-invalid");
    siteTypeTrigger.setAttribute("aria-invalid", "false");
  });
  siteTypeDialog?.addEventListener("close", () => {
    siteTypeTrigger.setAttribute("aria-expanded", "false");
    if (!siteTypeTrigger.hidden) siteTypeTrigger.focus({ preventScroll: true });
  });
  siteTypeDialog?.addEventListener("click", (event) => {
    if (!event.target.closest?.(".site-type-sheet")) closeSiteTypeSheet();
  });
  siteTypeDialog?.addEventListener("keydown", (event) => {
    const items = [...siteTypeOptions.querySelectorAll("[role=option]")];
    const current = items.indexOf(document.activeElement);
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const direction = event.key === "ArrowDown" ? 1 : -1;
      items[(current + direction + items.length) % items.length]?.focus();
    } else if (event.key === "Home" || event.key === "End") {
      event.preventDefault();
      (event.key === "Home" ? items[0] : items.at(-1))?.focus();
    }
  });
  siteTypeOptions?.addEventListener("click", (event) => {
    const option = event.target.closest("[data-site-type-value]");
    if (option) chooseSiteType(option.dataset.siteTypeValue);
  });

  document.querySelectorAll("[data-price]").forEach((element) => {
    const amount = config.pricingUzs?.[element.dataset.price];
    if (typeof amount === "number" && Number.isFinite(amount) && amount > 0) {
      element.textContent = `от ${new Intl.NumberFormat("ru-RU").format(amount)} сум`;
    } else if (typeof amount === "string" && amount.trim()) {
      element.textContent = amount.trim();
    } else {
      element.textContent = "Стоимость по запросу";
    }
  });

  const visualMarkup = {
    atelier: '<div class="atelier-top" aria-hidden="true"><span>FORM / OBJECTS</span><span>CONCEPT / 01</span></div><div class="atelier-title" aria-hidden="true">Quiet<br><em>forms.</em></div><div class="atelier-vase vase-one" aria-hidden="true"></div><div class="atelier-vase vase-two" aria-hidden="true"></div><div class="atelier-caption" aria-hidden="true">MADE WITH INTENTION</div>',
    cafe: '<div class="cafe-menu" aria-hidden="true">SLOW MORNING<br>GOOD COFFEE</div><div class="coffee-cup" aria-hidden="true"><span></span></div><div class="cafe-bottom" aria-hidden="true">AURORA COFFEE / DEMO</div>',
    barber: '<div class="barber-mark" aria-hidden="true">CUT<br><i>THE</i><br>NOISE.</div><div class="barber-circle" aria-hidden="true"></div><div class="barber-small" aria-hidden="true">BARBER<br>STUDIO</div>',
    portrait: '<div class="portrait-kicker" aria-hidden="true">PORTFOLIO / VAIS</div><div class="portrait-title" aria-hidden="true">Made<br>to <span>matter.</span></div><div class="portrait-shape" aria-hidden="true"></div><div class="portrait-foot" aria-hidden="true">PERSONAL BRAND / DIGITAL PORTFOLIO</div>',
    autoform: '<div class="autoform-kicker" aria-hidden="true">AUTOFORM <span>DEMO PROJECT</span></div><div class="autoform-light" aria-hidden="true"></div><div class="autoform-car" aria-hidden="true"><span class="autoform-window"></span><span class="autoform-wheel autoform-wheel-left"></span><span class="autoform-wheel autoform-wheel-right"></span><span class="autoform-reflection"></span></div><div class="autoform-base" aria-hidden="true"><span>CARE · POLISH · PROTECT</span><b>01 / DETAILING STUDIO</b></div>',
    noire: '<div class="noire-kicker" aria-hidden="true">DINING · DEMO PROJECT</div><div class="noire-title" aria-hidden="true">NOIRÉ<span>.</span></div><div class="noire-orb" aria-hidden="true"></div><div class="noire-foot" aria-hidden="true">A RESTAURANT WEBSITE DEMO</div>'
  };

  function renderProjects() {
    if (!projectGrid || !Array.isArray(config.projects)) return;
    projectGrid.innerHTML = config.projects.map((project, index) => {
      const slug = escapeHtml(project.slug);
      const visual = ["atelier", "cafe", "barber", "portrait", "autoform", "noire"].includes(project.visual) ? project.visual : "atelier";
      const category = escapeHtml(project.category);
      const name = escapeHtml(project.name);
      const description = escapeHtml(project.description);
      const alt = escapeHtml(project.coverAlt);
      const isPortfolio = project.slug === "developer-portfolio";
      const siteHref = safeUrl(project.siteUrl || (isPortfolio ? config.portfolioUrl : ""));
      const projectType = escapeHtml(project.type || "Демо-проект");
      const liveLink = siteHref ? `<a class="project-live-link" href="${escapeHtml(siteHref)}" target="_blank" rel="noopener noreferrer">${escapeHtml(t("work.card.openSite", "Открыть сайт"))} <i class="bi bi-arrow-up-right" aria-hidden="true"></i></a>` : "";
      const cardActions = `<div class="project-actions">${liveLink}<button class="project-more" type="button" data-project-open="${slug}" aria-label="${escapeHtml(t("work.card.moreLabel", "Подробнее о проекте"))} ${name}">${escapeHtml(t("work.card.more", "Подробнее"))}</button></div>`;
      const cardTask = escapeHtml(project.cardTask || "");
      const cardSolution = escapeHtml(project.cardSolution || "");
      const summary = cardTask && cardSolution
        ? `<dl class="project-flow"><div><dt>${escapeHtml(t("work.card.task", "Задача"))}</dt><dd>${cardTask}</dd></div><div><dt>${escapeHtml(t("work.card.solution", "Решение"))}</dt><dd>${cardSolution}</dd></div></dl>`
        : `<p>${description}</p>`;
      const coverUrl = safeUrl(project.coverUrl || "");
      const visualContent = coverUrl ? `<img class="project-cover-image" src="${escapeHtml(coverUrl)}" alt="${alt}" loading="lazy" decoding="async">` : visualMarkup[visual];
      return `<div class="col-xl-4 col-lg-6 reveal is-visible"><article class="project-card project-${visual}" data-project-slug="${slug}">
        <div class="project-visual ${visual}-visual" ${coverUrl ? "" : `role="img" aria-label="${alt}"`}>${visualContent}</div>
        <div class="project-info"><div class="project-copy"><p class="project-category">${category}</p><h3>${name}</h3>${summary}</div>
          <span class="project-status">${projectType}</span>
          ${cardActions}
        </div></article></div>`;
    }).join("");
  }
  renderProjects();

  fetch("/api/projects", { headers: { Accept: "application/json" } }).then((response) => {
    if (!response.ok) throw new Error("Public projects unavailable");
    return response.json();
  }).then((payload) => {
    if (!Array.isArray(payload.items) || !payload.items.length) return;
    const defaults = new Map((config.projects || []).map((item) => [item.slug, item]));
    config.projects = payload.items.map((item) => {
      const fallback = defaults.get(item.slug) || {};
      const details = item.details || {};
      return { ...fallback, ...item, visual: details.visual || fallback.visual || "atelier", type: details.type || fallback.type || "Демо-проект", cardTask: details.cardTask || fallback.cardTask || "", cardSolution: details.cardSolution || fallback.cardSolution || "", coverAlt: details.coverAlt || fallback.coverAlt || `${item.name} — демо-проект`, objective: details.objective || fallback.objective || "", solution: details.solution || fallback.solution || "", features: details.features || fallback.features || [], stack: item.technologies || fallback.stack || [], note: details.note || fallback.note || "Демо-проект.", previewItems: details.previewItems || fallback.previewItems || [], siteUrl: item.siteUrl || fallback.siteUrl || "", demoUrl: item.demoUrl || fallback.demoUrl || "" };
    });
    renderProjects();
    window.refreshVeboraMotion?.();
  }).catch(() => {});

  fetch("/api/services", { headers: { Accept: "application/json" } }).then((response) => {
    if (!response.ok) throw new Error("Public services unavailable");
    return response.json();
  }).then((payload) => {
    if (!Array.isArray(payload.items) || !payload.items.length) return;
    const cards = [...document.querySelectorAll("#pricing .price-card")];
    cards.forEach((card, index) => {
      const service = payload.items[index];
      if (!service) { card.closest(".reveal")?.setAttribute("hidden", ""); return; }
      card.closest(".reveal")?.removeAttribute("hidden");
      const heading = card.querySelector("h3");
      const price = card.querySelector(".price-value");
      const description = card.querySelector(".price-desc");
      const included = card.querySelector(".price-includes");
      const list = card.querySelector("ul");
      if (heading) heading.textContent = service.name;
      if (price) price.textContent = service.priceUsd || service.priceDisplay || "Стоимость по запросу";
      if (description) description.textContent = service.description || "";
      if (included) { const strong = included.querySelector("strong"); included.replaceChildren(strong || document.createElement("strong"), document.createTextNode(` ${service.includedText || "Состав работ согласуется до начала проекта."}`)); }
      if (list) list.replaceChildren(...(service.features || []).map((feature) => { const item = document.createElement("li"); item.textContent = feature; return item; }));
      card.classList.toggle("price-featured", Boolean(service.isPopular));
    });
    window.refreshVeboraMotion?.();
  }).catch(() => {});

  fetch("/api/content", { headers: { Accept: "application/json" } }).then((response) => response.ok ? response.json() : null).then((payload) => {
    const entries = payload?.entries || {};
    document.querySelectorAll("[data-cms-key][data-cms-field]").forEach((target) => {
      const value = entries[target.dataset.cmsKey]?.[target.dataset.cmsField];
      if (typeof value === "string") target.textContent = value;
    });
    document.querySelectorAll("[data-cms-key][data-cms-href-field]").forEach((target) => {
      const value = entries[target.dataset.cmsKey]?.[target.dataset.cmsHrefField];
      if (typeof value === "string" && (/^#[A-Za-z][\w-]*$/.test(value) || safeUrl(value))) target.href = value;
    });
    document.querySelectorAll("img[data-cms-image-key]").forEach((target) => {
      const value = entries[target.dataset.cmsImageKey];
      const imageUrl = safeUrl(value?.imageUrl || "");
      if (imageUrl) target.src = imageUrl;
      const alt = value?.[target.dataset.cmsAltField || "alt"];
      if (typeof alt === "string") target.alt = alt;
    });
    const seo = entries["seo.home"];
    if (typeof seo?.seoTitle === "string") document.title = seo.seoTitle;
    if (typeof seo?.metaDescription === "string") {
      document.querySelector('meta[name="description"]')?.setAttribute("content", seo.metaDescription);
      document.querySelector('meta[property="og:description"]')?.setAttribute("content", seo.metaDescription);
      document.querySelector('meta[property="og:title"]')?.setAttribute("content", seo.seoTitle || document.title);
    }
  }).catch(() => {});

  function caseLink(label, value) {
    if (typeof value === "string" && /^#[A-Za-z][\w-]*$/.test(value) && document.getElementById(value.slice(1))) {
      return `<a class="case-link" href="${escapeHtml(value)}" data-case-anchor="${escapeHtml(value.slice(1))}"><strong>${escapeHtml(label)}:</strong> открыть превью <i class="bi bi-arrow-down" aria-hidden="true"></i></a>`;
    }
    const href = safeUrl(value);
    if (!href) return "";
    return `<a class="case-link" href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer"><strong>${escapeHtml(label)}:</strong> открыть <i class="bi bi-arrow-up-right" aria-hidden="true"></i></a>`;
  }

  function openProject(slug) {
    const project = config.projects?.find((item) => item.slug === slug);
    if (!project || !projectDialog || !projectDialogContent) return;
    const list = (items) => Array.isArray(items) ? items.map((item) => `<li>${escapeHtml(item)}</li>`).join("") : "";
    const stack = Array.isArray(project.stack) ? project.stack.map((item) => `<span class="tech-chip">${escapeHtml(item)}</span>`).join("") : "";
    const visual = ["atelier", "cafe", "barber", "portrait", "autoform", "noire"].includes(project.visual) ? project.visual : "atelier";
    const previewItems = list(project.previewItems);
    const features = list(project.features);
    projectDialogContent.innerHTML = `
      <p class="eyebrow">${escapeHtml(project.category)} · ${escapeHtml(project.type || "Демо-проект")}</p>
      <h2 id="projectDialogTitle">${escapeHtml(project.name)}</h2>
      <p class="case-lead">${escapeHtml(project.description)}</p>
      <div class="case-preview-layout">
        <div class="project-visual case-project-visual ${visual}-visual" role="img" aria-label="${escapeHtml(project.coverAlt)}">${project.coverUrl && safeUrl(project.coverUrl) ? `<img class="project-cover-image" src="${escapeHtml(safeUrl(project.coverUrl))}" alt="${escapeHtml(project.coverAlt)}">` : visualMarkup[visual]}</div>
        ${previewItems ? `<section class="case-preview-details"><h3>Что можно посмотреть</h3><ul class="case-preview-list">${previewItems}</ul></section>` : ""}
      </div>
      <div class="case-grid">
        ${project.objective ? `<section><h3>Задача</h3><p>${escapeHtml(project.objective)}</p></section>` : ""}
        ${project.solution ? `<section><h3>Решение</h3><p>${escapeHtml(project.solution)}</p></section>` : ""}
        ${features ? `<section><h3>Что сделано</h3><ul>${features}</ul></section>` : ""}
        ${stack ? `<section><h3>Технологии</h3><div class="tech-list">${stack}</div></section>` : ""}
      </div>
      <p class="case-honesty">${escapeHtml(project.note)}</p>
      <div class="case-links">${project.demoUrl && project.demoUrl !== project.siteUrl ? caseLink("Демо на этом сайте", project.demoUrl) : ""}${caseLink(`Сайт ${project.name}`, project.siteUrl || (project.slug === "developer-portfolio" ? config.portfolioUrl : ""))}${project.sourceUrl ? caseLink("Исходный код", project.sourceUrl) : ""}</div>`;
    projectDialog.showModal();
    projectDialog.querySelector(".case-close").focus();
  }

  projectGrid?.addEventListener("click", (event) => {
    // Ссылка «Открыть сайт» ведёт на сайт проекта и не должна дополнительно открывать окно.
    if (event.target.closest("a")) return;
    const card = event.target.closest("[data-project-open],[data-project-slug]");
    if (card) openProject(card.dataset.projectOpen || card.dataset.projectSlug);
  });
  projectDialog?.querySelector(".case-close")?.addEventListener("click", () => projectDialog.close());
  projectDialog?.addEventListener("click", (event) => {
    if (event.target === projectDialog) projectDialog.close();
  });
  projectDialogContent?.addEventListener("click", (event) => {
    const link = event.target.closest("[data-case-anchor]");
    if (!link) return;
    const target = document.getElementById(link.dataset.caseAnchor);
    if (!target) return;
    event.preventDefault();
    projectDialog.close();
    window.setTimeout(() => target.scrollIntoView({ behavior: reduceMotion.matches ? "auto" : "smooth", block: "start" }), 0);
  });

  const planSiteTypes = { START: "Сайт-визитка", PRO: "Лендинг", PREMIUM: "Многостраничный сайт" };
  document.querySelectorAll("[data-site-type]").forEach((link) => link.addEventListener("click", () => chooseSiteType(link.dataset.siteType)));
  document.querySelectorAll(".choose-plan").forEach((button) => button.addEventListener("click", () => {
    planField.value = button.dataset.plan;
    if (planSiteTypes[button.dataset.plan]) chooseSiteType(planSiteTypes[button.dataset.plan]);
    document.querySelector("#contact").scrollIntoView({ behavior: reduceMotion.matches ? "auto" : "smooth" });
    window.setTimeout(() => document.querySelector("#name").focus({ preventScroll: true }), reduceMotion.matches ? 0 : 350);
  }));

  // ===== Контакты: всё берётся из config.contacts. Пустое поле = канал не показывается. =====
  const contactsConfig = config.contacts || {};
  const telegramUrl = (() => {
    const raw = String(contactsConfig.telegram || "").trim();
    if (!raw) return "";
    const fromUrl = raw.match(/^https:\/\/t\.me\/([A-Za-z0-9_]{5,32})\/?$/);
    const nick = fromUrl ? fromUrl[1] : raw.replace(/^@/, "");
    return /^[A-Za-z0-9_]{5,32}$/.test(nick) ? `https://t.me/${nick}` : "";
  })();
  const phoneRaw = String(contactsConfig.phone || "").trim();
  const phoneE164 = phoneRaw.replace(/[^\d+]/g, "");
  const phoneHref = /^\+\d{9,15}$/.test(phoneE164) ? `tel:${phoneE164}` : "";
  const whatsappDigits = String(contactsConfig.whatsapp || "").replace(/\D/g, "");
  const whatsappUrl = /^\d{9,15}$/.test(whatsappDigits) ? `https://wa.me/${whatsappDigits}` : "";
  const emailRaw = String(contactsConfig.email || "").trim();
  const emailHref = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailRaw) ? `mailto:${emailRaw}` : "";
  const githubUrl = safeUrl(contactsConfig.github);
  const githubHref = githubUrl && new URL(githubUrl).hostname === "github.com" ? githubUrl : "";
  const instagramUrl = safeUrl(contactsConfig.instagram);
  const instagramHref = instagramUrl && ["instagram.com", "www.instagram.com"].includes(new URL(instagramUrl).hostname) ? instagramUrl : "";

  const channels = {
    telegram: telegramUrl && { href: telegramUrl, label: "Telegram", icon: "bi-telegram" },
    phone: phoneHref && { href: phoneHref, label: phoneRaw, icon: "bi-telephone" },
    whatsapp: whatsappUrl && { href: whatsappUrl, label: "WhatsApp", icon: "bi-whatsapp" },
    email: emailHref && { href: emailHref, label: emailRaw, icon: "bi-envelope" },
    github: githubHref && { href: githubHref, label: "GitHub", icon: "bi-github" },
    instagram: instagramHref && { href: instagramHref, label: "Instagram", icon: "bi-instagram" }
  };
  function makeContactLink(channel, key) {
    const link = document.createElement("a");
    link.href = channel.href;
    link.dataset.contactChannel = key;
    const icon = document.createElement("i");
    icon.className = `bi ${channel.icon}`;
    icon.setAttribute("aria-hidden", "true");
    link.append(icon, document.createTextNode(` ${channel.label}`));
    if (channel.href.startsWith("https:")) {
      link.target = "_blank";
      link.rel = "noopener noreferrer";
    }
    return link;
  }
  function renderContactLinks(selector, keys, emptyText = "") {
    const target = document.querySelector(selector);
    if (!target) return;
    const links = keys.filter((key) => channels[key]).map((key) => makeContactLink(channels[key], key));
    if (links.length) target.replaceChildren(...links);
    else if (emptyText) target.replaceChildren(Object.assign(document.createElement("p"), { className: "contact-links-empty", textContent: emptyText }));
    else target.replaceChildren();
    target.hidden = !links.length && !emptyText;
  }
  renderContactLinks("#contactLinks", ["telegram", "phone", "whatsapp", "email"], t("contact.direct.empty", "Укажите в форме удобный способ связи — напишу или позвоню именно туда."));
  if (!["telegram", "phone", "whatsapp", "email"].some((key) => channels[key])) {
    const directTitle = document.querySelector("#directContactTitle");
    if (directTitle) directTitle.textContent = t("contact.direct.titleNoChannels", "Что будет после заявки");
  }
  renderContactLinks("#developerLinks", ["telegram", "github"]);
  renderContactLinks("#footerLinks", ["telegram", "phone", "whatsapp", "email", "instagram", "github"]);
  const footerSocial = document.querySelector(".footer-social");
  if (footerSocial) footerSocial.hidden = !document.querySelector("#footerLinks a");

  const responseNote = document.querySelector("#responseNote");
  if (responseNote && typeof config.responseNote === "string") {
    responseNote.textContent = config.responseNote.trim();
    responseNote.hidden = !config.responseNote.trim();
  }

  // Плавающая кнопка Telegram (видна только на мобильных, см. .tg-float в CSS).
  const tgFloat = document.querySelector("#tgFloat");
  if (tgFloat && telegramUrl) {
    tgFloat.href = telegramUrl;
    tgFloat.target = "_blank";
    tgFloat.rel = "noopener noreferrer";
    tgFloat.dataset.contactChannel = "telegram";
    tgFloat.hidden = false;
    const contactSection = document.querySelector("#contact");
    if (contactSection && "IntersectionObserver" in window) {
      new IntersectionObserver(([entry]) => tgFloat.classList.toggle("is-tucked", entry.isIntersecting), { threshold: 0.05 }).observe(contactSection);
    }
  }

  // ===== Блок «Кто за студией» =====
  const owner = config.owner || {};
  const ownerName = typeof owner.name === "string" ? owner.name.trim() : "";
  const ownerNameEl = document.querySelector("#ownerName");
  const ownerRoleEl = document.querySelector("#ownerRole");
  const ownerAvatar = document.querySelector("#ownerAvatar");
  if (ownerName && ownerNameEl) {
    ownerNameEl.textContent = ownerName;
    if (ownerRoleEl && typeof owner.role === "string" && owner.role.trim()) {
      ownerRoleEl.textContent = owner.role.trim();
      ownerRoleEl.hidden = false;
    }
    if (ownerAvatar) ownerAvatar.textContent = ownerName.charAt(0).toUpperCase();
  }
  const ownerPhoto = typeof owner.photoUrl === "string" ? owner.photoUrl.trim() : "";
  const ownerPhotoSrc = /^\/[\w\-./]+\.(?:jpe?g|png|webp|avif)$/i.test(ownerPhoto) ? ownerPhoto : safeUrl(ownerPhoto);
  if (ownerAvatar && ownerPhotoSrc) {
    const monogram = ownerAvatar.textContent;
    const img = new Image();
    img.src = ownerPhotoSrc;
    img.alt = "";
    img.width = 160;
    img.height = 160;
    img.decoding = "async";
    img.addEventListener("error", () => { ownerAvatar.classList.remove("has-photo"); ownerAvatar.textContent = monogram; }, { once: true });
    ownerAvatar.classList.add("has-photo");
    ownerAvatar.replaceChildren(img);
  }

  // ===== Сроки и правки по тарифам (config.terms) =====
  const planTitles = { START: "Сайт-визитка", PRO: "Лендинг", PREMIUM: "Многостраничный сайт" };
  function renderTerms(selector, field) {
    const target = document.querySelector(selector);
    const lines = Object.entries(planTitles)
      .map(([plan, title]) => [title, String(config.terms?.[plan]?.[field] || "").trim()])
      .filter(([, value]) => value);
    if (!target || !lines.length) return;
    target.replaceChildren(...lines.map(([title, value]) => {
      const row = document.createElement("span");
      row.className = "terms-line";
      const name = document.createElement("strong");
      name.textContent = title;
      row.append(name, document.createTextNode(` — ${value}`));
      return row;
    }));
  }
  renderTerms("#termsDays", "days");
  renderTerms("#termsRevisions", "revisions");

  // ===== Отзывы: только реальные, опубликованные в админке =====
  fetch("/api/reviews", { headers: { Accept: "application/json" } }).then((response) => response.ok ? response.json() : null).then((payload) => {
    const items = Array.isArray(payload?.items) ? payload.items.filter((item) => item?.author_name && item?.body) : [];
    const section = document.querySelector("#reviews");
    const list = document.querySelector("#reviewsList");
    if (!items.length || !section || !list) return;
    list.replaceChildren(...items.slice(0, 6).map((item) => {
      const column = document.createElement("div");
      column.className = "col-md-6 col-lg-4";
      const card = document.createElement("figure");
      card.className = "review-card";
      const quote = document.createElement("blockquote");
      quote.textContent = item.body;
      const caption = document.createElement("figcaption");
      const source = safeUrl(item.source_url || "");
      if (source) {
        const link = Object.assign(document.createElement("a"), { href: source, target: "_blank", rel: "noopener noreferrer", textContent: item.author_name });
        caption.append(link);
      } else caption.textContent = item.author_name;
      card.append(quote, caption);
      column.append(card);
      return column;
    }));
    section.hidden = false;
    window.refreshVeboraMotion?.();
  }).catch(() => {});

  function setMenuOpen(open) {
    menuToggle.setAttribute("aria-expanded", String(open));
    menuToggle.setAttribute("aria-label", open ? "Закрыть меню" : "Открыть меню");
    menu.classList.toggle("show", open);
  }
  menuToggle.addEventListener("click", () => setMenuOpen(menuToggle.getAttribute("aria-expanded") !== "true"));
  document.querySelectorAll("#mainNav .nav-link").forEach((link) => link.addEventListener("click", () => setMenuOpen(false)));
  const sectionNavLinks = [...document.querySelectorAll('#mainNav .nav-link[href^="#"]')];
  const sectionTargets = sectionNavLinks.map((link) => document.querySelector(link.getAttribute("href"))).filter(Boolean);
  if ("IntersectionObserver" in window && sectionTargets.length) {
    const sectionObserver = new IntersectionObserver((entries) => {
      const current = entries.filter((entry) => entry.isIntersecting).sort((a, b) => b.intersectionRatio - a.intersectionRatio)[0];
      if (!current) return;
      const activeId = current.target.id;
      sectionNavLinks.forEach((link) => {
        const active = link.getAttribute("href") === `#${activeId}`;
        link.classList.toggle("active", active);
        if (active) link.setAttribute("aria-current", "location");
        else link.removeAttribute("aria-current");
      });
    }, { threshold: [0.1, 0.35, 0.6], rootMargin: "-18% 0px -62% 0px" });
    sectionTargets.forEach((section) => sectionObserver.observe(section));
  }
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && menuToggle.getAttribute("aria-expanded") === "true") setMenuOpen(false);
  });

  document.querySelectorAll(".accordion-button").forEach((button) => {
    button.setAttribute("aria-expanded", "false");
    button.addEventListener("click", () => {
      const panel = document.querySelector(button.getAttribute("data-bs-target"));
      const wasOpen = button.getAttribute("aria-expanded") === "true";
      document.querySelectorAll(".accordion-button").forEach((otherButton) => {
        otherButton.setAttribute("aria-expanded", "false");
        otherButton.classList.add("collapsed");
        document.querySelector(otherButton.getAttribute("data-bs-target"))?.classList.remove("show");
      });
      if (!wasOpen && panel) {
        button.setAttribute("aria-expanded", "true");
        button.classList.remove("collapsed");
        panel.classList.add("show");
      }
    });
  });

  // Появление блоков: сразу — лёгкий CSS-вариант через IntersectionObserver.
  // После загрузки страницы motion.js подгружает GSAP и забирает оставшиеся блоки.
  let revealObserver = null;
  if ("IntersectionObserver" in window && !reduceMotion.matches) {
    const observer = new IntersectionObserver((entries, currentObserver) => {
      entries.forEach((entry) => {
        if (entry.isIntersecting) {
          entry.target.classList.add("is-visible");
          currentObserver.unobserve(entry.target);
        }
      });
    }, { threshold: 0.12, rootMargin: "0px 0px -30px 0px" });
    document.querySelectorAll(".reveal:not(.is-visible)").forEach((element) => observer.observe(element));
    revealObserver = observer;
  } else {
    document.querySelectorAll(".reveal").forEach((element) => element.classList.add("is-visible"));
  }

  window.__veboraReady = true;
  // motion.js (defer) подхватит наблюдатель и при первой прокрутке переключится на GSAP.
  window.__veboraRevealObserver = revealObserver;

  const backTop = document.querySelector("#backTop");
  window.addEventListener("scroll", () => backTop.classList.toggle("visible", window.scrollY > 600), { passive: true });
  backTop.addEventListener("click", () => window.scrollTo({ top: 0, behavior: reduceMotion.matches ? "auto" : "smooth" }));

  form?.addEventListener("input", (event) => {
    if (event.target.matches(".form-control,.form-select")) event.target.classList.remove("is-invalid");
    if (event.target === siteTypeSelect) {
      siteTypeTrigger.classList.remove("is-invalid");
      siteTypeTrigger.setAttribute("aria-invalid", "false");
    }
  });

  formStartedAt.value = String(Date.now());
  if (idempotencyField && crypto.randomUUID) idempotencyField.value = crypto.randomUUID();
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (isSubmitting) return;
    status.className = "form-status";
    status.textContent = "";
    const required = [...form.querySelectorAll("[required]")];
    const contact = form.elements.contact.value.trim();
    let valid = form.checkValidity();
    required.forEach((field) => {
      if (!field.value.trim()) {
        field.classList.add("is-invalid");
        if (field === siteTypeSelect && !siteTypeTrigger.hidden) {
          siteTypeTrigger.classList.add("is-invalid");
          siteTypeTrigger.setAttribute("aria-invalid", "true");
        }
        valid = false;
      } else {
        field.classList.remove("is-invalid");
        if (field === siteTypeSelect) {
          siteTypeTrigger.classList.remove("is-invalid");
          siteTypeTrigger.setAttribute("aria-invalid", "false");
        }
      }
    });
    const contactField = form.elements.contact;
    if (contact && contact.includes("@") && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contact)) {
      contactField.classList.add("is-invalid");
      valid = false;
      contactField.nextElementSibling.textContent = "Проверьте email или укажите другой способ связи.";
    } else {
      contactField.nextElementSibling.textContent = "Укажите способ связи.";
    }
    if (!valid) {
      status.className = "form-status error";
      status.textContent = t("form.status.invalid", "Проверьте поля, отмеченные красным.");
      const firstInvalid = form.querySelector(":invalid");
      if (firstInvalid === siteTypeSelect && !siteTypeTrigger.hidden) siteTypeTrigger.focus();
      else firstInvalid?.focus();
      return;
    }
    const endpoint = typeof config.leadEndpoint === "string" ? config.leadEndpoint.trim() : "";
    if (!endpoint || !endpoint.startsWith("/api/")) {
      status.className = "form-status error";
      status.textContent = t("form.status.unavailable", "Форма временно недоступна. Напишите напрямую — контакты рядом с формой.");
      return;
    }

    isSubmitting = true;
    form.setAttribute("aria-busy", "true");
    submit.disabled = true;
    submit.innerHTML = `${escapeHtml(t("form.submit.sending", "Отправляем…"))} <span class="spinner-border spinner-border-sm" aria-hidden="true"></span>`;
    status.className = "form-status info";
    status.textContent = t("form.status.sending", "Отправляем заявку…");
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 15000);
    try {
      const response = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json", "Accept": "application/json" },
        body: JSON.stringify({
          name: form.elements.name.value.trim(),
          business: form.elements.business.value.trim(),
          siteType: form.elements.siteType.value,
          budget: form.elements.budget.value.trim(),
          task: form.elements.task.value.trim(),
          contact,
          plan: planField.value,
          website: form.elements.website.value.trim(),
          formStartedAt: Number(formStartedAt.value),
          idempotencyKey: idempotencyField?.value || ""
        }),
        signal: controller.signal
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok || result.success !== true || result.saved !== true) {
        const error = new Error(result.message || "Не удалось сохранить заявку.");
        error.status = response.status;
        throw error;
      }
      // Клиенту показываем только результат. Статус Telegram-уведомления виден в админке
      // и в логах, но не в интерфейсе: заявка уже сохранена в любом случае.
      status.className = "form-status success";
      status.textContent = t("form.status.success", "Спасибо! Заявка отправлена — скоро свяжусь с вами.");
      form.reset();
      planField.value = "";
      formStartedAt.value = String(Date.now());
      if (idempotencyField && crypto.randomUUID) idempotencyField.value = crypto.randomUUID();
      formStartTracked = false;
    } catch (error) {
      status.className = "form-status error";
      if (error.status === 429) status.textContent = t("form.status.rateLimited", "Слишком много попыток. Подождите минуту и попробуйте снова.");
      else if (error.status === 400) status.textContent = t("form.status.badRequest", "Проверьте данные формы и отправьте ещё раз.");
      else if (error.name === "AbortError") status.textContent = t("form.status.timeout", "Сервер не ответил вовремя. Проверьте соединение и попробуйте ещё раз.");
      else status.textContent = t("form.status.failed", "Не получилось отправить заявку. Попробуйте ещё раз или напишите напрямую — контакты рядом с формой.");
    } finally {
      window.clearTimeout(timeout);
      isSubmitting = false;
      form.removeAttribute("aria-busy");
      submit.disabled = false;
      submit.innerHTML = `${escapeHtml(t("form.submit", "Отправить заявку"))} <i class="bi bi-arrow-up-right" aria-hidden="true"></i>`;
    }
  });
})();
