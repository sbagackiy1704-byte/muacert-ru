import { timingSafeEqual } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { Readable } from "node:stream";

const root = fileURLToPath(new URL(".", import.meta.url));
const publicRoot = resolve(root, "public");
const host = process.env.HOST || "127.0.0.1";
const port = Number(process.env.PORT || 3000);
const apiBase = "https://muacert.com/openapi";
const apiToken = process.env.MUACERT_API_TOKEN?.trim();
const dashboardUser = process.env.DASHBOARD_USER;
const dashboardPassword = process.env.DASHBOARD_PASSWORD;
const hasDashboardAuth = Boolean(dashboardUser && dashboardPassword);

if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error("PORT must be an integer between 1 and 65535.");
}

if (host !== "127.0.0.1" && host !== "localhost" && !hasDashboardAuth) {
  throw new Error("Set DASHBOARD_USER and DASHBOARD_PASSWORD before binding outside localhost.");
}

function sendJson(response, status, payload) {
  const body = JSON.stringify(payload);
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(body),
    "cache-control": "no-store",
    "x-content-type-options": "nosniff"
  });
  response.end(body);
}

function equalSecret(actual, expected) {
  const actualBytes = Buffer.from(actual);
  const expectedBytes = Buffer.from(expected);
  return actualBytes.length === expectedBytes.length && timingSafeEqual(actualBytes, expectedBytes);
}

function isAuthorized(request) {
  if (!hasDashboardAuth) return true;
  const header = request.headers.authorization || "";
  const [scheme, encoded] = header.split(" ");
  if (scheme !== "Basic" || !encoded) return false;

  let credentials;
  try {
    credentials = Buffer.from(encoded, "base64").toString("utf8");
  } catch {
    return false;
  }
  const separator = credentials.indexOf(":");
  if (separator < 0) return false;

  return equalSecret(credentials.slice(0, separator), dashboardUser) &&
    equalSecret(credentials.slice(separator + 1), dashboardPassword);
}

async function readJson(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 32_768) throw Object.assign(new Error("Request body is too large."), { status: 413 });
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw Object.assign(new Error("Некорректный JSON."), { status: 400 });
  }
}

function validateDeviceInput(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw Object.assign(new Error("Укажите данные устройства."), { status: 400 });
  }

  const input = {
    udid: typeof body.udid === "string" ? body.udid.trim() : "",
    name: typeof body.name === "string" ? body.name.trim() : "",
    model: typeof body.model === "string" ? body.model.trim() : "",
    package: Number(body.package),
    currency: body.currency === undefined ? "VND" : body.currency,
    deviceType: body.deviceType === undefined ? "iphone" : body.deviceType,
    nickname: typeof body.nickname === "string" ? body.nickname.trim() : ""
  };
  if (!input.udid || input.udid.length > 256 || !input.name || input.name.length > 200) {
    throw Object.assign(new Error("Проверьте UDID и название устройства."), { status: 400 });
  }
  if (![1, 2, 3, 4].includes(input.package)) {
    throw Object.assign(new Error("Выберите пакет от 1 до 4."), { status: 400 });
  }
  if (!["VND", "USD"].includes(input.currency) || !["iphone", "ipad"].includes(input.deviceType)) {
    throw Object.assign(new Error("Проверьте валюту и тип устройства."), { status: 400 });
  }
  if (input.model.length > 200 || input.nickname.length > 200) {
    throw Object.assign(new Error("Название модели или псевдоним слишком длинные."), { status: 400 });
  }
  return input;
}

async function callApi(path, options = {}) {
  if (!apiToken) {
    throw Object.assign(new Error("На сервере не настроен MUACERT_API_TOKEN."), { status: 503 });
  }

  const response = await fetch(`${apiBase}${path}`, {
    method: options.method || "GET",
    headers: {
      authorization: `Bearer ${apiToken}`,
      ...(options.body ? { "content-type": "application/json" } : {})
    },
    ...(options.body ? { body: JSON.stringify(options.body) } : {})
  });

  return response;
}

async function forwardJson(response, upstream) {
  const text = await upstream.text();
  response.writeHead(upstream.status, {
    "content-type": upstream.headers.get("content-type") || "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff"
  });
  response.end(text);
}

async function handleApi(request, response, url) {
  const pathname = url.pathname;
  if (request.method === "GET" && pathname === "/api/balance") {
    return forwardJson(response, await callApi("/v1/balance"));
  }
  if (request.method === "GET" && pathname === "/api/devices") {
    return forwardJson(response, await callApi("/v1/devices"));
  }
  if (request.method === "POST" && pathname === "/api/devices") {
    const body = validateDeviceInput(await readJson(request));
    return forwardJson(response, await callApi("/v1/devices", { method: "POST", body }));
  }

  const certificateMatch = pathname.match(/^\/api\/certificate\/([^/]+)$/);
  if (request.method === "GET" && certificateMatch) {
    const udid = decodeURIComponent(certificateMatch[1]);
    if (!udid || udid.length > 256) throw Object.assign(new Error("Некорректный UDID."), { status: 400 });
    return forwardJson(response, await callApi(`/v1/certificate/${encodeURIComponent(udid)}`));
  }

  const deviceMatch = pathname.match(/^\/api\/devices\/([A-Za-z0-9._-]+)(?:\/(status|provision|restore))?$/);
  if (deviceMatch) {
    const [, id, action] = deviceMatch;
    if (request.method === "GET" && action === "status") {
      return forwardJson(response, await callApi(`/v1/devices/${encodeURIComponent(id)}/status`));
    }
    if (request.method === "GET" && action === "provision") {
      const upstream = await callApi(`/v1/devices/${encodeURIComponent(id)}/provision`);
      if (!upstream.ok) return forwardJson(response, upstream);
      response.writeHead(upstream.status, {
        "content-type": upstream.headers.get("content-type") || "application/zip",
        "content-disposition": `attachment; filename="muacert-${id}.zip"`,
        "cache-control": "no-store",
        "x-content-type-options": "nosniff"
      });
      if (upstream.body) Readable.fromWeb(upstream.body).on("error", (error) => response.destroy(error)).pipe(response);
      else response.end();
      return;
    }
    if (request.method === "DELETE" && !action) {
      return forwardJson(response, await callApi(`/v1/devices/${encodeURIComponent(id)}`, { method: "DELETE" }));
    }
    if (request.method === "POST" && action === "restore") {
      return forwardJson(response, await callApi(`/v1/devices/${encodeURIComponent(id)}/restore`, { method: "POST" }));
    }
  }

  sendJson(response, 404, { message: "Маршрут API не найден." });
}

const contentTypes = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml"
};

async function serveStatic(request, response, pathname) {
  const requestedPath = pathname === "/" ? "/index.html" : pathname;
  const filePath = resolve(publicRoot, `.${requestedPath}`);
  if (filePath !== publicRoot && !filePath.startsWith(`${publicRoot}${sep}`)) {
    sendJson(response, 403, { message: "Доступ запрещён." });
    return;
  }
  let contents;
  try {
    contents = await readFile(filePath);
  } catch (error) {
    if (error.code === "ENOENT" || error.code === "EISDIR") {
      sendJson(response, 404, { message: "Файл не найден." });
      return;
    }
    throw error;
  }
  response.writeHead(200, {
      "content-type": contentTypes[extname(filePath)] || "application/octet-stream",
      "x-content-type-options": "nosniff",
      "referrer-policy": "no-referrer",
      "content-security-policy": "default-src 'self'; style-src 'self'; script-src 'self'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; frame-ancestors 'none'"
  });
  if (request.method === "HEAD") response.end();
  else response.end(contents);
}

const server = createServer(async (request, response) => {
  try {
    if (!isAuthorized(request)) {
      response.writeHead(401, {
        "www-authenticate": 'Basic realm="Muacert RU"',
        "cache-control": "no-store"
      });
      response.end("Требуется авторизация.");
      return;
    }

    const url = new URL(request.url, `http://${request.headers.host || "localhost"}`);
    if (url.pathname.startsWith("/api/")) {
      await handleApi(request, response, url);
      return;
    }
    if (request.method !== "GET" && request.method !== "HEAD") {
      sendJson(response, 405, { message: "Метод не поддерживается." });
      return;
    }
    await serveStatic(request, response, url.pathname);
  } catch (error) {
    if (!response.headersSent) {
      sendJson(response, error.status || 502, {
        message: error.status ? error.message : "Не удалось связаться с API. Проверьте подключение и повторите попытку."
      });
    } else {
      response.destroy(error);
    }
  }
});

server.listen(port, host, () => {
  console.log(`Панель Muacert запущена: http://${host}:${port}`);
});
