import { get, put } from "@vercel/blob";

// Calendar providers can take several network round trips; allow enough time for CalDAV/OAuth.
export const config = { maxDuration: 60 };
import { randomBytes, createCipheriv, createDecipheriv, createHash } from "node:crypto";

function isValidLifehubPin(req) {
  const pin = String((req.headers && (req.headers["x-lifehub-pin"] || req.headers["X-Lifehub-Pin"])) || "").replace(/\D/g, "");
  const expected = String(process.env.LIFEHUB_PIN || "").replace(/\D/g, "");
  return !!expected && pin === expected;
}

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
    if (!isValidLifehubPin(req)) {
      res.status(401).json({ error: "Need LifeHub code" });
      return;
    }
    const saved = await readBlob("lifehub-google-token.json");
    res.status(200).json({ connected: !!(saved && saved.refreshToken), email: saved && saved.email || null });
    return;
  }

  if (route === "apple-connect" || route === "apple-status" || route === "apple-events") {
    if (!isValidLifehubPin(req)) {
      res.status(401).json({ error: "Need LifeHub code" });
      return;
    }
    if (route === "apple-connect") {
      await handleAppleConnect(req, res);
      return;
    }
    if (route === "apple-status") {
      const saved = await readBlob("lifehub-apple-caldav.json");
      res.status(200).json({ connected: !!(saved && saved.appleId), appleId: saved && saved.appleId || null });
      return;
    }
    await handleAppleEvents(req, res);
    return;
  }
  if (route === "google-events") {
    if (!isValidLifehubPin(req)) {
      res.status(401).json({ error: "Need LifeHub code" });
      return;
    }
    await handleGoogleEvents(req, res);
    return;
  }
  if (!isValidLifehubPin(req)) {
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
        dismissedIcloudIds: Array.isArray(body.dismissedIcloudIds) ? body.dismissedIcloudIds : [],
        dismissedGoogleIds: Array.isArray(body.dismissedGoogleIds) ? body.dismissedGoogleIds : [],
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
      if (!isValidLifehubPin(req)) {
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


// Must also be listed verbatim in Google Cloud Console > OAuth client > Authorized redirect URIs.
const GOOGLE_REDIRECT_URI = "https://omniaihub.net/api/google-callback";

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
    res.status(302).setHeader("Location", "https://omniaihub.net/lifehub.html?calendarConnected=google");
    res.end();
  } catch (error) {
    res.status(302).setHeader("Location", "https://omniaihub.net/lifehub.html?calendarError=" + encodeURIComponent(error.message || "Google Calendar connection failed."));
    res.end();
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
      const nyToday = nyDateTimeParts(new Date().toISOString()).date;
      const params = new URLSearchParams({
        singleEvents: "true",
        orderBy: "startTime",
        timeMin: googleLocalDateTime(nyToday, "00:00"),
        timeZone: "America/New_York",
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
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(body.date || ""))) throw new Error("A valid event date is required.");
    const timed = !!body.time;
    const event = {
      summary: String(body.title || "LifeHub event"),
      description: String(body.notes || ""),
      start: timed ? { dateTime: googleLocalDateTime(body.date, body.time), timeZone: "America/New_York" } : { date: body.date },
      end: timed ? { dateTime: googleLocalDateTime(body.date, body.endTime || body.time), timeZone: "America/New_York" } : { date: nextCalendarDate(body.date) }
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

function nextCalendarDate(dateStr) {
  const parts = String(dateStr || "").split("-").map(Number);
  const dt = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2] + 1));
  return dt.toISOString().slice(0, 10);
}

function nyDateTimeParts(isoValue) {
  const instant = new Date(isoValue);
  if (Number.isNaN(instant.getTime())) return null;
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/New_York",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23"
  }).formatToParts(instant);
  const getPart = type => (parts.find(part => part.type === type) || {}).value || "";
  return { date: getPart("year") + "-" + getPart("month") + "-" + getPart("day"), time: getPart("hour") + ":" + getPart("minute") };
}

function mapGoogleCalendarEvent(event) {
  const start = event.start || {};
  const end = event.end || {};
  const startParts = start.dateTime ? nyDateTimeParts(start.dateTime) : null;
  const endParts = end.dateTime ? nyDateTimeParts(end.dateTime) : null;
  const startValue = start.dateTime || start.date || "";
  const endValue = end.dateTime || end.date || "";
  return {
    id: event.id,
    googleEventId: event.id,
    title: event.summary || "(No title)",
    date: startParts ? startParts.date : startValue.slice(0, 10),
    time: start.dateTime ? (startParts ? startParts.time : startValue.slice(11, 16)) : "",
    endTime: end.dateTime ? (endParts ? endParts.time : endValue.slice(11, 16)) : "",
    notes: event.description || ""
  };
}


function appleBasicAuth(appleId, appPassword) {
  const cleanId = String(appleId || "").trim();
  const cleanPw = String(appPassword || "").replace(/[\u2010-\u2015]/g, "-").replace(/\s+/g, "");
  return "Basic " + Buffer.from(cleanId + ":" + cleanPw, "utf8").toString("base64");
}

function isAllowedAppleUrl(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === "https:" && (parsed.hostname === "icloud.com" || parsed.hostname.endsWith(".icloud.com") || parsed.hostname.endsWith(".apple.com"));
  } catch (e) {
    return false;
  }
}

async function appleCaldavFetch(url, options = {}) {
  let currentUrl = url;
  for (let hop = 0; hop < 5; hop++) {
    const headers = Object.assign({ "User-Agent": "OmniAIHub-LifeHub/1.0" }, options.headers || {});
    const response = await fetch(currentUrl, {
      method: options.method || "GET",
      redirect: "manual",
      headers,
      body: options.body
    });
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location");
      if (!location) return { response, url: currentUrl };
      const nextUrl = new URL(location, currentUrl).toString();
      if (!isAllowedAppleUrl(nextUrl)) throw new Error("Unexpected Apple CalDAV redirect host.");
      currentUrl = nextUrl;
      continue;
    }
    return { response, url: currentUrl };
  }
  throw new Error("Too many redirects from Apple CalDAV.");
}

function hrefFromBlock(xml, tag) {
  const pattern = "<(?:[A-Za-z0-9_-]+:)?" + String(tag) + "[^>]*>[\\s\\S]*?<(?:[A-Za-z0-9_-]+:)?href[^>]*>([\\s\\S]*?)</(?:[A-Za-z0-9_-]+:)?href>";
  const match = String(xml || "").match(new RegExp(pattern, "i"));
  return match ? match[1].trim().replace(/&amp;/g, "&") : "";
}

async function applePropfind(url, auth, depth, body) {
  const { response, url: finalUrl } = await appleCaldavFetch(url, {
    method: "PROPFIND",
    headers: {
      Authorization: auth,
      Depth: String(depth),
      "Content-Type": "text/xml; charset=utf-8"
    },
    body
  });
  const text = await response.text();
  if (response.status === 401 || response.status === 403) {
    throw new Error("Apple CalDAV authorization failed (HTTP " + response.status + "). Check your full Apple ID email and app-specific password from account.apple.com.");
  }
  if (!response.ok && response.status !== 207) {
    throw new Error("Apple CalDAV request failed (HTTP " + response.status + ").");
  }
  return { response, url: finalUrl, text };
}

async function discoverAppleCalendar(appleId, appPassword) {
  const auth = appleBasicAuth(appleId, appPassword);
  const principalRequest = '<?xml version="1.0" encoding="utf-8"?><d:propfind xmlns:d="DAV:"><d:prop><d:current-user-principal/></d:prop></d:propfind>';
  const principal = await applePropfind("https://caldav.icloud.com/", auth, 0, principalRequest);
  const principalHref = hrefFromBlock(principal.text, "current-user-principal");
  if (!principalHref) throw new Error("Apple did not return a CalDAV principal.");
  const principalUrl = new URL(principalHref, principal.url || "https://caldav.icloud.com/").toString();
  const homeRequest = '<?xml version="1.0" encoding="utf-8"?><d:propfind xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:prop><c:calendar-home-set/></d:prop></d:propfind>';
  const home = await applePropfind(principalUrl, auth, 0, homeRequest);
  const homeHref = hrefFromBlock(home.text, "calendar-home-set");
  if (!homeHref) throw new Error("Apple did not return a calendar home.");
  const homeUrl = new URL(homeHref, home.url || principalUrl).toString();
  const listRequest = '<?xml version="1.0" encoding="utf-8"?><d:propfind xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:prop><d:resourcetype/><d:displayname/><d:current-user-privilege-set/><c:supported-calendar-component-set/></d:prop></d:propfind>';
  const listing = await applePropfind(homeUrl, auth, 1, listRequest);
  const responses = listing.text.match(/<(?:(?:[A-Za-z0-9_-]+):)?response[\s\S]*?<\/(?:(?:[A-Za-z0-9_-]+):)?response>/gi) || [];
  const candidates = [];
  for (const item of responses) {
    if (!/<(?:(?:[A-Za-z0-9_-]+):)?calendar(?:\s|\/|>)/i.test(item)) continue;
    if (/<(?:(?:[A-Za-z0-9_-]+):)?(?:schedule-inbox|schedule-outbox|subscribed|notification)(?:\s|\/|>)/i.test(item)) continue;
    if (/supported-calendar-component-set/i.test(item) && !/name=["']VEVENT["']/i.test(item)) continue;
    const href = item.match(/<(?:[A-Za-z0-9_-]+:)?href[^>]*>([\s\S]*?)<\/(?:[A-Za-z0-9_-]+:)?href>/i);
    if (!href) continue;
    const nameMatch = item.match(/<(?:[A-Za-z0-9_-]+:)?displayname[^>]*>([\s\S]*?)<\/(?:[A-Za-z0-9_-]+:)?displayname>/i);
    const displayName = nameMatch ? nameMatch[1].trim() : "";
    const readOnly = /<(?:(?:[A-Za-z0-9_-]+):)?read-only(?:\s|\/|>)/i.test(item);
    const resolvedUrl = new URL(href[1].trim().replace(/&amp;/g, "&"), listing.url || homeUrl).toString();
    candidates.push({ url: resolvedUrl, displayName, readOnly });
  }
  const writable = candidates.filter(c => !c.readOnly);
  const preferred = writable.find(c => /^home$/i.test(c.displayName))
    || writable.find(c => /^calendar$/i.test(c.displayName))
    || writable[0];
  if (!preferred) throw new Error("No writable Apple Calendar was found in this iCloud account.");
  return { auth, calendarUrl: preferred.url, calendarUrls: candidates.map(c => c.url) };
}

async function handleAppleConnect(req, res) {
  if (req.method !== "POST") { res.status(405).json({ error: "Use POST." }); return; }
  try {
    const body = typeof req.body === "string" ? JSON.parse(req.body || "{}") : (req.body || {});
    const appleId = String(body.appleId || "").trim();
    const appPassword = String(body.appPassword || "").trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(appleId)) throw new Error("Enter your full Apple ID email address, not a short name.");
    if (!appPassword) throw new Error("Enter an Apple app-specific password generated at account.apple.com. Do not use your regular iCloud password.");
    const found = await discoverAppleCalendar(appleId, appPassword);
    await writeBlob("lifehub-apple-caldav.json", {
      appleId,
      appPassword: encryptCalendarSecret(appPassword),
      calendarUrl: found.calendarUrl,
      calendarUrls: found.calendarUrls,
      connectedAt: Date.now()
    });
    res.status(200).json({ ok: true, connected: true, appleId });
  } catch (error) {
    res.status(400).json({ error: error.message || "Apple Calendar connection failed." });
  }
}

async function appleCalendarCredentials() {
  const saved = await readBlob("lifehub-apple-caldav.json");
  if (!saved || !saved.appPassword || !saved.calendarUrl) throw new Error("Apple Calendar is not connected yet.");
  const appPassword = decryptCalendarSecret(saved.appPassword);
  return { saved, appPassword, auth: appleBasicAuth(saved.appleId, appPassword) };
}

function appleEventICS(event) {
  const uid = String(event.id || event.uid || randomBytes(12).toString("hex")) + "@omniaihub.net";
  const escape = value => String(value || "").replace(/\\/g, "\\\\").replace(/\r?\n/g, "\\n").replace(/,/g, "\\,").replace(/;/g, "\\;");
  const date = String(event.date || "").replace(/-/g, "");
  const start = event.time ? date + "T" + String(event.time).replace(/:/g, "") + "00" : date;
  const end = event.time ? date + "T" + String(event.endTime || event.time).replace(/:/g, "") + "00" : nextCalendarDate(event.date).replace(/-/g, "");
  const startLine = event.time ? "DTSTART:" + start : "DTSTART;VALUE=DATE:" + start;
  const endLine = event.time ? "DTEND:" + end : "DTEND;VALUE=DATE:" + end;
  return ["BEGIN:VCALENDAR","VERSION:2.0","PRODID:-//OmniAIHub//LifeHub//EN","BEGIN:VEVENT","UID:"+uid,"DTSTAMP:"+new Date().toISOString().replace(/[-:]/g,"").replace(/\.\d{3}/,"")+"Z",startLine,endLine,"SUMMARY:"+escape(event.title),"DESCRIPTION:"+escape(event.notes),"END:VEVENT","END:VCALENDAR",""].join("\r\n");
}

async function handleAppleEvents(req, res) {
  try {
    let { saved, appPassword, auth } = await appleCalendarCredentials();
    if (!Array.isArray(saved.calendarUrls) || !saved.calendarUrls.length) {
      const found = await discoverAppleCalendar(saved.appleId, appPassword);
      saved = Object.assign({}, saved, { calendarUrl: found.calendarUrl, calendarUrls: found.calendarUrls });
      await writeBlob("lifehub-apple-caldav.json", saved);
    }
    const body = typeof req.body === "string" ? JSON.parse(req.body || "{}") : (req.body || {});
    if (req.method === "GET") {
      const nyToday = nyDateTimeParts(new Date().toISOString()).date;
      const start = nyToday.replace(/-/g, "") + "T000000Z";
      const report = '<?xml version="1.0" encoding="utf-8"?><c:calendar-query xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:prop><c:calendar-data/></d:prop><c:filter><c:comp-filter name="VCALENDAR"><c:comp-filter name="VEVENT"><c:time-range start="' + start + '" end="20301231T235959Z"/></c:comp-filter></c:comp-filter></c:filter></c:calendar-query>';
      const targets = (saved.calendarUrls && saved.calendarUrls.length) ? saved.calendarUrls : [saved.calendarUrl];
      const settled = await Promise.allSettled(targets.map(async calUrl => {
        const { response } = await appleCaldavFetch(calUrl, { method: "REPORT", headers: { Authorization: auth, Depth: "1", "Content-Type": "text/xml; charset=utf-8" }, body: report });
        const xml = await response.text();
        if (!response.ok && response.status !== 207) throw new Error("Apple Calendar events could not be loaded (HTTP " + response.status + ").");
        const blocks = [...xml.matchAll(/<(?:[A-Za-z0-9_-]+:)?calendar-data[^>]*>([\s\S]*?)<\/(?:[A-Za-z0-9_-]+:)?calendar-data>/gi)];
        return blocks.flatMap(match => parseAppleCalendarICS(decodeAppleXml(match[1])));
      }));
      const fulfilled = settled.filter(r => r.status === "fulfilled");
      if (!fulfilled.length) throw settled[0].reason;
      const seen = new Set();
      const events = [];
      for (const resItem of fulfilled) {
        for (const ev of resItem.value) {
          const key = String(ev.appleEventId || ev.id || "");
          if (key && seen.has(key)) continue;
          if (key) seen.add(key);
          events.push(ev);
        }
      }
      res.status(200).json({ events });
      return;
    }
    if (req.method === "POST" || req.method === "PUT") {
      if (!body.id || !/^\d{4}-\d{2}-\d{2}$/.test(String(body.date || ""))) throw new Error("A LifeHub event ID and valid date are required.");
      const uid = String(body.id) + "@omniaihub.net";
      const eventUrl = new URL(encodeURIComponent(String(body.id)) + ".ics", saved.calendarUrl.endsWith("/") ? saved.calendarUrl : saved.calendarUrl + "/").toString();
      const { response } = await appleCaldavFetch(eventUrl, {
        method: "PUT",
        headers: { Authorization: auth, "Content-Type": "text/calendar; charset=utf-8" },
        body: appleEventICS(body).replace(/UID:[^\r\n]+/, "UID:" + uid)
      });
      if (!response.ok) throw new Error("Apple Calendar event save failed (HTTP " + response.status + ").");
      res.status(200).json({ ok: true, appleEventUrl: eventUrl });
      return;
    }
    if (req.method === "DELETE") {
      if (!body.id) throw new Error("LifeHub event ID is required for deletion.");
      const eventUrl = new URL(encodeURIComponent(String(body.id)) + ".ics", saved.calendarUrl.endsWith("/") ? saved.calendarUrl : saved.calendarUrl + "/").toString();
      const { response } = await appleCaldavFetch(eventUrl, { method: "DELETE", headers: { Authorization: auth } });
      if (!response.ok && response.status !== 404) throw new Error("Apple Calendar event deletion failed (HTTP " + response.status + ").");
      res.status(200).json({ ok: true, deleted: body.id });
      return;
    }
    res.status(405).json({ error: "Use GET, POST, PUT, or DELETE." });
  } catch (error) {
    res.status(500).json({ error: error.message || "Apple Calendar operation failed." });
  }
}


function decodeAppleXml(value) {
  return String(value || "").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");
}

function unescapeAppleIcs(value) {
  return String(value || "").replace(/\\n/gi, "\n").replace(/\\,/g, ",").replace(/\\;/g, ";").replace(/\\/g, "\\");
}

function appleIcsDate(value) {
  const raw = String(value || "").trim();
  if (/^\d{8}$/.test(raw)) return { date: raw.slice(0,4)+"-"+raw.slice(4,6)+"-"+raw.slice(6,8), time: "" };
  const utc = /Z$/.test(raw);
  const normalized = raw.replace(/Z$/, "");
  const date = normalized.slice(0,8);
  const time = normalized.length >= 15 ? normalized.slice(9,15) : "";
  if (!date || !time) return { date: date.slice(0,4)+"-"+date.slice(4,6)+"-"+date.slice(6,8), time: "" };
  if (utc) {
    const instant = new Date(raw.slice(0,4)+"-"+raw.slice(4,6)+"-"+raw.slice(6,8)+"T"+raw.slice(9,11)+":"+raw.slice(11,13)+":"+raw.slice(13,15)+"Z");
    const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(instant);
    const getPart = type => (parts.find(part => part.type === type) || {}).value || "";
    return { date: getPart("year")+"-"+getPart("month")+"-"+getPart("day"), time: getPart("hour")+":"+getPart("minute") };
  }
  return { date: date.slice(0,4)+"-"+date.slice(4,6)+"-"+date.slice(6,8), time: time.slice(0,2)+":"+time.slice(2,4) };
}

function parseAppleCalendarICS(ics) {
  const unfolded = String(ics || "").replace(/\r?\n[ \t]/g, "");
  return unfolded.split(/BEGIN:VEVENT/i).slice(1).map(block => {
    const lines = block.split(/\r?\n/);
    const find = name => lines.find(line => new RegExp("^"+name+"(?:;[^:]*)?:","i").test(line)) || "";
    const value = line => line ? line.slice(line.indexOf(":")+1).trim() : "";
    const start = appleIcsDate(value(find("DTSTART")));
    const end = appleIcsDate(value(find("DTEND")));
    const uid = value(find("UID"));
    if (!start.date || !uid) return null;
    return { id: uid.replace(/@omniaihub\.net$/,""), appleEventId: uid, title: unescapeAppleIcs(value(find("SUMMARY"))) || "(No title)", date: start.date, time: start.time, endTime: end.time, notes: unescapeAppleIcs(value(find("DESCRIPTION"))) };
  }).filter(Boolean);
}


function googleLocalDateTime(date, time) {
  const probe = new Date(String(date) + "T12:00:00Z");
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", timeZoneName: "longOffset" }).formatToParts(probe);
  const zone = (parts.find(part => part.type === "timeZoneName") || {}).value || "GMT-05:00";
  const offset = zone === "GMT" ? "+00:00" : zone.replace("GMT", "");
  return String(date) + "T" + String(time) + ":00" + offset;
}
