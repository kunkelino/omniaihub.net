const { get, put } = require("@vercel/blob");
const crypto = require("crypto");

const SERVICES = {
  // Legacy IDs retained so older unpaid records and integrations remain readable.
  video: { name: "Video editing (legacy)", price: 0.05 },
  promo: { name: "Promotional video (legacy)", price: 129 },
  design: { name: "Digital design (legacy)", price: 49 },
  website: { name: "Website content (legacy)", price: 99 },
  landing: { name: "One-page website", price: 450 },
  business: { name: "Small business website", price: 1400 },
  customsite: { name: "Custom / larger website", price: 2800 },
  redesign: { name: "Website redesign", price: 900 },
  ecommerce: { name: "Online store / ordering", price: 0 },
  webedit: { name: "Website edits & fixes", price: 70 },
  prototype: { name: "App concept / prototype", price: 1050 },
  webapp: { name: "Interactive web app", price: 0 },
  aiintegration: { name: "AI integration / automation", price: 0 },
  graphic: { name: "Promotional graphic", price: 70 },
  socialpack: { name: "Five social graphics", price: 210 },
  videoedit: { name: "Video editing", price: 70 },
  ai15: { name: "15-second AI social ad", price: 125 },
  ai30: { name: "30-second AI social ad", price: 225 },
  ai45: { name: "45-second AI advertisement", price: 300 },
  ai60: { name: "60-second AI advertisement", price: 395 }
};
const DATA_PATH = "omni-ai-hub/orders-v1.json";
const paypalBase = () => (process.env.PAYPAL_ENV || "live").toLowerCase() === "sandbox"
  ? "https://api-m.sandbox.paypal.com" : "https://api-m.paypal.com";

async function readData() {
  const blob = await get(DATA_PATH, { access: "private", useCache: false });
  if (!blob) return { orders: [], availability: Object.fromEntries(Object.keys(SERVICES).map(id => [id, true])) };
  const data = JSON.parse(await new Response(blob.stream).text());
  data.orders = Array.isArray(data.orders) ? data.orders : [];
  data.availability = { ...Object.fromEntries(Object.keys(SERVICES).map(id => [id, true])), ...(data.availability || {}) };
  return data;
}
async function writeData(data) {
  await put(DATA_PATH, JSON.stringify(data), { access: "private", allowOverwrite: true, contentType: "application/json" });
}
async function paypalToken() {
  const id = process.env.PAYPAL_CLIENT_ID, secret = process.env.PAYPAL_CLIENT_SECRET;
  if (!id || !secret) throw new Error("PayPal Business credentials are not configured.");
  const response = await fetch(paypalBase() + "/v1/oauth2/token", {
    method: "POST",
    headers: { Authorization: "Basic " + Buffer.from(id + ":" + secret).toString("base64"), "Content-Type": "application/x-www-form-urlencoded" },
    body: "grant_type=client_credentials"
  });
  const result = await response.json();
  if (!response.ok || !result.access_token) throw new Error("PayPal authentication failed. Check the PayPal API credentials and environment.");
  return result.access_token;
}
async function sendEmail(to, subject, html) {
  if (!process.env.RESEND_API_KEY || !to) return false;
  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: "Bearer " + process.env.RESEND_API_KEY, "Content-Type": "application/json" },
    body: JSON.stringify({ from: process.env.OMNI_EMAIL_FROM || "OmniAIHub Orders <orders@omniaihub.net>", to: [to], subject, html })
  });
  if (!response.ok) console.error("Omni order email failed:", await response.text());
  return response.ok;
}
function json(res, status, body) { return res.status(status).json(body); }
function adminOK(req) {
  const expected = process.env.OMNI_ADMIN_PASSWORD || "";
  const supplied = String(req.headers["x-admin-password"] || "");
  return Boolean(expected && supplied && supplied.length === expected.length &&
    crypto.timingSafeEqual(Buffer.from(supplied), Buffer.from(expected)));
}
function clean(value, max) { return String(value || "").trim().slice(0, max); }

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Vary", "Origin");
  if (req.method === "OPTIONS") return res.status(204).end();
  try {
    if (req.method === "GET" && req.query?.action === "public") {
      const data = await readData();
      return json(res, 200, { services: Object.entries(SERVICES).map(([id, s]) => ({ id, ...s, available: data.availability[id] !== false })) });
    }

    if (req.method === "POST" && req.query?.action === "request") {
      const body = typeof req.body === "string" ? JSON.parse(req.body) : (req.body || {});
      // Quietly discard simple bot submissions caught by the hidden honeypot field.
      if (clean(body.companyWebsite, 200)) return json(res, 200, { ok: true, orderId: "Received" });
      const serviceId = clean(body.serviceId, 30);
      const service = SERVICES[serviceId];
      if (!service) return json(res, 400, { error: "Choose a valid service." });
      const data = await readData();
      if (data.availability[serviceId] === false) return json(res, 409, { error: "This service is temporarily unavailable. Please contact OmniAIHub." });
      const customer = {
        name: clean(body.name, 120),
        email: clean(body.email, 254).toLowerCase(),
        company: clean(body.company, 120),
        referenceUrl: clean(body.referenceUrl, 500),
        instructions: clean(body.instructions, 4000),
        dueDate: clean(body.dueDate, 10)
      };
      if (!customer.name || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(customer.email) || customer.instructions.length < 10) {
        return json(res, 400, { error: "Please provide your name, a valid email address, and at least 10 characters describing the project." });
      }
      if (customer.referenceUrl && !/^https?:\/\//i.test(customer.referenceUrl)) {
        return json(res, 400, { error: "Please enter a complete website link beginning with https:// or http://." });
      }
      if (customer.dueDate) {
        const due = new Date(customer.dueDate + "T12:00:00");
        if (!/^\d{4}-\d{2}-\d{2}$/.test(customer.dueDate) || !Number.isFinite(due.getTime()) || due <= new Date()) {
          return json(res, 400, { error: "Choose a future target date, or leave the date blank." });
        }
      }
      const orderId = "OMNI-Q-" + Date.now().toString(36).toUpperCase() + "-" + crypto.randomBytes(3).toString("hex").toUpperCase();
      const amount = service.price > 0 ? "Starting at $" + service.price.toFixed(2) : "Custom quote";
      const order = {
        id: orderId, serviceId, service: service.name, amount, currency: "USD",
        customer, status: "Quote requested", paymentStatus: "Not due",
        quoteRequest: true, createdAt: new Date().toISOString()
      };
      data.orders.unshift(order);
      await writeData(data);
      const escapeHtml = value => String(value || "").replace(/[&<>"]/g, ch => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[ch]));
      const details = "<p>New OmniAIHub quote request <strong>" + orderId + "</strong></p>" +
        "<p>" + escapeHtml(customer.name) + " · " + escapeHtml(customer.email) + "</p>" +
        "<p>" + escapeHtml(customer.company) + " · " + escapeHtml(service.name) + " · " + escapeHtml(amount) + "</p>" +
        "<p>Target date: " + escapeHtml(customer.dueDate || "Not specified") + "</p>" +
        "<p>Website: " + escapeHtml(customer.referenceUrl || "Not provided") + "</p>" +
        "<p>Project details:<br>" + escapeHtml(customer.instructions).replace(/\n/g, "<br>") + "</p>";
      await Promise.all([
        sendEmail(process.env.OMNI_ORDER_EMAIL || "Jonathan@OmniAIHub.net", "New OmniAIHub quote request " + orderId, details),
        sendEmail(customer.email, "We received your OmniAIHub quote request " + orderId,
          "<p>Thank you, " + escapeHtml(customer.name) + ". Your request for <strong>" + escapeHtml(service.name) + "</strong> has been received.</p><p>Reference: <strong>" + orderId + "</strong></p><p>Jonathan will review the project and follow up with a written scope, exact price, and proposed timeline. No work or payment is due until the scope is approved.</p>")
      ]);
      return json(res, 200, { ok: true, orderId, status: "Quote requested" });
    }

    if (req.method === "POST" && req.query?.action === "create") {
      if (String(process.env.OMNI_PAYMENTS_ENABLED || "").toLowerCase() !== "true") return json(res, 503, { error: "PayPal checkout is temporarily paused until the exposed credentials are rotated and verified. Please check back soon." });
      const body = typeof req.body === "string" ? JSON.parse(req.body) : (req.body || {});
      const serviceId = clean(body.serviceId, 20);
      const service = SERVICES[serviceId];
      if (!service) return json(res, 400, { error: "Choose a valid service." });
      const data = await readData();
      if (data.availability[serviceId] === false) return json(res, 409, { error: "This service is temporarily unavailable. Please choose another service." });
      const customer = {
        name: clean(body.name, 120),
        email: clean(body.email, 254).toLowerCase(),
        company: clean(body.company, 120),
        instructions: clean(body.instructions, 4000),
        dueDate: clean(body.dueDate, 10)
      };
      if (!customer.name || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(customer.email) || customer.instructions.length < 5 || !/^\d{4}-\d{2}-\d{2}$/.test(customer.dueDate)) {
        return json(res, 400, { error: "Please provide your name, a valid email, project instructions and a requested completion date." });
      }
      const due = new Date(customer.dueDate + "T12:00:00");
      if (!Number.isFinite(due.getTime()) || due <= new Date()) return json(res, 400, { error: "Choose a future completion date." });
      const orderId = "OMNI-" + Date.now().toString(36).toUpperCase() + "-" + crypto.randomBytes(3).toString("hex").toUpperCase();
      const order = { id: orderId, serviceId, service: service.name, amount: service.price.toFixed(2), currency: "USD", customer, status: "Awaiting payment", paymentStatus: "Pending", createdAt: new Date().toISOString(), paypalOrderId: null };
      data.orders.unshift(order);
      await writeData(data);
      const token = await paypalToken();
      const response = await fetch(paypalBase() + "/v2/checkout/orders", {
        method: "POST",
        headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
        body: JSON.stringify({ intent: "CAPTURE", purchase_units: [{ reference_id: orderId, custom_id: orderId, description: "OmniAIHub — " + service.name, amount: { currency_code: "USD", value: order.amount } }] })
      });
      const paypal = await response.json();
      if (!response.ok || !paypal.id) throw new Error("PayPal could not create the checkout. Please try again.");
      order.paypalOrderId = paypal.id;
      await writeData(data);
      return json(res, 200, { id: paypal.id, orderId, amount: order.amount });
    }

    if (req.method === "POST" && req.query?.action === "capture") {
      const body = typeof req.body === "string" ? JSON.parse(req.body) : (req.body || {});
      const paypalOrderId = clean(body.orderID, 100);
      if (!paypalOrderId) return json(res, 400, { error: "Missing PayPal order ID." });
      const data = await readData();
      const order = data.orders.find(o => o.paypalOrderId === paypalOrderId);
      if (!order) return json(res, 404, { error: "Order record not found. Contact OmniAIHub before retrying payment." });
      if (order.paymentStatus === "Paid") return json(res, 200, { ok: true, orderId: order.id, alreadyCaptured: true });
      const token = await paypalToken();
      const detailsResponse = await fetch(paypalBase() + "/v2/checkout/orders/" + encodeURIComponent(paypalOrderId), { headers: { Authorization: "Bearer " + token } });
      const details = await detailsResponse.json();
      const unit = details.purchase_units?.[0];
      if (!detailsResponse.ok || unit?.custom_id !== order.id || unit?.amount?.currency_code !== "USD" || unit?.amount?.value !== order.amount) {
        return json(res, 400, { error: "The PayPal order details did not match this OmniAIHub order." });
      }
      const captureResponse = await fetch(paypalBase() + "/v2/checkout/orders/" + encodeURIComponent(paypalOrderId) + "/capture", {
        method: "POST", headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" }
      });
      const captured = await captureResponse.json();
      const capture = captured.purchase_units?.[0]?.payments?.captures?.[0];
      if (!captureResponse.ok || captured.status !== "COMPLETED" || capture?.status !== "COMPLETED" || capture?.amount?.value !== order.amount || capture?.amount?.currency_code !== "USD") {
        return json(res, 402, { error: "PayPal has not confirmed the full payment. No paid order was recorded." });
      }
      order.status = "New order";
      order.paymentStatus = "Paid";
      order.paidAt = new Date().toISOString();
      order.paypalCaptureId = capture.id;
      order.payerEmail = captured.payer?.email_address || "";
      await writeData(data);
      const safeName = order.customer.name.replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
      const safeInstructions = order.customer.instructions.replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c]));
      const html = "<p>New paid OmniAIHub order <strong>" + order.id + "</strong></p><p>" + safeName + " · " + order.customer.email + "</p><p>" + order.service + " — $" + order.amount + " USD</p><p>Requested date: " + order.customer.dueDate + "</p><p>" + safeInstructions + "</p>";
      await Promise.all([
        sendEmail(process.env.OMNI_ORDER_EMAIL || "Jonathan@OmniAIHub.net", "New paid OmniAIHub order " + order.id, html),
        sendEmail(order.customer.email, "Payment confirmed — OmniAIHub order " + order.id, "<p>Thank you, " + safeName + ". Your payment of $" + order.amount + " for " + order.service + " is confirmed.</p><p>Order number: <strong>" + order.id + "</strong></p>")
      ]);
      return json(res, 200, { ok: true, orderId: order.id, status: "Paid" });
    }

    if (!adminOK(req)) return json(res, 401, { error: "Admin sign-in required. Set OMNI_ADMIN_PASSWORD in Vercel project environment variables." });
    if (req.method === "GET" && req.query?.action === "admin") {
      const data = await readData();
      return json(res, 200, { orders: data.orders, availability: data.availability, emailConfigured: Boolean(process.env.RESEND_API_KEY), paypalEnvironment: (process.env.PAYPAL_ENV || "live").toLowerCase() });
    }
    if (req.method === "PATCH" && req.query?.action === "admin") {
      const body = typeof req.body === "string" ? JSON.parse(req.body) : (req.body || {});
      const data = await readData();
      if (body.serviceId && SERVICES[body.serviceId] && typeof body.available === "boolean") {
        data.availability[body.serviceId] = body.available;
      } else if (body.orderId && body.status) {
        const order = data.orders.find(o => o.id === body.orderId);
        if (!order) return json(res, 404, { error: "Order not found." });
        if (!["Quote requested", "Contacted", "Quote sent", "Awaiting deposit", "New order", "In progress", "Waiting for customer", "Completed", "Declined", "Cancelled"].includes(body.status)) return json(res, 400, { error: "Invalid order status." });
        order.status = body.status;
        order.updatedAt = new Date().toISOString();
      } else return json(res, 400, { error: "Unsupported admin update." });
      await writeData(data);
      return json(res, 200, { ok: true });
    }
    return json(res, 405, { error: "Unsupported request." });
  } catch (error) {
    console.error("Omni orders API:", error);
    return json(res, 500, { error: error.message || "OmniAIHub order service failed." });
  }
};
