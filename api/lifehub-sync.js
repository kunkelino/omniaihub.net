import { get, put } from "@vercel/blob";
import { randomBytes, createCipheriv, createDecipheriv, createHash } from "node:crypto";

export default async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, x-lifehub-pin");
  if (req.method === "OPTIONS") {
    res.status(204).end();
    return;
  }

  const route = String((req.query && req.query.route) || new URL(req.url, "https://omniaihub.net").searchParams.get("route") || "");
  if (route === "calendar") {
    await handleCalendarFeed(req, res);
    return;
  }
  if (route === "google-auth") {
    await handleGoogleAuth(req, res);
    return;
  }
  if (route === "google-callback") {
    await handleGoogleCallback(req, res);
    return;
  }
  if (route === "google-status") {
    const pin = String((req.headers && (req.headers["x-lifehub-pin"] || req.headers["X-Lifehub-Pin"])) || "").replace(/\\D/g, "");
    if (pin !== String(process.env.LIFEHUB_PIN || "").replace(/\\D/g, "")) {
      res.status(401).json({ error: "Need LifeHub code" });
      return;
    }
    const saved = await readBlob("lifehub-google-token.json");
    res.status(200).json({ connected: !!(saved && saved.refreshToken), email: saved && saved.email || null });
    return;
  }

  if (route === "google-events") {
    const pin = String((req.headers && (req.headers["x-lifehub-pin"] || req.headers["X-Lifehub-Pin"])) || "").replace(/\\D/g, "");
    if (pin !== String(process.env.LIFEHUB_PIN || "").replace(/\\D/g, "")) {
      res.status(401).json({ error: "Need LifeHub code" });
      return;
    }
    await handleGoogleEvents(req, res);
    return;
  }
  const pin = String((req.headers && (req.headers["x-lifehub-pin"] || req.headers["X-Lifehub-Pin"])) || "").replace(/\D/g, "");
  if (pin !== String(process.env.LIFEHUB_PIN || "").replace(/\D/g, "")) {
    res.status(401).json({ error: "Need LifeHub code" });
    return;
  }

  const pathname = "lifehub-sync.json";

  try {
    if (req.method === "GET") {
      const data = await readBlob(pathname);
      res.status(200).json(data || { empty: true, updatedAt: 0 });
      return;
    }

    if (req.method === "POST") {
      const body = typeof req.body === "string" ? JSON.parse(req.body || "{}") : (req.body || {});
      const existing = await readBlob(pathname);
      const incomingAt = Number(body.updatedAt) || Date.now();
      const existingAt = Number(existing && existing.updatedAt) || 0;
      if (existing && existingAt > incomingAt) {
        res.status(200).json({ ok: true, stale: true, updatedAt: existingAt });
        return;
      }
      const payload = {
        tasks: Array.isArray(body.tasks) ? body.tasks : [],
        buy: Array.isArray(body.buy) ? body.buy : [],
        events: Array.isArray(body.events) ? body.events : [],
        notes: Array.isArray(body.notes) ? body.notes : [],
        updatedAt: incomingAt
      };
      await writeBlob(pathname, payload);
      res.status(200).json({ ok: true, updatedAt: payload.updatedAt });
      return;
    }

    res.status(405).json({ error: "Use GET or POST" });
  } catch (err) {
    res.status(500).json({ error: "Cloud notebook failed", detail: String(err && err.message || err) });
  }
}

async function handleCalendarFeed(req, res) {
  const feedToken = process.env.LIFEHUB_CALENDAR_FEED_TOKEN;
  if (!feedToken || !process.env.BLOB_READ_WRITE_TOKEN) {
    res.status(503).json({ error: "Calendar feed storage is not configured." });
    return;
  }

  try {
    if (req.method === "POST") {
      const pin = String((req.headers && (req.headers["x-lifehub-pin"] || req.headers["X-Lifehub-Pin"])) || "").replace(/\D/g, "");
      if (pin !== String(process.env.LIFEHUB_PIN || "").replace(/\D/g, "")) {
        res.status(401).json({ error: "LifeHub code required." });
        return;
      }
      const body = typeof req.body === "string" ? JSON.parse(req.body || "{}") : (req.body || {});
      const events = Array.isArray(body.events) ? body.events : [];
      await writeBlob("lifehub-calendar-events.json", { events, updatedAt: Date.now() });
      res.status(200).json({
        ok: true,
        count: events.length,
        feedUrl: "https://" + req.headers.host + "/api/lifehub-calendar?token=" + encodeURIComponent(feedToken)
      });
      return;
    }

    if (req.method === "GET") {
      const supplied = String((req.query && req.query.token) || new URL(req.url, "https://omniaihub.net").searchParams.get("token") || "");
      if (supplied !== feedToken) {
        res.status(401).send("Unauthorized");
        return;
      }
      const data = await readBlob("lifehub-calendar-events.json");
      const events = data && Array.isArray(data.events) ? data.events : [];
      res.setHeader("Content-Type", "text/calendar; charset=utf-8");
      res.setHeader("Content-Disposition", 'inline; filename="lifehub.ics"');
      res.setHeader("Cache-Control", "no-store, max-age=0");
      res.status(200).send(toICS(events));
      return;
    }

    res.status(405).json({ error: "Use GET or POST." });
  } catch (err) {
    res.status(500).json({ error: "Calendar feed failed.", detail: String(err && err.message || err) });
  }
}

function esc(value) {
  return String(value || "").replace(/\\/g, "\\\\").replace(/\r?\n/g, "\\n").replace(/,/g, "\\,").replace(/;/g, "\\;");
}
function datePart(date) {
  return String(date || "").replace(/-/g, "");
}
function timePart(time) {
  return String(time || "").replace(/:/g, "") + "00";
}
function toICS(events) {
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//OmniAIHub//LifeHub Calendar//EN",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH"
  ];
  for (const event of events) {
    if (!event || !event.date || !/^\d{4}-\d{2}-\d{2}$/.test(event.date)) continue;
    const uid = esc(event.id || (event.title + "-" + event.date)) + "@omniaihub.net";
    const start = datePart(event.date) + (event.time ? "T" + timePart(event.time) : "");
    const end = datePart(event.date) + (event.endTime ? "T" + timePart(event.endTime) : (event.time ? "T" + timePart(event.time) : ""));
    lines.push(
      "BEGIN:VEVENT",
      "UID:" + uid,
      "DTSTAMP:" + new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, ""),
      event.time ? "DTSTART:" + start : "DTSTART;VALUE=DATE:" + start,
      event.time ? "DTEND:" + end : "DTEND;VALUE=DATE:" + datePart(event.date),
      "SUMMARY:" + esc(event.title),
      "DESCRIPTION:" + esc(event.notes),
      "END:VEVENT"
    );
  }
  lines.push("END:VCALENDAR");
  return lines.join("\r\n") + "\r\n";
}

async function readBlob(pathname) {
  try {
    const result = await get(pathname, { access: "private" });
    if (!result) return null;
    const response = new Response(result.stream);
    return await response.json();
  } catch (error) {
    if (error && (error.name === "BlobNotFoundError" || error.status === 404)) return null;
    throw error;
  }
}

async function writeBlob(pathname, payload) {
  return await put(pathname, JSON.stringify(payload), {
    access: "private",
    allowOverwrite: true,
    contentType: "application/json"
  });
}


const GOOGLE_REDIRECT_URI = "https://omniaihub.net/api/lifehub-sync?route=google-callback";

function lifeHubEncryptionKey() {
  const key = process.env.LIFEHUB_CREDENTIAL_ENCRYPTION_KEY;
  if (!key) throw new Error("LifeHub credential encryption is not configured.");
  return createHash("sha256").update(key).digest();
}

function encryptCalendarSecret(value) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", lifeHubEncryptionKey(), iv);
  const encrypted = Buffer.concat([cipher.update(String(value), "utf8"), cipher.final()]);
  return { version: 1, iv: iv.toString("base64url"), tag: cipher.getAuthTag().toString("base64url"), data: encrypted.toString("base64url") };
}

function decryptCalendarSecret(value) {
  if (!value || value.version !== 1) throw new Error("Saved calendar credentials are invalid.");
  const decipher = createDecipheriv("aes-256-gcm", lifeHubEncryptionKey(), Buffer.from(value.iv, "base64url"));
  decipher.setAuthTag(Buffer.from(value.tag, "base64url"));
  return Buffer.concat([decipher.update(Buffer.from(value.data, "base64url")), decipher.final()]).toString("utf8");
}

async function handleGoogleAuth(req, res) {
  if (req.method !== "GET") { res.status(405).json({ error: "Use GET." }); return; }
  try {
    const clientId = process.env.GOOGLE_CLIENT_ID;
    if (!clientId || !process.env.GOOGLE_CLIENT_SECRET) throw new Error("Google OAuth settings are missing.");
    const state = randomBytes(32).toString("base64url");
    await writeBlob("lifehub-google-oauth-state.json", { state, expiresAt: Date.now() + 600000 });
    const params = new URLSearchParams({
      client_id: clientId,
      redirect_uri: GOOGLE_REDIRECT_URI,
      response_type: "code",
      scope: "https://www.googleapis.com/auth/calendar.events https://www.googleapis.com/auth/userinfo.email",
      access_type: "offline",
      prompt: "consent",
      state
    });
    res.status(302).setHeader("Location", "https://accounts.google.com/o/oauth2/v2/auth?" + params.toString());
    res.end();
  } catch (error) {
    res.status(500).json({ error: error.message || "Could not start Google authorization." });
  }
}

async function handleGoogleCallback(req, res) {
  if (req.method !== "GET") { res.status(405).send("Use GET."); return; }
  try {
    const url = new URL(req.url, "https://omniaihub.net");
    const code = String((req.query && req.query.code) || url.searchParams.get("code") || "");
    const state = String((req.query && req.query.state) || url.searchParams.get("state") || "");
    const oauthError = String((req.query && req.query.error) || url.searchParams.get("error") || "");
    if (oauthError) throw new Error("Google authorization was declined: " + oauthError);
    const savedState = await readBlob("lifehub-google-oauth-state.json");
    if (!state || !savedState || savedState.state !== state || savedState.expiresAt < Date.now()) {
      throw new Error("Google authorization expired. Please connect again.");
    }
    await writeBlob("lifehub-google-oauth-state.json", { state: "", expiresAt: 0 });
    const tokenResponse = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        code,
        client_id: process.env.GOOGLE_CLIENT_ID,
        client_secret: process.env.GOOGLE_CLIENT_SECRET,
        redirect_uri: GOOGLE_REDIRECT_URI,
        grant_type: "authorization_code"
      })
    });
    const tokens = await tokenResponse.json();
    if (!tokenResponse.ok) throw new Error(tokens.error_description || tokens.error || "Google token exchange failed.");
    const previous = await readBlob("lifehub-google-token.json");
    const refreshToken = tokens.refresh_token || (previous && previous.refreshToken ? decryptCalendarSecret(previous.refreshToken) : "");
    if (!refreshToken) throw new Error("Google did not issue a refresh token. Revoke the existing LifeHub grant and connect again.");
    const profileResponse = await fetch("https://www.googleapis.com/oauth2/v2/userinfo", {
      headers: { Authorization: "Bearer " + tokens.access_token }
    });
    const profile = profileResponse.ok ? await profileResponse.json() : {};
    await writeBlob("lifehub-google-token.json", {
      refreshToken: encryptCalendarSecret(refreshToken),
      email: profile.email || previous && previous.email || null,
      connectedAt: Date.now()
    });
    res.status(302).setHeader("Location", "https://omniaihub.net/api/lifehub.html?calendarConnected=google");
    res.end();
  } catch (error) {
    res.status(400).send("Google Calendar connection failed: " + (error.message || "Please try again."));
  }
}


async function googleAccessToken() {
  const saved = await readBlob("lifehub-google-token.json");
  if (!saved || !saved.refreshToken) throw new Error("Google Calendar is not connected yet.");
  const response = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: process.env.GOOGLE_CLIENT_ID,
      client_secret: process.env.GOOGLE_CLIENT_SECRET,
      refresh_token: decryptCalendarSecret(saved.refreshToken),
      grant_type: "refresh_token"
    })
  });
  const tokens = await response.json();
  if (!response.ok) throw new Error(tokens.error_description || tokens.error || "Google token refresh failed.");
  return tokens.access_token;
}

async function handleGoogleEvents(req, res) {
  try {
    const token = await googleAccessToken();
    const base = "https://www.googleapis.com/calendar/v3/calendars/primary/events";
    if (req.method === "GET") {
      const params = new URLSearchParams({
        singleEvents: "true",
        orderBy: "startTime",
        timeMin: new Date().toISOString(),
        maxResults: "250"
      });
      const response = await fetch(base + "?" + params.toString(), { headers: { Authorization: "Bearer " + token } });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error && data.error.message || "Google events could not be loaded.");
      res.status(200).json({ events: (data.items || []).map(mapGoogleCalendarEvent) });
      return;
    }
    const body = typeof req.body === "string" ? JSON.parse(req.body || "{}") : (req.body || {});
    const eventId = String(body.googleEventId || body.eventId || "");
    if (req.method === "DELETE") {
      if (!eventId) throw new Error("Google event ID is required.");
      const response = await fetch(base + "/" + encodeURIComponent(eventId), { method: "DELETE", headers: { Authorization: "Bearer " + token } });
      if (!response.ok && response.status !== 404) throw new Error("Google event deletion failed.");
      res.status(200).json({ ok: true, deleted: eventId });
      return;
    }
    if (req.method !== "POST" && req.method !== "PATCH" && req.method !== "PUT") {
      res.status(405).json({ error: "Use GET, POST, PATCH, PUT, or DELETE." });
      return;
    }
    if (!/^\\d{4}-\\d{2}-\\d{2}$/.test(String(body.date || ""))) throw new Error("A valid event date is required.");
    const timed = !!body.time;
    const event = {
      summary: String(body.title || "LifeHub event"),
      description: String(body.notes || ""),
      start: timed ? { dateTime: new Date(body.date + "T" + body.time + ":00-05:00").toISOString(), timeZone: "America/New_York" } : { date: body.date },
      end: timed ? { dateTime: new Date(body.date + "T" + (body.endTime || body.time) + ":00-05:00").toISOString(), timeZone: "America/New_York" } : { date: body.date }
    };
    const updating = (req.method === "PATCH" || req.method === "PUT") && eventId;
    const response = await fetch(updating ? base + "/" + encodeURIComponent(eventId) : base, {
      method: updating ? "PATCH" : "POST",
      headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
      body: JSON.stringify(event)
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error && data.error.message || "Google event could not be saved.");
    res.status(200).json({ ok: true, event: mapGoogleCalendarEvent(data) });
  } catch (error) {
    res.status(500).json({ error: error.message || "Google Calendar operation failed." });
  }
}

function mapGoogleCalendarEvent(event) {
  const start = event.start || {};
  const end = event.end || {};
  const startValue = start.dateTime || start.date || "";
  const endValue = end.dateTime || end.date || "";
  return {
    id: event.id,
    googleEventId: event.id,
    title: event.summary || "(No title)",
    date: startValue.slice(0,10),
    time: start.dateTime ? startValue.slice(11,16) : "",
    endTime: end.dateTime ? endValue.slice(11,16) : "",
    notes: event.description || ""
  };
}
