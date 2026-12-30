const CHANNELS = {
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

  const key = String((req.query && req.query.channel) || "abcnews").toLowerCase().replace(/^@/, "");
  const entry = CHANNELS[key];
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
  } catch (err) {
    // Keep fallback ID when YouTube fetch fails.
  }

  res.setHeader("Cache-Control", "s-maxage=180, stale-while-revalidate=600");
  res.status(200).json({ channel: key, videoId });
}
