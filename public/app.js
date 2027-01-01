const packageNames = {
  1: "Пакет 1",
  2: "Пакет 2",
  3: "Пакет 3",
  4: "Пакет 4"
};

const API_BASE = "https://muacert.com/openapi";
const state = { devices: [], toastTimer: null };
let apiToken = "";
const currencyFormatters = {
  VND: new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 0 }),
  USD: new Intl.NumberFormat("ru-RU", { minimumFractionDigits: 2, maximumFractionDigits: 2 })
};

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[character]);
}

async function apiFetch(path, options = {}) {
  if (!apiToken) throw new Error("Сначала подключите API-ключ.");
  try {
    return await fetch(`${API_BASE}${path}`, {
      ...options,
      mode: "cors",
      credentials: "omit",
      headers: {
        authorization: `Bearer ${apiToken}`,
        ...(options.body ? { "content-type": "application/json" } : {}),
        ...options.headers
      }
    });
  } catch {
    throw new Error("Не удалось связаться с API. Проверьте сеть и ключ; если ошибка сохраняется, API может блокировать CORS для GitHub Pages.");
  }
}

async function request(path, options = {}) {
  const response = await apiFetch(path, options);
  const contentType = response.headers.get("content-type") || "";
  const payload = contentType.includes("application/json") ? await response.json() : null;
  if (!response.ok) {
    throw new Error(payload?.message || `Ошибка запроса (${response.status}).`);
  }
  if (payload && typeof payload.code === "number" && payload.code !== 0) {
    throw new Error(payload.message || `API вернул код ошибки ${payload.code}.`);
  }
  return payload;
}

function showToast(message, type = "") {
  const toast = document.querySelector("#toast");
  toast.textContent = message;
  toast.className = `toast visible ${type}`;
  clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(() => { toast.className = "toast"; }, 4000);
}

function showView(name) {
  document.querySelectorAll(".view").forEach((view) => {
    view.classList.toggle("active", view.id === `view-${name}`);
  });
  document.querySelectorAll(".nav-link").forEach((link) => {
    link.classList.toggle("active", link.dataset.view === name);
  });
  window.scrollTo({ top: 0, behavior: "smooth" });
}

function formatDate(value) {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "—" : new Intl.DateTimeFormat("ru-RU", { dateStyle: "medium" }).format(date);
}

function statusInfo(value) {
  const normalized = String(value || "").toUpperCase();
  if (["ENABLED", "ACTIVE", "READY"].includes(normalized)) return { label: "Активен", className: "" };
  if (["PROCESSING", "PENDING", "QUEUED"].includes(normalized)) return { label: "В обработке", className: "pending" };
  if (["DISABLED", "FAILED", "REVOKED", "EXPIRED"].includes(normalized)) return { label: "Не активен", className: "error" };
  return { label: value || "Не проверен", className: "pending" };
}

function renderDeviceRows(target, devices, withActions = false) {
  if (!devices.length) {
    const columns = withActions ? 6 : 5;
    target.innerHTML = `<tr><td colspan="${columns}"><div class="empty-state">Устройств пока нет.</div></td></tr>`;
    return;
  }
  target.innerHTML = devices.map((device) => {
    const name = device.attributes?.nickname || device.attributes?.name || "Без названия";
    const status = statusInfo(device.status);
    const id = String(device.id || "");
    const deleted = Boolean(device.deleted);
    return `<tr>
      <td><span class="device-name"><span class="device-icon">▯</span>${escapeHtml(name)}</span></td>
      <td class="udid-cell">${escapeHtml(device.attributes?.udid || "—")}</td>
      <td>${escapeHtml(packageNames[device.package] || `Пакет ${device.package ?? "—"}`)}</td>
      <td>${escapeHtml(formatDate(device.attributes?.addedAt))}</td>
      <td><span class="status-badge ${deleted ? "error" : status.className}">${deleted ? "Удалён" : escapeHtml(status.label)}</span></td>
      ${withActions ? `<td><div class="row-actions">
        <button class="icon-button" data-action="status" data-id="${escapeHtml(id)}" title="Обновить статус" aria-label="Обновить статус">↻</button>
        ${deleted
          ? `<button class="icon-button" data-action="restore" data-id="${escapeHtml(id)}" title="Восстановить" aria-label="Восстановить">↶</button>`
          : `<button class="icon-button" data-action="download" data-id="${escapeHtml(id)}" title="Скачать профиль" aria-label="Скачать профиль">↓</button><button class="icon-button danger" data-action="delete" data-id="${escapeHtml(id)}" title="Удалить устройство" aria-label="Удалить устройство">×</button>`}
      </div></td>` : ""}
    </tr>`;
  }).join("");
}

function normalizeDevices(payload) {
  const devices = payload?.data?.devicesList;
  if (!Array.isArray(devices)) throw new Error("API вернул неожиданный список устройств.");
  return devices;
}

async function loadBalance() {
  const payload = await request("/v1/balance");
  const balance = payload?.data;
  if (!balance || typeof balance !== "object") throw new Error("API вернул неожиданный формат баланса.");
  document.querySelector("#balance-vnd").textContent = `${currencyFormatters.VND.format(Number(balance.VND || 0))} ₫`;
  document.querySelector("#balance-usd").textContent = `$ ${currencyFormatters.USD.format(Number(balance.USD || 0))}`;
}

async function loadDevices() {
  const payload = await request("/v1/devices");
  state.devices = normalizeDevices(payload);
  const visible = state.devices.filter((device) => !device.deleted);
  renderDeviceRows(document.querySelector("#overview-devices"), visible.slice(0, 5));
  filterDevices();
}

function filterDevices() {
  const search = document.querySelector("#device-search").value.trim().toLocaleLowerCase("ru");
  const filtered = state.devices.filter((device) => {
    const haystack = `${device.attributes?.name || ""} ${device.attributes?.nickname || ""} ${device.attributes?.udid || ""}`.toLocaleLowerCase("ru");
    return haystack.includes(search);
  });
  renderDeviceRows(document.querySelector("#devices-list"), filtered, true);
}

async function refreshDashboard() {
  const errors = [];
  await Promise.all([
    loadBalance().catch((error) => errors.push(`Баланс: ${error.message}`)),
    loadDevices().catch((error) => errors.push(`Устройства: ${error.message}`))
  ]);
  document.querySelector("#overview-notice").textContent = errors.join(" ");
  document.querySelector("#devices-notice").textContent = errors.find((item) => item.startsWith("Устройства:")) || "";
}

async function updateDeviceAction(button) {
  const { action, id } = button.dataset;
  if (!id) return;
  try {
    if (action === "delete") {
      const device = state.devices.find((entry) => String(entry.id) === id);
      const name = device?.attributes?.nickname || device?.attributes?.name || id;
      if (!window.confirm(`Удалить устройство «${name}»? Его можно будет восстановить позже.`)) return;
      await request(`/v1/devices/${encodeURIComponent(id)}`, { method: "DELETE" });
      showToast("Устройство удалено.");
    } else if (action === "restore") {
      await request(`/v1/devices/${encodeURIComponent(id)}/restore`, { method: "POST" });
      showToast("Устройство восстановлено.");
    } else if (action === "status") {
      const payload = await request(`/v1/devices/${encodeURIComponent(id)}/status`);
      const status = statusInfo(payload?.data?.status);
      const device = state.devices.find((entry) => String(entry.id) === id);
      if (device) device.status = payload?.data?.status;
      filterDevices();
      showToast(`Статус устройства: ${status.label}`);
    } else if (action === "download") {
      await downloadProvision(id);
    }
    await loadDevices();
  } catch (error) {
    showToast(error.message, "error");
  }
}

async function downloadProvision(id) {
  const response = await apiFetch(`/v1/devices/${encodeURIComponent(id)}/provision`);
  if (!response.ok) {
    const payload = await response.json().catch(() => null);
    throw new Error(payload?.message || `Не удалось скачать профиль (${response.status}).`);
  }
  const blob = await response.blob();
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = `muacert-${id}.zip`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

function renderCertificates(payload) {
  const data = payload?.data;
  if (!data || typeof data !== "object") throw new Error("API вернул неожиданный результат поиска.");
  const certificates = Array.isArray(data.certificates) ? data.certificates : [data];
  if (!certificates.length || !certificates[0].id) return '<div class="panel empty-state">Сертификаты для этого UDID не найдены.</div>';
  return certificates.map((certificate) => {
    const status = statusInfo(certificate.status);
    const downloadLink = certificate.downloadUrl && certificate.id
      ? `<button class="download-link certificate-download" type="button" data-id="${escapeHtml(certificate.id)}">Скачать профиль →</button>`
      : "";
    return `<article class="certificate-card">
      <h3>${escapeHtml(certificate.model || "Устройство")} · ${escapeHtml(packageNames[certificate.package] || `Пакет ${certificate.package ?? "—"}`)}</h3>
      <div class="certificate-meta"><span>ID: ${escapeHtml(certificate.id)}</span><span>Добавлен: ${escapeHtml(formatDate(certificate.addedAt))}</span><span class="status-badge ${status.className}">${escapeHtml(status.label)}</span></div>
      ${downloadLink}
    </article>`;
  }).join("");
}

document.querySelectorAll(".nav-link").forEach((link) => {
  link.addEventListener("click", () => showView(link.dataset.view));
});
document.querySelectorAll("[data-go]").forEach((button) => {
  button.addEventListener("click", () => showView(button.dataset.go));
});
document.querySelector("#device-search").addEventListener("input", filterDevices);
document.querySelector("#refresh-devices").addEventListener("click", () => {
  loadDevices().catch((error) => { document.querySelector("#devices-notice").textContent = error.message; });
});
document.querySelector("#devices-list").addEventListener("click", (event) => {
  const button = event.target.closest("[data-action]");
  if (button) updateDeviceAction(button);
});

document.querySelector("#purchase-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const submit = document.querySelector("#submit-purchase");
  const notice = document.querySelector("#purchase-notice");
  const formData = new FormData(form);
  const body = Object.fromEntries(formData.entries());
  body.package = Number(body.package);
  submit.disabled = true;
  notice.className = "form-notice";
  notice.textContent = "Отправляем запрос…";
  try {
    const payload = await request("/v1/devices", { method: "POST", body: JSON.stringify(body) });
    const added = payload?.data?.device;
    notice.className = "form-notice success";
    notice.textContent = added?.id
      ? `Устройство добавлено. ID: ${added.id}. Обновите статус в разделе «Устройства».`
      : "Устройство добавлено.";
    form.reset();
    await refreshDashboard();
  } catch (error) {
    notice.textContent = error.message;
  } finally {
    submit.disabled = false;
  }
});

document.querySelector("#lookup-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const formData = new FormData(event.currentTarget);
  const udid = String(formData.get("udid") || "").trim();
  const result = document.querySelector("#lookup-result");
  const submit = document.querySelector("#lookup-submit");
  submit.disabled = true;
  result.innerHTML = '<div class="panel empty-state">Ищем сертификаты…</div>';
  try {
    const payload = await request(`/v1/certificate/${encodeURIComponent(udid)}`);
    result.innerHTML = renderCertificates(payload);
  } catch (error) {
    result.innerHTML = `<div class="panel empty-state">${escapeHtml(error.message)}</div>`;
  } finally {
    submit.disabled = false;
  }
});

document.querySelector("#lookup-result").addEventListener("click", async (event) => {
  const button = event.target.closest(".certificate-download");
  if (!button) return;
  try {
    await downloadProvision(button.dataset.id);
  } catch (error) {
    showToast(error.message, "error");
  }
});

function setConnectionButton(connected) {
  const button = document.querySelector("#api-connection");
  button.textContent = connected ? "Отключить API" : "Подключить API";
  button.classList.toggle("button-primary", connected);
  button.classList.toggle("button-secondary", !connected);
}

function clearDashboard() {
  state.devices = [];
  document.querySelector("#balance-vnd").textContent = "—";
  document.querySelector("#balance-usd").textContent = "—";
  document.querySelector("#overview-devices").innerHTML = '<tr><td colspan="5"><div class="empty-state">Подключите API, чтобы загрузить устройства.</div></td></tr>';
  document.querySelector("#devices-list").innerHTML = '<tr><td colspan="6"><div class="empty-state">Подключите API, чтобы загрузить устройства.</div></td></tr>';
  document.querySelector("#overview-notice").textContent = "";
  document.querySelector("#devices-notice").textContent = "";
}

document.querySelector("#api-connection").addEventListener("click", () => {
  if (apiToken) {
    apiToken = "";
    setConnectionButton(false);
    clearDashboard();
    showToast("API отключён. Ключ удалён из памяти вкладки.");
    return;
  }
  document.querySelector("#token-notice").textContent = "";
  document.querySelector("#api-token-input").value = "";
  document.querySelector("#token-dialog").showModal();
  document.querySelector("#api-token-input").focus();
});

document.querySelector("#token-dialog").addEventListener("close", () => {
  document.querySelector("#api-token-input").value = "";
});

document.querySelector("#connect-api-button").addEventListener("click", async () => {
  const input = document.querySelector("#api-token-input");
  const notice = document.querySelector("#token-notice");
  const button = document.querySelector("#connect-api-button");
  const candidate = input.value.trim();
  if (!candidate) {
    notice.textContent = "Введите API-ключ.";
    return;
  }
  button.disabled = true;
  notice.textContent = "Проверяем подключение…";
  apiToken = candidate;
  try {
    const payload = await request("/v1/balance");
    if (!payload?.data || typeof payload.data !== "object") {
      throw new Error("API вернул неожиданный формат баланса.");
    }
    input.value = "";
    document.querySelector("#token-dialog").close();
    setConnectionButton(true);
    await refreshDashboard();
    showToast("Muacert API подключён.");
  } catch (error) {
    apiToken = "";
    notice.textContent = error.message;
  } finally {
    button.disabled = false;
  }
});

clearDashboard();
