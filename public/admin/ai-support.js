(() => {
  let host, api, notify, active = location.pathname.endsWith("/models") ? "models" : "overview", conversationOffset = 0, conversationTotal = 0, searchTimer;
  const pageSize = 25;
  const labels = { active: "Активен", open: "Активен", handoff: "Ждёт человека", closed: "Закрыт" };
  const esc = (value) => String(value ?? "").replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
  const number = (value) => new Intl.NumberFormat("ru-RU").format(Number(value) || 0);
  const money = (value) => value == null ? "Нет данных" : `$${Number(value).toFixed(4)}`;
  const date = (value) => { const parsed = new Date(value); return Number.isNaN(parsed.valueOf()) ? "—" : new Intl.DateTimeFormat("ru-RU", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }).format(parsed); };
  const $ = (selector) => host.querySelector(selector);
  const $$ = (selector) => [...host.querySelectorAll(selector)];
  const reasonLabels = { ai_disabled: "AI выключен", provider_not_configured: "Серверный ключ не настроен", model_not_configured: "Модель не указана", pricing_required: "Задайте расценки модели для контроля бюджета", configured: "Настроено", missing_secret: "Серверный ключ не настроен" };
  async function call(path, options) {
    try { return await api(`/api/admin/ai-support${path}`, options); }
    catch (error) {
      if (/reauth|повторн|полномоч/i.test(error.message)) throw new Error("Для изменения провайдера выйдите и снова войдите, затем сохраните настройки в течение 5 минут.");
      throw error;
    }
  }
  function renderError(error) { notify(error.message || "Не удалось загрузить данные AI-поддержки.", true); }
  function mount(container, options) {
    host = container; api = options.api; notify = options.toast;
    host.classList.add("ai-support-view");
    host.innerHTML = `<div class="page-heading"><div><p class="eyebrow">VEBORA / AI SUPPORT</p><h1>AI-поддержка</h1><p class="muted">Ответы на вопросы, обращения клиентов и контролируемый расход API.</p></div><span class="ai-status" id="aiGlobalStatus">Проверяем подключение</span></div>
      <div class="ai-tabs" role="tablist" aria-label="Разделы AI-поддержки">${[["overview", "Обзор"], ["conversations", "Диалоги"], ["settings", "AI настройки"], ["models", "Модели Gemini"], ["connection", "Подключение API"], ["knowledge", "База знаний"]].map(([key, label], i) => `<button type="button" role="tab" id="aiTab-${key}" aria-controls="aiPane-${key}" aria-selected="${active === key}" data-ai-tab="${key}" tabindex="${(active === key || (!location.pathname.endsWith("/models") && i === 0)) ? 0 : -1}">${label}</button>`).join("")}</div>
      <section id="aiPane-overview" data-ai-pane="overview" role="tabpanel" aria-labelledby="aiTab-overview"><div class="ai-stats" id="aiOverviewStats"></div><div class="ai-overview-grid"><article class="panel"><div class="panel-head"><div><h2>Расход сегодня</h2><p class="muted">Серверные лимиты учитывают запросы и резерв для ответа.</p></div><span class="tag" id="aiUsageDay">—</span></div><div id="aiUsage"></div></article><article class="panel"><div class="panel-head"><h2>Данные и приватность</h2></div><p class="muted" id="aiRetentionNote">Загрузка настроек…</p><p class="muted">История содержит сообщения посетителей. Используйте её только для ответа на обращение.</p><button class="small-button" data-ai-go="settings" type="button">Настроить лимиты →</button></article></div></section>
      <section id="aiPane-conversations" data-ai-pane="conversations" role="tabpanel" aria-labelledby="aiTab-conversations" hidden><article class="panel"><div class="ai-toolbar"><label class="search-input"><span aria-hidden="true">⌕</span><input id="aiConversationSearch" placeholder="Поиск в диалогах…" aria-label="Поиск диалогов"></label><select id="aiConversationStatus" aria-label="Статус диалога"><option value="">Все статусы</option><option value="active">Активные</option><option value="handoff">Ждут человека</option><option value="closed">Закрытые</option></select></div><div class="table-wrap"><table class="ai-table"><thead><tr><th>Диалог</th><th>Сообщения</th><th>Статус</th><th>Обновлён</th><th>Действия</th></tr></thead><tbody id="aiConversationRows"></tbody></table></div><div class="empty" id="aiConversationEmpty" hidden><b>Диалогов пока нет</b><p>Здесь появятся реальные обращения после согласия посетителя.</p></div><div class="ai-pagination" id="aiConversationPagination"></div></article></section>
      <section id="aiPane-settings" data-ai-pane="settings" role="tabpanel" aria-labelledby="aiTab-settings" hidden><article class="panel"><div class="panel-head"><div><h2>Поведение и лимиты</h2><p class="muted">Ключи API настраиваются через Cloudflare Secrets. Базовые правила безопасности не отключаются.</p></div></div><form id="aiSettingsForm" class="ai-form"><label class="ai-check ai-wide"><input name="enabled" type="checkbox"> Включить AI-консультанта на сайте</label><label>Провайдер<select name="provider"><option value="openai">OpenAI</option><option value="gemini">Google Gemini</option><option value="compatible">Совместимый API</option></select></label><label>Модель<input name="model" maxlength="120" placeholder="Точный ID модели провайдера"></label><label class="ai-wide">Дополнительный стиль общения<textarea name="behavior" rows="3" maxlength="1000" placeholder="Например: отвечать коротко, задавать по одному вопросу"></textarea><small>Уточняет тон. Не даёт модели прав менять CRM или раскрывать настройки.</small></label><label>Максимум токенов ответа<input name="maxOutputTokens" type="number" min="128" max="2048" required></label><label>Запросов в минуту<input name="requestLimitPerMinute" type="number" min="1" max="30" required></label><label>Запросов в день<input name="dailyRequestLimit" type="number" min="1" max="10000" required></label><label>Токенов в день<input name="dailyTokenLimit" type="number" min="1000" max="10000000" required></label><label>Дневной бюджет, USD<input name="dailyBudgetUsd" type="number" min="0" max="1000" step="0.0001" required></label><label>Хранить историю, дней<input name="retentionDays" type="number" min="1" max="90" required></label><label>Цена за 1 млн входных токенов, USD<input name="inputUsdPerMillion" type="number" min="0" max="1000" step="0.0001" placeholder="Из актуального тарифа провайдера"></label><label>Цена за 1 млн выходных токенов, USD<input name="outputUsdPerMillion" type="number" min="0" max="1000" step="0.0001" placeholder="Из актуального тарифа провайдера"></label><p class="ai-wide ai-help">Цены API вводит владелец по актуальному тарифу. Для Gemini fallback укажите максимальную ставку среди разрешённых моделей: дневной резерв покрывает число возможных попыток и использует эти значения как верхнюю оценку. Это не заменяет счёт провайдера. Для смены провайдера требуется повторный вход в админку.</p><div class="ai-wide"><button class="primary" type="submit">Сохранить настройки</button></div></form></article></section>
      <section id="aiPane-models" data-ai-pane="models" role="tabpanel" aria-labelledby="aiTab-models" hidden><article class="panel"><div class="panel-head"><div><h2>Маршрутизация Gemini</h2><p class="muted">Список моделей сверяется с официальным Gemini API. Квота и её остаток здесь не угадываются.</p><p class="ai-help" id="aiGeminiProviderNote"></p></div><button class="small-button" id="aiCheckGeminiModels" type="button">Проверить соединение</button></div><form id="aiGeminiModelsForm" class="ai-form"><label>Основная модель<select name="primaryModel">${["gemini-3.8-flash", "gemini-3.6-flash", "gemini-3.5-flash"].map((model) => `<option value="${model}">${model}</option>`).join("")}</select></label><label class="ai-check"><input name="fallbackEnabled" type="checkbox"> Включить автоматический fallback</label><label>Резерв №1<select name="priority1">${["gemini-3.8-flash", "gemini-3.6-flash", "gemini-3.5-flash"].map((model) => `<option value="${model}">${model}</option>`).join("")}</select></label><label>Резерв №2<select name="priority2">${["gemini-3.8-flash", "gemini-3.6-flash", "gemini-3.5-flash"].map((model) => `<option value="${model}">${model}</option>`).join("")}</select></label><div class="ai-wide" id="aiGeminiAvailability"></div><p class="ai-wide ai-help">При бюджете учитывается резерв на повторные попытки. Для денежной оценки укажите ставки, покрывающие все разрешённые модели Gemini, в разделе «AI настройки».</p><div class="ai-wide"><button class="primary" type="submit">Сохранить маршрутизацию</button></div></form></article><article class="panel"><div class="panel-head"><div><h2>Состояние и использование моделей</h2><p class="muted">Использование рассчитано по успешным ответам в локальной базе AI.</p></div></div><div id="aiGeminiCheckResult" class="ai-test-result" role="status" hidden></div><div class="table-wrap"><table class="ai-table"><thead><tr><th>Модель</th><th>Доступность</th><th>Запросы</th><th>Токены</th><th>Последняя ошибка</th></tr></thead><tbody id="aiGeminiModelRows"></tbody></table></div><p class="ai-help">Google API не сообщает точную оставшуюся квоту в этом ответе. Для лимитов проекта откройте Google AI Studio.</p></article></section>
      <section id="aiPane-connection" data-ai-pane="connection" role="tabpanel" aria-labelledby="aiTab-connection" hidden><div class="ai-overview-grid"><article class="panel"><div class="panel-head"><h2>Серверное подключение</h2></div><div id="aiConnection"></div><p class="ai-help">Секрет нельзя посмотреть или изменить в этой панели. Для подключения и ротации используйте Cloudflare Worker → Settings → Variables and Secrets или Wrangler.</p><pre class="ai-command"><code id="aiSecretCommand">npx wrangler secret put OPENAI_API_KEY</code></pre><p class="ai-help">Для совместимого API задайте серверный AI_COMPATIBLE_BASE_URL. После замены или удаления секрета перезапустите preview либо выпустите Worker по согласованной процедуре.</p><button class="small-button" id="aiRefreshConnection" type="button">Обновить статус</button></article><article class="panel"><div class="panel-head"><div><h2>Проверка соединения</h2><p class="muted">Реальный запрос к модели. Учитывается в лимитах и расходе API.</p></div></div><form id="aiTestForm" class="ai-test-form"><label for="aiTestMessage">Проверочный вопрос</label><textarea id="aiTestMessage" maxlength="2000" rows="3" required>Какие сайты создаёт VEBORA?</textarea><button class="primary" type="submit">Проверить ответ</button></form><div class="ai-test-result" id="aiTestResult" role="status" hidden></div></article></div></section>
      <section id="aiPane-knowledge" data-ai-pane="knowledge" role="tabpanel" aria-labelledby="aiTab-knowledge" hidden><div class="ai-knowledge-intro"><div><h2>Подтверждённые факты</h2><p class="muted">Опубликованные услуги, тарифы, проекты и CMS подключаются автоматически. Дополнительные FAQ и правила редактируются здесь.</p></div><button class="primary" id="aiAddKnowledge" type="button">Добавить запись +</button></div><article class="panel ai-knowledge-preview"><form id="aiKnowledgePreviewForm"><label for="aiKnowledgeQuery">Какие источники найдёт консультант?</label><div><input id="aiKnowledgeQuery" maxlength="1000" placeholder="Например: сколько стоит сайт" required><button class="small-button" type="submit">Найти источники</button><button class="small-button" id="aiKnowledgeTest" type="button">Проверить ответ AI</button></div></form><p class="ai-help">Проверка ответа выполняет реальный запрос к модели и учитывается в лимитах и расходе API.</p><div id="aiKnowledgePreviewResults"></div><div class="ai-test-result" id="aiKnowledgeAnswer" role="status" hidden></div></article><article class="panel"><div id="aiKnowledgeList" class="ai-knowledge-list"></div><div class="empty" id="aiKnowledgeEmpty" hidden>Дополнительных записей пока нет.</div></article></section>
      <dialog id="aiConversationDialog" class="record-dialog ai-conversation-dialog"><div class="dialog-heading"><div><p class="eyebrow">AI / CONVERSATION</p><h2>История диалога</h2></div><button class="icon-button" type="button" data-close-ai-dialog aria-label="Закрыть диалог">×</button></div><div id="aiConversationMeta" class="ai-help"></div><div class="ai-history" id="aiConversationMessages"></div><div class="dialog-actions"><button class="secondary" type="button" data-close-ai-dialog>Закрыть</button></div></dialog>
      <dialog id="aiKnowledgeDialog" class="record-dialog"><form id="aiKnowledgeForm"><div class="dialog-heading"><div><p class="eyebrow">AI / KNOWLEDGE</p><h2 id="aiKnowledgeDialogTitle">Запись базы знаний</h2></div><button class="icon-button" type="button" data-close-ai-dialog aria-label="Закрыть редактор">×</button></div><label>Заголовок<input name="title" maxlength="150" required></label><label>Категория<input name="category" maxlength="40" placeholder="FAQ, процесс, контакты…" required></label><label>Подтверждённая информация<textarea name="body" maxlength="6000" rows="7" required></textarea></label><label class="ai-check"><input name="enabled" type="checkbox" checked> Использовать в ответах</label><div class="dialog-actions"><button class="secondary" type="button" data-close-ai-dialog>Отмена</button><button class="primary" type="submit">Сохранить запись</button></div></form></dialog>`;
    $(".ai-tabs").addEventListener("click", (event) => { const button = event.target.closest("[data-ai-tab]"); if (button) selectTab(button.dataset.aiTab); });
    $(".ai-tabs").addEventListener("keydown", (event) => {
      const tabs = $$("[data-ai-tab]"); const index = tabs.indexOf(document.activeElement);
      if (index < 0 || !["ArrowRight", "ArrowLeft", "Home", "End"].includes(event.key)) return;
      event.preventDefault(); const target = event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1 : (index + (event.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length; tabs[target].focus(); selectTab(tabs[target].dataset.aiTab);
    });
    $$("[data-ai-go]").forEach((button) => button.addEventListener("click", () => selectTab(button.dataset.aiGo)));
    $("#aiConversationSearch").addEventListener("input", () => { clearTimeout(searchTimer); searchTimer = setTimeout(() => { conversationOffset = 0; loadConversations(); }, 250); });
    $("#aiConversationStatus").addEventListener("change", () => { conversationOffset = 0; loadConversations(); });
    $("#aiConversationPagination").addEventListener("click", (event) => { if (event.target.closest("[data-ai-prev]")) conversationOffset = Math.max(0, conversationOffset - pageSize); else if (event.target.closest("[data-ai-next]")) conversationOffset += pageSize; else return; loadConversations(); });
    $("#aiConversationRows").addEventListener("click", async (event) => {
      const button = event.target.closest("button"); if (!button) return;
      if (button.dataset.aiOpen) return openConversation(button.dataset.aiOpen);
      if (button.dataset.aiDelete && confirm("Удалить историю этого диалога без возможности восстановления?")) {
        try { await call(`/conversations/${encodeURIComponent(button.dataset.aiDelete)}`, { method: "DELETE", body: { confirmId: button.dataset.aiDelete } }); notify("История диалога удалена."); await loadConversations(); } catch (error) { renderError(error); }
      }
    });
    $("#aiConversationRows").addEventListener("change", async (event) => {
      const select = event.target.closest("[data-ai-status]"); if (!select) return;
      try { await call(`/conversations/${encodeURIComponent(select.dataset.aiStatus)}`, { method: "PATCH", body: { status: select.value } }); notify("Статус диалога обновлён."); } catch (error) { renderError(error); await loadConversations(); }
    });
    $("#aiSettingsForm").addEventListener("submit", saveSettings);
    $("#aiGeminiModelsForm").addEventListener("submit", saveGeminiModels);
    $("#aiCheckGeminiModels").addEventListener("click", checkGeminiModels);
    $("#aiRefreshConnection").addEventListener("click", loadSettings);
    $("#aiTestForm").addEventListener("submit", testConnection);
    $("#aiAddKnowledge").addEventListener("click", () => editKnowledge());
    $("#aiKnowledgeList").addEventListener("click", async (event) => {
      const edit = event.target.closest("[data-ai-edit-knowledge]"); if (edit) { const item = $("#aiKnowledgeList")._items?.find((row) => row.id === edit.dataset.aiEditKnowledge); return editKnowledge(item); }
      const remove = event.target.closest("[data-ai-delete-knowledge]");
      if (remove && confirm("Удалить эту запись из базы знаний?")) { try { await call(`/knowledge/${encodeURIComponent(remove.dataset.aiDeleteKnowledge)}`, { method: "DELETE", body: { confirmId: remove.dataset.aiDeleteKnowledge } }); notify("Запись удалена."); await loadKnowledge(); } catch (error) { renderError(error); } }
    });
    $("#aiKnowledgeForm").addEventListener("submit", saveKnowledge);
    $("#aiKnowledgePreviewForm").addEventListener("submit", previewKnowledge);
    $("#aiKnowledgeTest").addEventListener("click", previewKnowledgeAnswer);
    $$("[data-close-ai-dialog]").forEach((button) => button.addEventListener("click", () => button.closest("dialog").close()));
    $$("dialog").forEach((dialog) => dialog.addEventListener("click", (event) => { if (event.target === dialog) dialog.close(); }));
    $$('[data-ai-tab]').forEach((button) => { const selected = button.dataset.aiTab === active; button.setAttribute("aria-selected", String(selected)); button.tabIndex = selected ? 0 : -1; });
    $$('[data-ai-pane]').forEach((pane) => { pane.hidden = pane.dataset.aiPane !== active; });
  }
  async function selectTab(name) {
    active = name;
    const targetPath = name === "models" ? "/admin/ai-support/models" : "/admin/ai-support";
    if (location.pathname !== targetPath) history.pushState({ view: "ai-support" }, "", targetPath);
    $$("[data-ai-tab]").forEach((button) => { const selected = button.dataset.aiTab === name; button.setAttribute("aria-selected", String(selected)); button.tabIndex = selected ? 0 : -1; });
    $$("[data-ai-pane]").forEach((pane) => { pane.hidden = pane.dataset.aiPane !== name; });
    await load();
  }
  async function load() {
    if (!host) return;
    if (location.pathname.endsWith("/models")) active = "models";
    else if (location.pathname.startsWith("/admin/ai-support") && active === "models") active = "overview";
    $$('[data-ai-tab]').forEach((button) => { const selected = button.dataset.aiTab === active; button.setAttribute("aria-selected", String(selected)); button.tabIndex = selected ? 0 : -1; });
    $$('[data-ai-pane]').forEach((pane) => { pane.hidden = pane.dataset.aiPane !== active; });
    if (active === "overview") await loadOverview();
    if (active === "conversations") await loadConversations();
    if (["settings", "connection"].includes(active)) await loadSettings();
    if (active === "models") await loadGeminiModels();
    if (active === "knowledge") await loadKnowledge();
  }
  async function loadOverview() {
    try {
      const data = await call("/overview");
      const settings = data.settings || {};
      $("#aiGlobalStatus").textContent = settings.enabled ? "Консультант включён" : "Консультант выключен";
      $("#aiGlobalStatus").classList.toggle("is-on", Boolean(settings.enabled));
      $("#aiOverviewStats").innerHTML = [["Диалоги", number(data.conversations), "За срок хранения"], ["Сообщения", number(data.messages), "Посетители и AI"], ["Заявки из AI", number(data.leads), "Подтверждены посетителем"], ["Токены", number(data.totalTokens), `${number(data.inputTokens)} вход · ${number(data.outputTokens)} выход`], ["Оценка расхода", data.costKnown ? money(data.estimatedCostUsd) : "Нет данных", "По заданным тарифам API"]].map(([title, value, foot]) => `<article class="stat-card"><span>${esc(title)}</span><strong class="stat-value">${esc(value)}</strong><small class="stat-foot">${esc(foot)}</small></article>`).join("");
      const usage = data.usage || {};
      $("#aiUsageDay").textContent = usage.day || "UTC";
      $("#aiUsage").innerHTML = [["Запросы", usage.requests, settings.dailyRequestLimit], ["Токены (с резервом)", usage.reservedTokens, settings.dailyTokenLimit]].map(([title, value, limit]) => `<div class="ai-usage-row"><span>${esc(title)}</span><b>${number(value)} / ${number(limit)}</b><progress max="${Math.max(1, Number(limit) || 1)}" value="${Number(value) || 0}" aria-label="${esc(title)}"></progress></div>`).join("") + `<div class="ai-usage-cost"><span>Бюджет с резервом</span><b>${money(usage.reservedUsd)} / ${money(settings.dailyBudgetUsd)}</b></div>`;
      $("#aiRetentionNote").textContent = `Сообщения хранятся до ${Number(settings.retentionDays) || 30} дней. Старые диалоги удаляются при серверной очистке. Удаление доступно и вручную.`;
    } catch (error) { renderError(error); }
  }
  async function loadConversations() {
    try {
      const params = new URLSearchParams({ q: $("#aiConversationSearch").value.trim(), status: $("#aiConversationStatus").value, limit: String(pageSize), offset: String(conversationOffset) });
      const data = await call(`/conversations?${params}`); const items = data.items || []; conversationTotal = Number(data.total ?? items.length);
      $("#aiConversationEmpty").hidden = Boolean(items.length);
      $("#aiConversationRows").innerHTML = items.map((item) => `<tr><td><strong>${esc(item.preview || "Диалог без сообщений")}</strong><small>${esc(item.id)} · ${esc(item.locale || "ru")}</small></td><td>${number(item.message_count)}</td><td><select data-ai-status="${esc(item.id)}" aria-label="Статус диалога ${esc(item.id)}">${["active", "handoff", "closed"].map((value) => `<option value="${value}" ${item.status === value || value === "active" && item.status === "open" ? "selected" : ""}>${labels[value]}</option>`).join("")}</select></td><td>${esc(date(item.updated_at))}</td><td><div class="row-actions"><button class="tiny-button" type="button" data-ai-open="${esc(item.id)}">Открыть</button><button class="tiny-button danger" type="button" data-ai-delete="${esc(item.id)}">Удалить</button></div></td></tr>`).join("");
      $("#aiConversationPagination").innerHTML = `<span>${items.length ? conversationOffset + 1 : 0}–${conversationOffset + items.length} из ${conversationTotal}</span><span><button class="tiny-button" data-ai-prev ${conversationOffset <= 0 ? "disabled" : ""} type="button">← Назад</button> <button class="tiny-button" data-ai-next ${conversationOffset + items.length >= conversationTotal ? "disabled" : ""} type="button">Дальше →</button></span>`;
    } catch (error) { renderError(error); }
  }
  async function openConversation(id) {
    try {
      const data = await call(`/conversations/${encodeURIComponent(id)}`);
      $("#aiConversationMeta").textContent = `${data.conversation.id} · ${labels[data.conversation.status] || data.conversation.status} · ${date(data.conversation.created_at)}`;
      $("#aiConversationMessages").innerHTML = (data.messages || []).length ? data.messages.map((message) => `<article class="ai-history-message ai-role-${message.role === "user" ? "user" : "assistant"}"><header><b>${message.role === "user" ? "Посетитель" : "VEBORA Assistant · AI"}</b><time>${esc(date(message.created_at))}</time></header><p>${esc(message.content)}</p></article>`).join("") : '<div class="empty">Сообщений пока нет.</div>';
      $("#aiConversationDialog").showModal();
    } catch (error) { renderError(error); }
  }
  async function loadSettings() {
    try {
      const data = await call("/settings");
      const form = $("#aiSettingsForm");
      for (const [key, value] of Object.entries(data.settings || {})) { const input = form.elements[key]; if (!input) continue; if (input.type === "checkbox") input.checked = Boolean(value); else input.value = value == null ? "" : value; }
      const configured = Boolean(data.connection?.configured);
      $("#aiGlobalStatus").textContent = configured ? "Серверный ключ настроен" : "Требуется настройка";
      $("#aiGlobalStatus").classList.toggle("is-on", configured);
      $("#aiConnection").innerHTML = `<span class="ai-status ${configured ? "is-on" : ""}">${configured ? "Ключ настроен на сервере" : esc(reasonLabels[data.connection?.reason] || "Серверный ключ не настроен")}</span><dl class="ai-connection-details"><dt>Провайдер</dt><dd>${esc(data.settings?.provider || "—")}</dd><dt>Модель</dt><dd>${esc(data.settings?.model || "Не выбрана")}</dd><dt>Имя секрета</dt><dd>${esc(data.connection?.secretName || "Не определено")}</dd></dl>`;
      $("#aiSecretCommand").textContent = `npx wrangler secret put ${data.connection?.secretName || "OPENAI_API_KEY"}`;
    } catch (error) { renderError(error); }
  }
  async function saveSettings(event) {
    event.preventDefault(); const form = event.currentTarget; const button = form.querySelector("button[type=submit]"); button.disabled = true;
    const values = Object.fromEntries(new FormData(form).entries()); values.enabled = form.elements.enabled.checked;
    for (const key of ["maxOutputTokens", "requestLimitPerMinute", "dailyRequestLimit", "dailyTokenLimit", "dailyBudgetUsd", "inputUsdPerMillion", "outputUsdPerMillion", "retentionDays"]) values[key] = values[key] === "" ? null : Number(values[key]);
    try { await call("/settings", { method: "PUT", body: values }); notify("Настройки AI сохранены."); await loadSettings(); } catch (error) { renderError(error); } finally { button.disabled = false; }
  }
  async function loadGeminiModels() {
    try {
      const data = await call("/models"); const form = $("#aiGeminiModelsForm");
      const settings = data.settings || {};
      $("#aiGeminiProviderNote").textContent = settings.provider === "gemini" ? "Google Gemini выбран в общих AI-настройках. Доступность ключа и моделей проверяется отдельно." : "Чтобы маршрутизатор использовался на сайте, выберите Google Gemini в разделе «AI настройки».";
      form.elements.primaryModel.value = settings.model || "gemini-3.8-flash";
      form.elements.fallbackEnabled.checked = settings.fallbackEnabled !== false;
      const order = settings.order || ["gemini-3.8-flash", "gemini-3.6-flash", "gemini-3.5-flash"];
      const fallbackOrder = order.filter((model) => model !== form.elements.primaryModel.value);
      form.elements.priority1.value = fallbackOrder[0] || "gemini-3.6-flash";
      form.elements.priority2.value = fallbackOrder[1] || "gemini-3.5-flash";
      const availability = settings.availability || {};
      $("#aiGeminiAvailability").innerHTML = `<fieldset class="ai-model-toggles"><legend>Разрешённые модели</legend>${["gemini-3.8-flash", "gemini-3.6-flash", "gemini-3.5-flash"].map((model) => `<label class="ai-check"><input type="checkbox" data-gemini-available="${model}" ${availability[model] !== false ? "checked" : ""}> ${model}</label>`).join("")}</fieldset>`;
      const models = data.models || [];
      $("#aiGeminiModelRows").innerHTML = models.map((item) => {
        const state = item.available === 1 ? "Доступна" : item.available === 0 ? "Не найдена API" : "Не проверена";
        const cooldown = item.cooldown_until && Date.parse(item.cooldown_until) > Date.now() ? ` · пауза до ${esc(date(item.cooldown_until))}` : "";
        const lastError = item.last_error_code ? `${item.last_error_code}${item.last_error_message ? `: ${item.last_error_message}` : ""}` : "—";
        const tokenUsage = Number(item.unknownTokenRequests) ? `${number(item.tokens)} известных · ${number(item.unknownTokenRequests)} без статистики` : number(item.tokens);
        return `<tr><td><strong>${esc(item.id)}</strong><small>${esc(state + cooldown)}</small></td><td>${item.available === 1 ? "Да" : item.available === 0 ? "Нет" : "—"}</td><td>${number(item.requests)}</td><td>${esc(tokenUsage)}</td><td>${esc(lastError)}</td></tr>`;
      }).join("");
    } catch (error) { renderError(error); }
  }
  async function saveGeminiModels(event) {
    event.preventDefault();
    const form = event.currentTarget; const button = form.querySelector("button[type=submit]"); button.disabled = true;
    const primaryModel = form.elements.primaryModel.value;
    const order = [primaryModel, form.elements.priority1.value, form.elements.priority2.value];
    if (new Set(order).size !== 3) { notify("Выберите три разные модели и задайте порядок.", true); button.disabled = false; return; }
    const availability = Object.fromEntries($$('[data-gemini-available]').map((input) => [input.dataset.geminiAvailable, input.checked]));
    try {
      await call("/models", { method: "PUT", body: { primaryModel, order, fallbackEnabled: form.elements.fallbackEnabled.checked, availability } });
      notify("Маршрутизация Gemini сохранена."); await loadGeminiModels();
    } catch (error) { renderError(error); } finally { button.disabled = false; }
  }
  async function checkGeminiModels(event) {
    const button = event.currentTarget; button.disabled = true;
    const output = $("#aiGeminiCheckResult"); output.hidden = false; output.textContent = "Запрашиваем список моделей через Gemini API…";
    try {
      const data = await call("/models/check", { method: "POST", body: {} });
      output.textContent = `Соединение подтверждено · ${date(data.checkedAt)}\n${(data.models || []).map((item) => `${item.id}: ${item.available ? "доступна для generateContent" : "не возвращена API"}${item.canonicalModel && item.canonicalModel !== item.id ? ` · общий backend ${item.canonicalModel}` : ""}`).join("\n")}\n${data.quotaMessage || "Остаток квоты неизвестен."}`;
      await loadGeminiModels();
    } catch (error) { output.textContent = error.message; renderError(error); }
    finally { button.disabled = false; }
  }
  async function testConnection(event) {
    event.preventDefault(); const button = event.currentTarget.querySelector("button"); button.disabled = true; const output = $("#aiTestResult"); output.hidden = false; output.textContent = "Отправляем тестовый запрос к модели…";
    try { const data = await call("/test", { method: "POST", body: { message: $("#aiTestMessage").value.trim() } }); output.textContent = data.reply || "Модель не вернула текстовый ответ."; }
    catch (error) { output.textContent = error.message; renderError(error); } finally { button.disabled = false; }
  }
  async function loadKnowledge() {
    try {
      const data = await call("/knowledge"); const list = $("#aiKnowledgeList"); list._items = data.items || [];
      $("#aiKnowledgeEmpty").hidden = Boolean(list._items.length);
      list.innerHTML = list._items.map((item) => `<article class="ai-knowledge-row"><div><div class="record-meta"><span class="tag">${esc(item.category)}</span><span class="tag">${item.enabled ? "Включено" : "Выключено"}</span></div><h3>${esc(item.title)}</h3><p>${esc(item.body)}</p><small>Обновлено ${esc(date(item.updated_at))}</small></div><div class="row-actions"><button class="tiny-button" type="button" data-ai-edit-knowledge="${esc(item.id)}">Изменить</button><button class="tiny-button danger" type="button" data-ai-delete-knowledge="${esc(item.id)}">Удалить</button></div></article>`).join("");
    } catch (error) { renderError(error); }
  }
  function editKnowledge(item = {}) {
    const form = $("#aiKnowledgeForm"); form.dataset.id = item.id || ""; form.reset();
    for (const key of ["title", "body", "category"]) form.elements[key].value = item[key] || "";
    form.elements.enabled.checked = item.enabled == null ? true : Boolean(item.enabled);
    $("#aiKnowledgeDialogTitle").textContent = item.id ? "Редактировать факт" : "Новый факт";
    $("#aiKnowledgeDialog").showModal();
  }
  async function saveKnowledge(event) {
    event.preventDefault(); const form = event.currentTarget; const button = form.querySelector("button[type=submit]"); button.disabled = true;
    const body = Object.fromEntries(new FormData(form).entries()); body.enabled = form.elements.enabled.checked;
    try { await call(`/knowledge${form.dataset.id ? `/${encodeURIComponent(form.dataset.id)}` : ""}`, { method: form.dataset.id ? "PUT" : "POST", body }); $("#aiKnowledgeDialog").close(); notify("База знаний обновлена."); await loadKnowledge(); } catch (error) { renderError(error); } finally { button.disabled = false; }
  }
  async function previewKnowledgeAnswer(event) {
    const query = $("#aiKnowledgeQuery");
    const message = query.value.trim();
    if (!message) { notify("Введите вопрос для проверки ответа AI.", true); query.focus(); return; }
    if (!query.reportValidity()) return;
    const button = event.currentTarget;
    const output = $("#aiKnowledgeAnswer");
    button.disabled = true; output.hidden = false; output.textContent = "Отправляем вопрос модели на основе текущей базы знаний…";
    try {
      const data = await call("/test", { method: "POST", body: { message } });
      output.textContent = data.reply || "Модель не вернула текстовый ответ.";
    } catch (error) { output.textContent = error.message; renderError(error); }
    finally { button.disabled = false; }
  }
  async function previewKnowledge(event) {
    event.preventDefault(); const button = event.currentTarget.querySelector("button"); button.disabled = true;
    try {
      const data = await call(`/knowledge/preview?q=${encodeURIComponent($("#aiKnowledgeQuery").value.trim())}`);
      $("#aiKnowledgePreviewResults").innerHTML = data.items?.length ? data.items.map((item) => `<article class="ai-source"><strong>${esc(item.title || item.name || item.category || "Источник CMS")}</strong><p>${esc(item.body || item.text || item.content || JSON.stringify(item))}</p></article>`).join("") : '<p class="muted">Подходящие источники не найдены. Добавьте подтверждённую запись.</p>';
    } catch (error) { renderError(error); } finally { button.disabled = false; }
  }
  window.VeboraAiSupport = { mount, load };
})();
