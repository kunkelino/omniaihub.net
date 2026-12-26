import { get, put } from "@vercel/blob";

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
