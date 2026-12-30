const YT_LIVE_CHANNELS = {
  livenowfox: { handle: "@LiveNOWFOX", fallback: "C96oohpWBGw" },
  cbsnews: { handle: "@CBSNews", fallback: "sOocoiODEHw" },
  abcnews: { handle: "@ABCNews", fallback: "Fa2nrFqehWQ" },
  foxweather: { handle: "@foxweather", fallback: "wt6SIE7BXS8" }
};

export default async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
  if (req.method === "OPTIONS") {
    res.status(204).end();
    return;
  }

  const ytChannel = String((req.query && req.query.ytlive) || "").trim().toLowerCase().replace(/^@/, "");
  if (ytChannel) {
    const entry = YT_LIVE_CHANNELS[ytChannel];
    if (!entry) {
      res.status(400).json({ error: "Unknown channel" });
      return;
    }
    let videoId = entry.fallback;
    try {
      const upstream = await fetch("https://www.youtube.com/" + entry.handle + "/live", {
        headers: {
          "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
          "Accept-Language": "en-US,en;q=0.9"
        },
        cache: "no-store"
      });
      if (upstream.ok) {
        const html = await upstream.text();
        const match = html.match(/rel="canonical"\s+href="https:\/\/www\.youtube\.com\/watch\?v=([^"&]+)"/i)
          || html.match(/"videoId":"([A-Za-z0-9_-]{11})"/);
        if (match && match[1]) videoId = match[1];
      }
    } catch (err) {}
    res.setHeader("Cache-Control", "s-maxage=180, stale-while-revalidate=600");
    res.status(200).json({ channel: ytChannel, videoId });
    return;
  }

  const raw = String((req.query && (req.query.url || req.query.u)) || "").trim();
  if (!raw) {
    res.status(400).json({ error: "Missing url" });
    return;
  }

  let target = raw;
  if (!/^https?:\/\//i.test(target)) {
    try { target = decodeURIComponent(raw); } catch (e) {}
  }

  if (!/^https?:\/\//i.test(target)) {
    console.warn("Calendar feed rejected: invalid URL scheme");
    res.status(400).json({ error: "URL must start with http or https" });
    return;
  }

  try {
    const upstream = await fetch(target, {
      headers: { Accept: "text/calendar, text/plain, */*" },
      cache: "no-store"
    });
    const body = await upstream.text();
    const eventCount = (body.match(/BEGIN:VEVENT/gi) || []).length;
    const starts = Array.from(body.matchAll(/DTSTART(?:;[^:\r\n]*)?:([^\r\n]+)/gi))
      .slice(0, 12).map(match => match[1]);
    console.info("Calendar feed result", JSON.stringify({
      status: upstream.status,
      contentType: upstream.headers.get("content-type") || "",
      bytes: Buffer.byteLength(body, "utf8"),
      isCalendar: body.includes("BEGIN:VCALENDAR"),
      eventCount,
      starts
    }));
    res.status(upstream.ok ? 200 : upstream.status);
    res.setHeader("Content-Type", "text/calendar; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");
    res.send(body);
  } catch (err) {
    console.error("Calendar feed fetch error", err && err.message ? err.message : "unknown");
    res.status(502).json({ error: "Could not load calendar feed" });
  }
}
