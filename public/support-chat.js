(() => {
  function mount() {
    if (document.getElementById("veboraSupport")) return;
    const root = document.createElement("aside");
    root.id = "veboraSupport";
    root.className = "vebora-support";
    root.setAttribute("aria-label", "Консультант VEBORA");
    root.innerHTML = `<button class="vs-launch" type="button" aria-label="Задать вопрос VEBORA Assistant" aria-controls="vsPanel" aria-expanded="false"><span aria-hidden="true">✦</span><span class="vs-launch-label">Задать вопрос</span></button>
      <section class="vs-panel" id="vsPanel" role="dialog" aria-labelledby="vsTitle" hidden>
        <header class="vs-header"><span class="vs-avatar" aria-hidden="true">✦</span><div><h2 id="vsTitle">VEBORA Assistant</h2><p>Виртуальный консультант студии</p></div><button class="vs-close" type="button" aria-label="Закрыть чат">×</button></header>
        <div class="vs-intro"><span class="vs-kicker">ДОБРО ПОЖАЛОВАТЬ</span><h3>Начнём с вашей идеи?</h3><p>Спросите об услугах, примерах работ или подходящем формате сайта.</p></div>
        <div class="vs-notice" id="vsStatus" role="status">Проверяем доступность консультанта…</div>
        <form class="vs-consent" id="vsConsent" hidden><p id="vsPrivacy"></p><label><input type="checkbox" required> Я согласен отправлять сообщения AI-провайдеру и сохранять историю на указанный срок.</label><button class="vs-primary" type="submit">Начать диалог <span aria-hidden="true">↗</span></button></form>
        <div class="vs-session" hidden><div class="vs-messages" role="log" aria-live="polite" aria-relevant="additions" aria-label="История диалога"></div><div class="vs-typing" role="status" hidden><span></span><span></span><span></span> Готовим ответ</div><div class="vs-questions" aria-label="Быстрые вопросы"><button type="button">Сколько стоит сайт?</button><button type="button">Какой сайт мне подойдёт?</button><button type="button">Покажи портфолио.</button><button type="button">Как проходит разработка?</button></div><form class="vs-message-form"><label class="vs-sr" for="vsMessage">Ваш вопрос</label><textarea id="vsMessage" name="message" rows="2" maxlength="2000" placeholder="Расскажите о своей задаче…" required></textarea><button class="vs-send" type="submit" aria-label="Отправить сообщение">↑</button></form><div class="vs-session-actions"><button class="vs-text-button" data-open-lead type="button">Оформить заявку</button><button class="vs-text-button" data-clear-chat type="button">Новый диалог</button></div></div>
        <div class="vs-lead" hidden><div class="vs-subhead"><h3>Заявка в VEBORA</h3><button type="button" class="vs-text-button" data-close-lead>← К диалогу</button></div><p class="vs-caption">Заполним короткий бриф. Перед отправкой вы увидите резюме и сможете проверить данные.</p><form class="vs-lead-form"><label>Как вас зовут<input name="name" autocomplete="name" minlength="2" maxlength="80" required></label><label>Бизнес или проект<input name="business" autocomplete="organization" maxlength="120"></label><label>Тип сайта<select name="siteType" required><option value="">Выберите формат</option><option>Сайт для бизнеса</option><option>Лендинг</option><option>Сайт-визитка</option><option>Многостраничный сайт</option><option>Портфолио</option><option>Другое</option></select></label><label>Примерный бюджет<input name="budget" maxlength="80" placeholder="Необязательно"></label><label>Задача и желаемый результат<textarea name="task" rows="3" minlength="10" maxlength="2000" required></textarea></label><label>Контакт для ответа<input name="contact" maxlength="160" placeholder="Telegram, телефон или email" required></label><button class="vs-primary" type="submit">Проверить заявку →</button></form><div class="vs-lead-review" hidden><h4>Проверьте перед отправкой</h4><dl></dl><label class="vs-confirm-label"><input type="checkbox" id="vsLeadConsent"> Подтверждаю отправку заявки и обработку данных для ответа.</label><div class="vs-review-actions"><button class="vs-text-button" data-edit-lead type="button">Изменить</button><button class="vs-primary" data-confirm-lead type="button" disabled>Отправить заявку</button></div></div></div>
        <p class="vs-error" role="alert" hidden></p><footer class="vs-footer"><span>Нужен живой разговор?</span><a href="#contact" data-handoff>Связаться с человеком ↗</a></footer>
      </section>`;
    document.body.append(root);
    const $ = (selector) => root.querySelector(selector);
    const launcher = $(".vs-launch"), panel = $(".vs-panel"), messages = $(".vs-messages");
    let available = false, busy = false, credentials = null, draft = null, statusLoaded = false;
    const errorNames = { ai_not_configured: "AI-провайдер ещё не подключён. Вы можете связаться со студией через форму.", ai_disabled: "Консультант временно отключён.", rate_limited: "Слишком много сообщений. Подождите немного и повторите.", daily_limit: "Лимит консультанта на сегодня достигнут. Напишите нам через форму.", budget_exceeded: "Лимит консультанта на сегодня достигнут. Напишите нам через форму.", provider_unavailable: "AI-провайдер сейчас не отвечает. Попробуйте позже или свяжитесь с человеком.", conversation_expired: "Срок диалога завершён. Начните новый диалог.", unauthorized: "Диалог больше недоступен. Начните новый диалог." };
    async function api(path, body) {
      const response = await fetch(path, { method: body ? "POST" : "GET", credentials: "same-origin", headers: body ? { "Content-Type": "application/json" } : {}, body: body ? JSON.stringify(body) : undefined });
      const value = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(errorNames[value.error] || value.message || `Не удалось выполнить запрос (${response.status}).`);
      return value;
    }
    function showError(message = "") { $(".vs-error").textContent = message; $(".vs-error").hidden = !message; }
    function setBusy(value) {
      busy = value;
      root.querySelectorAll(".vs-session button,.vs-message-form textarea,.vs-lead-form button,.vs-review-actions button").forEach((button) => { button.disabled = value; });
      $("[data-confirm-lead]").disabled = value || !$("#vsLeadConsent").checked;
      $(".vs-typing").hidden = !value || !$(".vs-lead").hidden;
    }
    function appendMessage(role, content) {
      const item = document.createElement("article"); item.className = `vs-message vs-${role}`;
      const title = document.createElement("small"); title.textContent = role === "user" ? "Вы" : "VEBORA Assistant · AI";
      const text = document.createElement("p"); text.textContent = String(content);
      item.append(title, text); messages.append(item); messages.scrollTop = messages.scrollHeight;
    }
    async function loadStatus() {
      if (statusLoaded) return;
      statusLoaded = true;
      try {
        const data = await api("/api/ai/status"); available = Boolean(data.enabled && data.available);
        $("#vsStatus").textContent = available ? "AI-консультант доступен. Ответы могут содержать ошибки — важные условия согласуем лично." : "AI-консультант пока недоступен. Оставьте заявку через форму — обсудим вашу задачу лично.";
        $("#vsConsent").hidden = !available;
        const days = Number(data.retentionDays) || 30;
        $("#vsPrivacy").textContent = `Сообщения будут передаваться AI-провайдеру и храниться до ${days} дней. Не отправляйте пароли, ключи и платёжные данные. История доступна владельцу студии для ответа на обращение.`;
      } catch { $("#vsStatus").textContent = "Не удалось подключиться к консультанту. Свяжитесь с нами через форму ниже на сайте."; }
    }
    function open() { panel.hidden = false; launcher.setAttribute("aria-expanded", "true"); loadStatus(); $(".vs-close").focus(); }
    function close() { panel.hidden = true; launcher.setAttribute("aria-expanded", "false"); launcher.focus(); }
    launcher.addEventListener("click", () => panel.hidden ? open() : close());
    $(".vs-close").addEventListener("click", close);
    root.addEventListener("keydown", (event) => { if (event.key === "Escape" && !panel.hidden) { event.preventDefault(); close(); } });
    $("#vsConsent").addEventListener("submit", async (event) => {
      event.preventDefault(); if (busy || !available) return;
      const button = $("#vsConsent button"); button.disabled = true; showError();
      try {
        credentials = await api("/api/ai/conversations", { locale: /^uz/i.test(document.documentElement.lang) ? "uz" : "ru", website: "" });
        $("#vsConsent").hidden = true; $(".vs-intro").hidden = true; $(".vs-session").hidden = false; $("#vsMessage").focus();
      } catch (error) { showError(error.message); } finally { button.disabled = false; }
    });
    async function send(message) {
      if (busy || !credentials || !message.trim()) return;
      showError(); setBusy(true); appendMessage("user", message.trim()); $("#vsMessage").value = "";
      try {
        const result = await api("/api/ai/chat", { ...credentials, message: message.trim(), requestId: crypto.randomUUID(), website: "" });
        if (typeof result.reply !== "string" || !result.reply.trim()) throw new Error("Не удалось получить ответ. Попробуйте повторить вопрос.");
        appendMessage("assistant", result.reply);
      } catch (error) { showError(error.message); } finally { setBusy(false); $("#vsMessage").focus(); }
    }
    $(".vs-message-form").addEventListener("submit", (event) => { event.preventDefault(); send($("#vsMessage").value); });
    $("#vsMessage").addEventListener("keydown", (event) => { if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); send(event.currentTarget.value); } });
    $(".vs-questions").addEventListener("click", (event) => { const button = event.target.closest("button"); if (button) send(button.textContent); });
    $("[data-clear-chat]").addEventListener("click", () => {
      credentials = null; draft = null; messages.replaceChildren(); $(".vs-session").hidden = true; $("#vsConsent").hidden = false; $(".vs-intro").hidden = false; $("#vsConsent input").checked = false; showError();
    });
    $("[data-handoff]").addEventListener("click", async () => {
      if (credentials) { try { await api("/api/ai/handoff", credentials); } catch { /* Contact navigation must remain available. */ } }
      close();
    });
    $("[data-open-lead]").addEventListener("click", () => {
      if (!credentials || busy) return;
      $(".vs-session").hidden = true; $(".vs-lead").hidden = false;
      const question = [...messages.querySelectorAll(".vs-user p")].at(-1)?.textContent || "";
      if (!$(".vs-lead-form [name=task]").value) $(".vs-lead-form [name=task]").value = question.slice(0, 2000);
      $(".vs-lead-form [name=name]").focus(); showError();
    });
    $("[data-close-lead]").addEventListener("click", () => { $(".vs-lead").hidden = true; $(".vs-session").hidden = false; showError(); });
    $(".vs-lead-form").addEventListener("submit", async (event) => {
      event.preventDefault(); if (busy || !credentials) return; showError(); setBusy(true);
      const fields = Object.fromEntries(new FormData(event.currentTarget).entries());
      try {
        draft = await api("/api/ai/lead-draft", { ...credentials, ...fields, website: "" });
        const list = $(".vs-lead-review dl"); list.replaceChildren();
        const summary = draft.summary && typeof draft.summary === "object" ? draft.summary : fields;
        for (const [key, title] of [["name", "Имя"], ["business", "Бизнес"], ["siteType", "Тип сайта"], ["budget", "Бюджет"], ["task", "Задача"], ["contact", "Контакт"]]) {
          const label = document.createElement("dt"), value = document.createElement("dd"); label.textContent = title; value.textContent = summary[key] || fields[key] || "Не указано"; list.append(label, value);
        }
        $(".vs-lead-form").hidden = true; $(".vs-lead-review").hidden = false; $("#vsLeadConsent").checked = false;
      } catch (error) { showError(error.message); } finally { setBusy(false); }
    });
    $("#vsLeadConsent").addEventListener("change", () => { $("[data-confirm-lead]").disabled = busy || !$("#vsLeadConsent").checked; });
    $("[data-edit-lead]").addEventListener("click", () => { draft = null; $(".vs-lead-review").hidden = true; $(".vs-lead-form").hidden = false; });
    $("[data-confirm-lead]").addEventListener("click", async () => {
      if (busy || !draft || !$("#vsLeadConsent").checked) return; showError(); setBusy(true);
      try {
        const result = await api("/api/ai/lead-confirm", { ...credentials, draftId: draft.draftId, draftToken: draft.draftToken, confirmed: true });
        if (!result.saved) throw new Error("Сервер не подтвердил сохранение заявки.");
        $(".vs-lead").hidden = true; $(".vs-session").hidden = false;
        const item = document.createElement("p"); item.className = "vs-confirmed"; item.textContent = `Заявка №${result.id} сохранена. Спасибо! Свяжемся по указанному контакту.`; messages.append(item); messages.scrollTop = messages.scrollHeight;
        draft = null; $(".vs-lead-form").reset(); $(".vs-lead-form").hidden = false; $(".vs-lead-review").hidden = true;
      } catch (error) { showError(error.message); } finally { setBusy(false); }
    });
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", mount, { once: true }); else mount();
})();
