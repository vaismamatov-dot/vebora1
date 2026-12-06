(() => {
  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
  const loginView = $("#loginView");
  const adminApp = $("#adminApp");
  const loginMessage = $("#loginMessage");
  let csrfToken = "";
  let currentView = "dashboard";
  let currentLeadId = "";
  let currentOffset = 0;
  let totalLeads = 0;
  const pageSize = 25;
  let toastTimer;
  let mfaTimer;
  let mfaExpiresAt = 0;
  let aiSupportMounted = false;

  const esc = (value) => String(value ?? "").replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
  const statusNames = { new: "Новая", in_progress: "В обработке", discussion: "Обсуждение", in_work: "В работе", completed: "Завершена", rejected: "Отклонена", pending: "На проверке", published: "Опубликован", hidden: "Скрыт", draft: "Черновик", archived: "Архив" };
  const date = (value) => { const parsed = new Date(value); return Number.isNaN(parsed.valueOf()) ? "—" : new Intl.DateTimeFormat("ru-RU", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }).format(parsed); };
  const plural = (n, words) => words[n % 10 === 1 && n % 100 !== 11 ? 0 : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 12 || n % 100 > 14) ? 1 : 2];

  function toast(message, error = false) {
    const node = $("#toast");
    node.textContent = message;
    node.style.borderColor = error ? "var(--danger)" : "var(--border)";
    node.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => node.classList.remove("show"), 3200);
  }

  async function api(path, options = {}) {
    const headers = new Headers(options.headers || {});
    const bodyIsForm = options.body instanceof FormData;
    if (options.body && !bodyIsForm && typeof options.body !== "string") {
      headers.set("Content-Type", "application/json");
      options.body = JSON.stringify(options.body);
    }
    if (csrfToken && ["POST", "PUT", "PATCH", "DELETE"].includes((options.method || "GET").toUpperCase())) headers.set("X-CSRF-Token", csrfToken);
    headers.set("Accept", "application/json");
    const response = await fetch(path, { credentials: "same-origin", ...options, headers });
    if (!response.ok) {
      const payload = await response.json().catch(() => ({}));
      if (payload.error === "admin_password_reset_required") throw new Error("Хеш пароля несовместим с Cloudflare. Задайте пароль заново через scripts/set-admin-password.mjs.");
      if (response.status === 401 && path !== "/api/admin/login") { showLogin(); throw new Error("Сессия завершена. Войдите снова."); }
      const messages = { admin_not_configured: "Пароль администратора ещё не настроен в Cloudflare.", telegram_mfa_not_configured: "Для входа требуется настройка Telegram 2FA владельцем Worker.", telegram_mfa_unavailable: "Не удалось отправить подтверждение в Telegram. Повторите позже.", mfa_not_configured: "Telegram 2FA ещё не настроена в Worker.", reauth_required: "Нужно снова подтвердить вход через Telegram: выйдите и войдите заново, затем повторите действие в течение 5 минут.", invalid_credentials: "Неверный логин или пароль.", too_many_attempts: "Слишком много попыток. Подождите 15 минут.", unauthorized: "Войдите в панель заново.", csrf_rejected: "Запрос не прошёл защиту CSRF. Обновите страницу.", media_storage_not_configured: "Хранилище изображений R2 не подключено.", storage_not_configured: "Хранилище не настроено." };
      throw new Error(messages[payload.error] || payload.message || `Ошибка запроса (${response.status}).`);
    }
    const type = response.headers.get("Content-Type") || "";
    return type.includes("application/json") ? response.json() : response;
  }

  function showLogin(message = "") {
    clearTimeout(mfaTimer);
    $("#credentialsFields").hidden = false;
    $("#telegramVerification").hidden = true;
    adminApp.hidden = true;
    loginView.hidden = false;
    loginMessage.textContent = message;
    setTimeout(() => $("#adminPassword").focus(), 0);
  }
  function showApp() { loginView.hidden = true; adminApp.hidden = false; }

  $("#loginForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    const button = $("#loginForm button[type=submit]");
    button.disabled = true;
    loginMessage.textContent = "Проверяю доступ…";
    try {
      const result = await api("/api/admin/login", { method: "POST", body: { username: $("#adminUsername").value, password: $("#adminPassword").value } });
      $("#adminPassword").value = "";
      if (result.requiresTelegram) {
        $("#credentialsFields").hidden = true;
        $("#telegramVerification").hidden = false;
        $("#matchingCode").textContent = result.matchingCode;
        mfaExpiresAt = new Date(result.expiresAt).getTime();
        loginMessage.textContent = "Ожидаю подтверждение владельца в Telegram…";
        $("#telegramVerification").focus();
        pollMfa();
      } else if (result.loginMethod === "password" && result.csrfToken) {
        csrfToken = result.csrfToken;
        $("#passwordOnlyNotice").hidden = false;
        showApp();
        await navigate(location.pathname.startsWith("/admin/ai-support") ? "ai-support" : "dashboard");
      } else throw new Error("Сервер вернул неизвестный режим входа.");
    } catch (error) {
      loginMessage.textContent = error.message === "Failed to fetch" ? "Не удалось соединиться с сервером." : error.message;
    } finally { button.disabled = false; }
  });

  async function pollMfa() {
    clearTimeout(mfaTimer);
    const seconds = Math.max(0, Math.ceil((mfaExpiresAt - Date.now()) / 1000));
    $("#mfaCountdown").textContent = `Запрос действует ещё ${seconds} сек.`;
    if (!seconds) { showLogin("Время подтверждения истекло. Введите логин и пароль заново."); return; }
    try {
      const result = await api("/api/admin/login/status", { method: "POST", body: {} });
      if (result.status === "approved" && result.csrfToken) {
        csrfToken = result.csrfToken;
        showApp();
        await navigate(location.pathname.startsWith("/admin/ai-support") ? "ai-support" : "dashboard");
        return;
      }
      if (["expired", "rejected", "cancelled"].includes(result.status)) { showLogin(result.status === "rejected" ? "Вход отклонён в Telegram." : "Запрос подтверждения завершён. Войдите снова."); return; }
      mfaTimer = setTimeout(pollMfa, 2000);
    } catch (error) { showLogin(error.message); }
  }
  $("#cancelMfa").addEventListener("click", async () => {
    clearTimeout(mfaTimer);
    try { await api("/api/admin/login/cancel", { method: "POST", body: {} }); } catch {}
    showLogin("Вход отменён.");
  });

  async function checkSession() {
    try {
      const session = await api("/api/admin/session");
      csrfToken = session.csrfToken;
      $("#passwordOnlyNotice").hidden = session.loginMethod !== "password";
      showApp();
      await navigate(location.pathname.startsWith("/admin/ai-support") ? "ai-support" : "dashboard");
    } catch { showLogin(); }
  }

  async function navigate(view) {
    if (!$(`[data-view="${view}"]`)) return;
    currentView = view;
    $$("[data-view]").forEach((section) => { section.hidden = section.dataset.view !== view; });
    $$("[data-nav]").forEach((button) => button.classList.toggle("active", button.dataset.nav === view));
    const active = $(`[data-nav="${view}"]`);
    $("#currentSection").textContent = active?.textContent.trim() || view;
    $("#sidebar").classList.remove("open");
    $("#menuToggle").setAttribute("aria-expanded", "false");
    if (view === "dashboard" || view === "analytics") await loadDashboard();
    if (view === "leads") await loadLeads();
    if (view === "projects") await loadRecords("projects");
    if (view === "services") await loadRecords("services");
    if (view === "reviews") await loadRecords("reviews");
    if (view === "content") await loadContent();
    if (view === "settings") await loadSettings();
    if (view === "ai-support" && window.VeboraAiSupport) {
      if (!aiSupportMounted) { window.VeboraAiSupport.mount($("#aiSupportView"), { api, toast }); aiSupportMounted = true; }
      await window.VeboraAiSupport.load();
    }
    const nextPath = view === "ai-support" ? (location.pathname.endsWith("/models") ? "/admin/ai-support/models" : "/admin/ai-support") : "/admin/";
    if (location.pathname !== nextPath) history.pushState({ view }, "", nextPath);
    $("#mainContent").focus({ preventScroll: true });
  }
  window.addEventListener("popstate", () => navigate(location.pathname.startsWith("/admin/ai-support") ? "ai-support" : "dashboard"));

  $$("[data-nav]").forEach((button) => button.addEventListener("click", () => navigate(button.dataset.nav)));
  $$('[data-go]').forEach((button) => button.addEventListener("click", () => navigate(button.dataset.go)));
  $("#menuToggle").addEventListener("click", () => {
    const open = $("#sidebar").classList.toggle("open");
    $("#menuToggle").setAttribute("aria-expanded", String(open));
  });
  $("#logoutButton").addEventListener("click", async () => {
    try { await api("/api/admin/logout", { method: "POST", body: {} }); } catch {}
    csrfToken = "";
    showLogin("Вы вышли из панели.");
  });
  $("#themeToggle").addEventListener("click", () => {
    const theme = document.documentElement.dataset.theme === "light" ? "dark" : "light";
    document.documentElement.dataset.theme = theme;
    try { localStorage.setItem("vebora-admin-theme", theme); } catch {}
  });
  try {
    const theme = localStorage.getItem("vebora-admin-theme");
    if (theme === "light" || theme === "dark") document.documentElement.dataset.theme = theme;
  } catch {}
  $("#globalSearch").addEventListener("keydown", (event) => {
    if (event.key === "Enter" && event.currentTarget.value.trim()) {
      navigate("leads").then(() => { $("#leadSearch").value = event.currentTarget.value; currentOffset = 0; loadLeads(); });
    }
  });

  async function loadDashboard() {
    try {
      const range = $("#dashboardRange").value;
      const data = await api(`/api/admin/dashboard?range=${encodeURIComponent(range)}`);
      const previous = Number(data.leads.previousPeriod || 0);
      const change = previous === 0 ? (data.leads.currentPeriod ? "Нет предыдущих данных" : "Нет данных за прошлый период") : `${Math.round((data.leads.currentPeriod - previous) / previous * 100)}% к прошлому периоду`;
      const cards = [
        ["Просмотры", data.analytics.connected ? data.analytics.pageViews : "Не подключено", "Просмотры страниц, не уникальные посетители"],
        ["Всего заявок", data.leads.total, "Сохранено в D1 · активные"],
        ["Новые заявки", data.leads.new, "Ожидают первого ответа"],
        ["Заявки за период", data.leads.currentPeriod, change],
      ];
      $("#dashboardStats").innerHTML = cards.map(([label, value, foot]) => `<article class="stat-card"><span>${esc(label)}</span><strong class="stat-value">${esc(value)}</strong><small class="stat-foot">${esc(foot)}</small></article>`).join("");
      $("#analyticsState").textContent = data.analytics.connected ? "События включены" : "Нет данных";
      drawChart($("#overviewChart"), data.analytics.daily, ["views", "leads"]);
      $("#recentLeads").innerHTML = data.recentLeads.length ? data.recentLeads.map((lead) => `<div class="recent-row"><b>${esc(lead.name)}</b><small>${esc(lead.site_type)} · ${esc(statusNames[lead.status] || lead.status)}</small><time>${esc(date(lead.created_at))}</time></div>`).join("") : '<div class="empty"><b>Заявок пока нет</b><p>Данные появятся после первого обращения.</p></div>';
      $("#integrations").innerHTML = Object.entries(data.integrations).map(([name, value]) => `<div class="integration-item ${value === "not_configured" ? "off" : ""}">${esc(({ d1: "База D1", telegram: "Telegram", r2: "Хранилище R2", analytics: "Аналитика" })[name] || name)}<b>${esc(({ connected: "Подключена", configured: "Настроен", not_configured: "Не настроено", first_party_events: "Включена" })[value] || value)}</b></div>`).join("");
      if (currentView === "analytics") renderAnalytics(data);
      const badge = $("#newLeadBadge"); badge.hidden = !data.leads.new;
      if (data.leads.new) badge.textContent = " ";
    } catch (error) { toast(error.message, true); }
  }
  function drawChart(container, daily, keys) {
    if (!daily?.length) { container.innerHTML = '<div class="empty"><b>Нет данных за выбранный период</b><p>События начнут отображаться после подключения аналитики и посещений сайта.</p></div>'; return; }
    const max = Math.max(1, ...daily.flatMap((item) => keys.map((key) => Number(item[key] || 0))));
    container.innerHTML = daily.map((item) => `<div class="chart-column"><div class="chart-bars">${keys.map((key) => `<span class="chart-bar ${key === "leads" ? "leads" : ""}" style="height:${Math.max(Number(item[key]) ? 4 : 1, Number(item[key] || 0) / max * 100)}%" title="${esc(key === "views" ? "Просмотры" : "Заявки")}: ${Number(item[key] || 0)}"></span>`).join("")}</div><small>${esc(String(item.day || "").slice(5))}</small></div>`).join("");
  }
  $("#dashboardRange").addEventListener("change", loadDashboard);
  $("#analyticsRange").addEventListener("change", loadDashboard);

  async function loadLeads() {
    try {
      const query = new URLSearchParams({ limit: pageSize, offset: currentOffset, q: $("#leadSearch").value.trim(), status: $("#leadStatus").value, archived: $("#showArchived").checked ? "1" : "0" });
      const data = await api(`/api/admin/leads?${query}`);
      totalLeads = data.total;
      $("#leadRows").innerHTML = data.items.map((lead) => `<tr><td><strong>${esc(lead.name)}</strong><small>${esc(lead.contact)}${lead.business ? ` · ${esc(lead.business)}` : ""}</small></td><td><strong>${esc(lead.site_type)}${lead.plan ? ` · ${esc(lead.plan)}` : ""}</strong><small>${esc(lead.task)}</small></td><td>${esc(date(lead.created_at))}<small>${esc(lead.source || "website")}</small></td><td><select class="status-select" data-status-lead="${esc(lead.id)}" aria-label="Статус ${esc(lead.name)}">${Object.entries(statusNames).filter(([key]) => ["new", "in_progress", "discussion", "in_work", "completed", "rejected"].includes(key)).map(([key, label]) => `<option value="${key}" ${lead.status === key ? "selected" : ""}>${label}</option>`).join("")}</select></td><td><div class="row-actions"><button class="tiny-button" data-note-lead="${esc(lead.id)}">Открыть</button><button class="tiny-button" data-archive-lead="${esc(lead.id)}">${lead.archived ? "Вернуть" : "Архив"}</button><button class="tiny-button danger" data-delete-lead="${esc(lead.id)}" aria-label="Удалить заявку ${esc(lead.name)}">Удалить</button></div></td></tr>`).join("");
      $("#leadEmpty").hidden = data.items.length !== 0;
      $("#leadPagination").innerHTML = `<span>Показано ${data.items.length ? currentOffset + 1 : 0}–${currentOffset + data.items.length} из ${totalLeads}</span><span><button class="tiny-button" id="leadPrev" ${currentOffset <= 0 ? "disabled" : ""}>← Назад</button> <button class="tiny-button" id="leadNext" ${currentOffset + pageSize >= totalLeads ? "disabled" : ""}>Дальше →</button></span>`;
    } catch (error) { toast(error.message, true); }
  }
  let leadSearchTimer;
  $("#leadSearch").addEventListener("input", () => { clearTimeout(leadSearchTimer); leadSearchTimer = setTimeout(() => { currentOffset = 0; loadLeads(); }, 250); });
  $("#leadStatus").addEventListener("change", () => { currentOffset = 0; loadLeads(); });
  $("#showArchived").addEventListener("change", () => { currentOffset = 0; loadLeads(); });
  $("#leadRows").addEventListener("change", async (event) => {
    const select = event.target.closest("[data-status-lead]"); if (!select) return;
    try { await api(`/api/admin/leads/${encodeURIComponent(select.dataset.statusLead)}`, { method: "PATCH", body: { status: select.value } }); toast("Статус заявки обновлён."); await loadLeads(); }
    catch (error) { toast(error.message, true); }
  });
  $("#leadPagination").addEventListener("click", async (event) => {
    const prev = event.target.closest("#leadPrev"); const next = event.target.closest("#leadNext");
    if (prev) { currentOffset = Math.max(0, currentOffset - pageSize); return loadLeads(); }
    if (next) { currentOffset += pageSize; return loadLeads(); }
  });
  $("#leadRows").addEventListener("click", async (event) => {
    const note = event.target.closest("[data-note-lead]");
    if (note) { currentLeadId = note.dataset.noteLead; return openLead(currentLeadId); }
    const archive = event.target.closest("[data-archive-lead]");
    if (archive) {
      const row = archive.closest("tr"); const archived = $("#showArchived").checked;
      const status = row.querySelector("[data-status-lead]").value;
      try { await api(`/api/admin/leads/${encodeURIComponent(archive.dataset.archiveLead)}`, { method: "PATCH", body: { archived: !archived } }); toast(archived ? "Заявка возвращена из архива." : "Заявка архивирована."); await loadLeads(); }
      catch (error) { toast(error.message, true); }
    }
    const remove = event.target.closest("[data-delete-lead]");
    if (remove && confirm("Удалить заявку и её заметки без возможности восстановления?")) {
      try { await api(`/api/admin/leads/${encodeURIComponent(remove.dataset.deleteLead)}`, { method: "DELETE", body: { confirmId: remove.dataset.deleteLead } }); toast("Заявка удалена."); await loadLeads(); }
      catch (error) { toast(error.message, true); }
    }
  });
  async function openLead(leadId) {
    try {
      const { lead, notes } = await api(`/api/admin/leads/${encodeURIComponent(leadId)}`);
      $("#leadDetail").innerHTML = [["Имя", lead.name], ["Контакт", lead.contact], ["Компания", lead.business || "—"], ["Тип сайта", lead.site_type], ["Бюджет", lead.budget || "—"], ["Дата", date(lead.created_at)], ["Описание", lead.task, true], ["Заметки", notes.map((item) => `${item.note} (${date(item.created_at)})`).join("\n") || "Пока нет", true]].map(([title, value, wide]) => `<div class="detail-cell ${wide ? "wide" : ""}"><small>${esc(title)}</small>${esc(value)}</div>`).join("");
      $("#leadDialog").showModal();
    } catch (error) { toast(error.message, true); }
  }
  $("#leadNoteForm").addEventListener("submit", async (event) => {
    event.preventDefault(); const input = $("#leadNoteForm textarea[name=note]"); const value = input.value.trim();
    if (!value) { $("#leadDialog").close(); return; }
    try { await api(`/api/admin/leads/${encodeURIComponent(currentLeadId)}/notes`, { method: "POST", body: { note: value } }); input.value = ""; toast("Внутренняя заметка добавлена."); await openLead(currentLeadId); }
    catch (error) { toast(error.message, true); }
  });
  $("#leadCancel").addEventListener("click", () => $("#leadDialog").close());

  function recordForm(kind, item = {}) {
    const fields = {
      projects: [
        ["name", "Название", "text", true], ["slug", "Slug (латиница)", "text", true], ["category", "Категория", "text"], ["description", "Описание", "textarea", true], ["siteUrl", "Ссылка на сайт", "url"], ["demoUrl", "Демо-ссылка", "url"], ["technologies", "Технологии, через запятую", "text"], ["status", "Статус", "status"], ["sortOrder", "Порядок", "number"], ["coverAssetId", "ID обложки (R2)", "text"], ["coverFile", "Загрузить обложку (JPEG, PNG, WebP, AVIF до 5 МБ)", "file"], ["details", "Детали (JSON: visual, coverAlt, objective, solution, features, note, previewItems)", "textarea"]
      ],
      services: [["name", "Название тарифа", "text", true], ["includedText", "Что включено", "textarea"], ["priceDisplay", "Текущая цена без изменений", "text"], ["priceUsd", "Новая цена USD (если подтверждена)", "text"], ["description", "Описание", "textarea"], ["features", "Возможности, через запятую", "text"], ["isPopular", "Популярный", "checkbox"], ["isVisible", "Видим на сайте", "checkbox"], ["sortOrder", "Порядок", "number"]],
      reviews: [["authorName", "Имя автора отзыва", "text", true], ["body", "Текст отзыва", "textarea", true], ["sourceUrl", "Ссылка на источник", "url"], ["status", "Статус модерации", "reviewStatus"]],
    }[kind];
    const dialog = $("#recordDialog"); const form = $("#recordForm");
    form.dataset.kind = kind; form.dataset.id = item.id || "";
    $("#dialogTitle").textContent = item.id ? "Редактировать запись" : "Новая запись";
    $("#dialogEyebrow").textContent = ({ projects: "CMS / PROJECT", services: "CMS / SERVICE", reviews: "MODERATION / REVIEW" })[kind];
    $("#dialogFields").innerHTML = fields.map(([key, label, type, required]) => {
      let value = item[key];
      if (key === "features" || key === "technologies") value = (item[key] || []).join(", ");
      if (key === "details") value = JSON.stringify(item.details || {}, null, 2);
      if (key === "isPopular" || key === "isVisible") return `<label class="check-field wide"><input name="${key}" type="checkbox" ${item[key] ? "checked" : ""}> ${esc(label)}</label>`;
      if (type === "status") return `<label>${esc(label)}<select name="${key}"><option value="draft" ${item.status === "draft" ? "selected" : ""}>Черновик</option><option value="published" ${item.status === "published" ? "selected" : ""}>Опубликован</option><option value="archived" ${item.status === "archived" ? "selected" : ""}>Архив</option></select></label>`;
      if (type === "reviewStatus") return `<label>${esc(label)}<select name="${key}"><option value="pending" ${item.status === "pending" ? "selected" : ""}>На проверке</option><option value="published" ${item.status === "published" ? "selected" : ""}>Опубликован</option><option value="hidden" ${item.status === "hidden" ? "selected" : ""}>Скрыт</option></select></label>`;
      const wide = type === "textarea" || type === "file";
      const valueString = type === "file" ? "" : String(value ?? "");
      return `<label class="${wide ? "wide" : ""}">${esc(label)}${type === "textarea" ? `<textarea name="${key}" rows="${key === "details" ? 6 : 3}" ${required ? "required" : ""}>${esc(valueString)}</textarea>` : `<input name="${key}" type="${type}" value="${esc(valueString)}" ${type === "number" ? "min=0 max=10000" : ""} ${required ? "required" : ""} ${type === "file" ? "accept=image/jpeg,image/png,image/webp,image/avif" : ""}>`}</label>`;
    }).join("");
    dialog.showModal();
  }

  function renderRecords(kind, items) {
    const target = $(`#${kind}List`); const empty = $(`#${kind}Empty`);
    empty.hidden = items.length > 0;
    if (!items.length) { target.replaceChildren(); return; }
    target.innerHTML = items.map((item) => {
      const title = item.name || item.author_name || "Без названия";
      const sub = kind === "projects" ? `${item.category} · ${item.siteUrl || "Ссылка не указана"}` : kind === "services" ? `${item.priceDisplay || "Цена не задана"}${item.priceUsd ? ` · ${item.priceUsd}` : ""} · ${item.isVisible ? "видим" : "черновик"}` : item.body;
      return `<div class="record-row"><div><h3>${esc(title)}</h3><p>${esc(sub)}</p><div class="record-meta"><span class="tag">${esc(statusNames[item.status] || item.status || "")}</span>${kind === "services" && item.priceUsd ? `<span class="tag">${esc(item.priceUsd)} USD</span>` : ""}</div></div><div class="row-actions"><button class="tiny-button" data-edit="${esc(item.id)}">Изменить</button>${kind === "reviews" && item.status !== "published" ? `<button class="tiny-button" data-review-publish="${esc(item.id)}">Опубликовать</button>` : ""}<button class="tiny-button danger" data-delete="${esc(item.id)}">Удалить</button></div></div>`;
    }).join("");
    target._items = items;
  }
  async function loadRecords(kind) {
    try { const data = await api(`/api/admin/${kind}`); renderRecords(kind, data.items); }
    catch (error) { toast(error.message, true); }
  }
  $$("[data-create]").filter((button) => ["projects", "services", "reviews"].includes(button.dataset.create)).forEach((button) => button.addEventListener("click", () => recordForm(button.dataset.create)));
  ["projects", "services", "reviews"].forEach((kind) => $(`#${kind}List`).addEventListener("click", async (event) => {
    const target = event.target; const items = event.currentTarget._items || [];
    const edit = target.closest("[data-edit]");
    if (edit) { const item = items.find((row) => row.id === edit.dataset.edit); if (item) recordForm(kind, item); return; }
    const remove = target.closest("[data-delete]");
    if (remove && confirm("Удалить эту запись?")) {
      try { await api(`/api/admin/${kind}/${encodeURIComponent(remove.dataset.delete)}`, { method: "DELETE", body: { confirmId: remove.dataset.delete } }); toast("Запись удалена."); await loadRecords(kind); }
      catch (error) { toast(error.message, true); }
    }
    const publish = target.closest("[data-review-publish]");
    if (publish) {
      const item = items.find((row) => row.id === publish.dataset.reviewPublish);
      if (item) { try { await api(`/api/admin/reviews/${encodeURIComponent(item.id)}`, { method: "PUT", body: { authorName: item.author_name, body: item.body, sourceUrl: item.source_url || "", status: "published" } }); toast("Отзыв опубликован."); await loadRecords("reviews"); } catch (error) { toast(error.message, true); } }
    }
  }));

  $("#recordForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = event.currentTarget; const kind = form.dataset.kind; const formData = new FormData(form); const body = Object.fromEntries(formData.entries());
    for (const key of ["isPopular", "isVisible"]) body[key] = form.elements[key]?.checked || false;
    if (kind === "projects") {
      body.sortOrder = Number(body.sortOrder || 0);
      body.technologies = String(body.technologies || "").split(",").map((x) => x.trim()).filter(Boolean);
      try { body.details = body.details ? JSON.parse(body.details) : {}; } catch { toast("Детали проекта должны быть корректным JSON.", true); return; }
      const file = form.elements.coverFile.files[0];
      if (file) {
        const upload = new FormData(); upload.set("file", file); upload.set("altText", body.details.coverAlt || body.name);
        try { const uploaded = await api("/api/admin/media/upload", { method: "POST", body: upload }); body.coverAssetId = uploaded.item.id; }
        catch (error) { toast(error.message, true); return; }
      }
      delete body.coverFile;
    }
    if (kind === "services") { body.sortOrder = Number(body.sortOrder || 0); body.features = String(body.features || "").split(",").map((x) => x.trim()).filter(Boolean); }
    const id = form.dataset.id;
    try { await api(`/api/admin/${kind}${id ? `/${encodeURIComponent(id)}` : ""}`, { method: id ? "PUT" : "POST", body }); $("#recordDialog").close(); toast("Изменения сохранены."); await loadRecords(kind); }
    catch (error) { toast(error.message, true); }
  });
  $("#dialogCancel").addEventListener("click", () => $("#recordDialog").close());

  async function loadContent() {
    try {
      const data = await api("/api/admin/content");
      const target = $("#contentList"); $("#contentEmpty").hidden = data.items.length > 0;
      target.innerHTML = data.items.map((item) => {
        const fields = Object.entries(item.draft || {});
        return `<article class="content-card" data-content-card="${esc(item.key)}"><header><div><p class="eyebrow">${item.published ? "ОПУБЛИКОВАНО" : "ЧЕРНОВИК"}</p><h2>${esc(item.key)}</h2></div><span class="tag">${item.publishedAt ? `Публикация ${esc(date(item.publishedAt))}` : "Не опубликовано"}</span></header><div class="content-fields">${fields.map(([key, value]) => `<label>${esc(key)}${String(value).length > 100 || ["description", "metaDescription"].includes(key) ? `<textarea name="${esc(key)}" rows="3">${esc(value)}</textarea>` : `<input name="${esc(key)}" value="${esc(value)}">`}</label>`).join("")}</div><div class="content-actions"><button class="small-button" data-preview-content="${esc(item.key)}">Предпросмотр</button><button class="small-button" data-save-content="${esc(item.key)}">Сохранить черновик</button><button class="small-button publish" data-publish-content="${esc(item.key)}">Опубликовать</button><button class="small-button" data-history="${esc(item.key)}">История</button></div><div class="content-preview" data-preview-box="${esc(item.key)}" hidden></div><div class="revision-box" data-history-box="${esc(item.key)}"></div></article>`;
      }).join("");
    } catch (error) { toast(error.message, true); }
  }
  $("#contentList").addEventListener("click", async (event) => {
    const preview = event.target.closest("[data-preview-content]"); const save = event.target.closest("[data-save-content]"); const publish = event.target.closest("[data-publish-content]"); const historyButton = event.target.closest("[data-history]");
    if (preview) {
      const card = $(`[data-content-card="${CSS.escape(preview.dataset.previewContent)}"]`);
      const value = Object.fromEntries([...card.querySelectorAll(".content-fields input,.content-fields textarea")].map((input) => [input.name, input.value]));
      const box = $(`[data-preview-box="${CSS.escape(preview.dataset.previewContent)}"]`);
      box.innerHTML = `<p class="eyebrow">ПРЕДПРОСМОТР ПОЛЕЙ</p>${value.title || value.titleLead ? `<h3>${esc(value.title || value.titleLead)} ${esc(value.titleAccent || "")}</h3>` : ""}${value.text ? `<p>${esc(value.text)}</p>` : ""}${value.description ? `<p>${esc(value.description)}</p>` : ""}${value.buttonText ? `<span class="tag">${esc(value.buttonText)}</span>` : ""}${value.imageUrl ? `<p>${esc(value.imageUrl)}</p>` : ""}`;
      box.hidden = !box.hidden;
      preview.textContent = box.hidden ? "Предпросмотр" : "Скрыть предпросмотр";
      return;
    }
    if (save || publish) {
      const key = (save || publish).dataset[save ? "saveContent" : "publishContent"];
      const card = $(`[data-content-card="${CSS.escape(key)}"]`);
      if (save) {
        const value = Object.fromEntries([...card.querySelectorAll(".content-fields input,.content-fields textarea")].map((input) => [input.name, input.value]));
        try { await api(`/api/admin/content/${encodeURIComponent(key)}`, { method: "PUT", body: value }); toast("Черновик сохранён."); }
        catch (error) { toast(error.message, true); }
      } else {
        if (!confirm("Опубликовать эти поля сайта?")) return;
        try { await api(`/api/admin/content/${encodeURIComponent(key)}/publish`, { method: "POST", body: {} }); toast("Контент опубликован."); await loadContent(); }
        catch (error) { toast(error.message, true); }
      }
    }
    if (historyButton) {
      const key = historyButton.dataset.history; const box = $(`[data-history-box="${CSS.escape(key)}"]`);
      try {
        const data = await api(`/api/admin/content/${encodeURIComponent(key)}/history`);
        box.innerHTML = data.items.length ? data.items.map((item) => `<div class="revision-row"><span>${esc(date(item.created_at))}</span><button class="small-button" data-restore="${item.id}" data-key="${esc(key)}">Восстановить</button></div>`).join("") : "<span class=muted>Ревизий пока нет.</span>";
        box.classList.toggle("open");
      } catch (error) { toast(error.message, true); }
    }
    const restore = event.target.closest("[data-restore]");
    if (restore && confirm("Восстановить эту версию как черновик?")) {
      try { await api(`/api/admin/content/${encodeURIComponent(restore.dataset.key)}/restore`, { method: "POST", body: { revisionId: Number(restore.dataset.restore) } }); toast("Версия восстановлена в черновик."); await loadContent(); }
      catch (error) { toast(error.message, true); }
    }
  });
  $("[data-create=content]").addEventListener("click", () => {
    const key = prompt("Ключ контента, например hero.description. Разрешённые поля: text, title, description, buttonText, buttonUrl, imageUrl, alt, seoTitle, metaDescription.");
    if (!key || !/^[a-z][a-z0-9.-]{1,79}$/.test(key)) return;
    const raw = prompt("Структурированные поля в JSON, например {\"text\":\"Текст\"}");
    if (!raw) return;
    let value; try { value = JSON.parse(raw); } catch { toast("Некорректный JSON.", true); return; }
    api(`/api/admin/content/${encodeURIComponent(key)}`, { method: "PUT", body: value }).then(() => { toast("Черновик создан."); loadContent(); }).catch((error) => toast(error.message, true));
  });

  async function loadSettings() {
    try {
      const data = await api("/api/admin/settings");
      for (const item of data.items) { const input = $("#settingsForm").elements[item.key]; if (input) input.value = item.value; }
    } catch (error) { toast(error.message, true); }
  }
  $("#settingsForm").addEventListener("submit", async (event) => {
    event.preventDefault();
    for (const [key, value] of new FormData(event.currentTarget).entries()) {
      try { await api("/api/admin/settings", { method: "PUT", body: { key, value } }); }
      catch (error) { toast(error.message, true); return; }
    }
    toast("SEO-настройки сохранены и применяются публичным сайтом.");
  });

  function renderAnalytics(data) {
    const c = data.analytics.counts || {};
    const rate = data.analytics.pageViews ? `${(Number(c.leadSuccesses || 0) / data.analytics.pageViews * 100).toFixed(1)}%` : "Нет данных";
    $("#analyticsStats").innerHTML = [["Просмотры страниц", data.analytics.pageViews, "Не уникальные посетители"], ["Просмотры проектов", c.projectViews || 0, "Открытие карточек проектов"], ["Нажатия CTA", c.ctaClicks || 0, "Нажатия на целевые кнопки"], ["Начала формы", c.formStarts || 0, "Без записи содержимого полей"], ["Просмотры → заявки", rate, "Заявки / просмотры страниц"]].map(([label, value, foot]) => `<article class="stat-card"><span>${esc(label)}</span><strong class="stat-value">${esc(value)}</strong><small class="stat-foot">${esc(foot)}</small></article>`).join("");
    drawChart($("#analyticsChart"), data.analytics.daily, ["views", "leads"]);
  }

  $("#exportLeads").addEventListener("click", async (event) => {
    event.preventDefault();
    try { const response = await fetch("/api/admin/leads/export.csv", { credentials: "same-origin", headers: { "X-CSRF-Token": csrfToken } }); if (!response.ok) throw new Error("Не удалось выгрузить CSV."); const blob = await response.blob(); const href = URL.createObjectURL(blob); const anchor = document.createElement("a"); anchor.href = href; anchor.download = "vebora-leads.csv"; anchor.click(); URL.revokeObjectURL(href); }
    catch (error) { toast(error.message, true); }
  });

  $("#recordDialog").addEventListener("click", (event) => { if (event.target === event.currentTarget) event.currentTarget.close(); });
  $("#leadDialog").addEventListener("click", (event) => { if (event.target === event.currentTarget) event.currentTarget.close(); });
  $$(".dialog-heading button").forEach((button) => { button.type = "button"; button.addEventListener("click", () => button.closest("dialog").close()); });
  checkSession();
})();
