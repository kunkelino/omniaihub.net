export default async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, x-lifehub-pin");
  if (req.method === "OPTIONS") return res.status(204).end();

  const pathname = "lifehub-calendar-events.json";
  const token = process.env.BLOB_READ_WRITE_TOKEN;
  const feedToken = process.env.LIFEHUB_CALENDAR_FEED_TOKEN;
  if (!token || !feedToken) return res.status(503).json({ error: "Calendar feed storage is not configured." });

  try {
    if (req.method === "POST") {
      const pin = String(req.headers["x-lifehub-pin"] || "").replace(/\D/g, "");
      if (pin !== "4357") return res.status(401).json({ error: "LifeHub code required." });
      const body = typeof req.body === "string" ? JSON.parse(req.body || "{}") : (req.body || {});
      const events = Array.isArray(body.events) ? body.events : [];
      await writeBlob(token, pathname, { events, updatedAt: Date.now() });
      return res.status(200).json({
        ok: true,
        count: events.length,
        feedUrl: "https://" + req.headers.host + "/api/lifehub-calendar?token=" + encodeURIComponent(feedToken)
      });
    }

    if (req.method === "GET") {
      if (String(req.query.token || "") !== feedToken) return res.status(401).send("Unauthorized");
      const data = await readBlob(token, pathname);
      const events = data && Array.isArray(data.events) ? data.events : [];
      res.setHeader("Content-Type", "text/calendar; charset=utf-8");
      res.setHeader("Content-Disposition", 'inline; filename="lifehub.ics"');
      res.setHeader("Cache-Control", "no-store, max-age=0");
      return res.status(200).send(toICS(events));
    }

    return res.status(405).json({ error: "Use GET or POST." });
  } catch (err) {
    return res.status(500).json({ error: "Calendar feed failed.", detail: String(err && err.message || err) });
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
    lines.push("BEGIN:VEVENT", "UID:" + uid, "DTSTAMP:" + new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, ""), event.time ? "DTSTART:" + start : "DTSTART;VALUE=DATE:" + start, event.time ? "DTEND:" + end : "DTEND;VALUE=DATE:" + datePart(event.date), "SUMMARY:" + esc(event.title), "DESCRIPTION:" + esc(event.notes), "END:VEVENT");
  }
  lines.push("END:VCALENDAR");
  return lines.join("\r\n") + "\r\n";
}

async function readBlob(token, pathname) {
  const listed = await fetch("https://vercel.com/api/blob?" + new URLSearchParams({ prefix: pathname, limit: "5" }), {
    headers: { Authorization: "Bearer " + token, "x-api-version": "12" }
  });
  if (!listed.ok) throw new Error("Blob list failed: " + listed.status);
  const info = await listed.json();
  const blobs = info.blobs || info.files || [];
  const hit = blobs.find(b => (b.pathname || "") === pathname) || blobs[0];
  if (!hit || !hit.url) return null;
  const got = await fetch(hit.url, { headers: { Authorization: "Bearer " + token, "x-api-version": "12" }, cache: "no-store" });
  if (!got.ok) throw new Error("Blob read failed: " + got.status);
  return got.json();
}
async function writeBlob(token, pathname, payload) {
  const response = await fetch("https://vercel.com/api/blob/?" + new URLSearchParams({ pathname }), {
    method: "PUT",
    headers: {
      Authorization: "Bearer " + token,
      "x-api-version": "12",
      "x-content-type": "application/json",
      "x-allow-overwrite": "true",
      "x-vercel-blob-access": "private"
    },
    body: JSON.stringify(payload)
  });
  if (!response.ok) throw new Error("Blob write failed: " + response.status + " " + (await response.text()).slice(0, 180));
  return response.json().catch(() => ({}));
}
