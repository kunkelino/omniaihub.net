const { get, put } = require("@vercel/blob");
const crypto = require("crypto");

const SERVICES = {
  // Legacy IDs retained so older records remain readable.
  video: { name: "Video editing (legacy)", price: 0.05 },
  promo: { name: "Promotional video (legacy)", price: 129 },
  design: { name: "Digital design (legacy)", price: 49 },
  website: { name: "Website content (legacy)", price: 99 },
  landing: { name: "One-page website", price: 225 },
  business: { name: "Small business website", price: 495 },
  customsite: { name: "Custom / larger website", price: 895 },
  redesign: { name: "Website redesign", price: 350 },
  ecommerce: { name: "Online store / ordering", price: 0 },
  webedit: { name: "Website edits & fixes", price: 50 },
  prototype: { name: "App concept / prototype", price: 350 },
  webapp: { name: "Interactive web app", price: 0 },
  aiintegration: { name: "AI integration / automation", price: 0 },
  graphic: { name: "Promotional graphic", price: 50 },
  socialpack: { name: "Five social graphics", price: 150 },
  videoedit: { name: "Video editing", price: 50 },
  ai15: { name: "15-second AI social ad", price: 75 },
  ai30: { name: "30-second AI social ad", price: 125 },
  ai45: { name: "45-second AI advertisement", price: 175 },
  ai60: { name: "60-second AI advertisement", price: 225 }
};

const ALLOWED_STATUSES = [
  "New order",
  "Pending / Worked On",
  "Finished",
  "Quote requested",
  "Contacted",
  "Quote sent",
  "Awaiting deposit",
  "Awaiting payment",
  "In progress",
  "Waiting for customer",
  "Completed",
  "Declined",
  "Cancelled"
];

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
  try {
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: "Bearer " + process.env.RESEND_API_KEY, "Content-Type": "application/json" },
      body: JSON.stringify({ from: process.env.OMNI_EMAIL_FROM || "OmniAIHub Orders <orders@omniaihub.net>", to: [to], subject, html })
    });
    if (!response.ok) console.error("Omni order email failed:", await response.text());
    return response.ok;
  } catch (err) {
    console.error("Omni order email error:", err);
    return false;
  }
}

function json(res, status, body) { return res.status(status).json(body); }

function adminOK(req) {
  const expected = process.env.OMNI_ADMIN_PASSWORD || "";
  const supplied = String(req.headers["x-admin-password"] || "");
  return Boolean(expected && supplied && supplied.length === expected.length &&
    crypto.timingSafeEqual(Buffer.from(supplied), Buffer.from(expected)));
}

function clean(value, max) { return String(value || "").trim().slice(0, max); }

function escapeHtml(value) {
  return String(value || "").replace(/[&<>"]/g, ch => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[ch]));
}

function parseCustomer(body) {
  return {
    name: clean(body.name, 120),
    email: clean(body.email, 254).toLowerCase(),
    company: clean(body.company, 120),
    referenceUrl: clean(body.referenceUrl, 500),
    instructions: clean(body.instructions, 4000),
    dueDate: clean(body.dueDate, 10)
  };
}

function validateCustomer(customer) {
  if (!customer.name || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(customer.email) || customer.instructions.length < 10) {
    return "Please provide your name, a valid email address, and at least 10 characters describing the project.";
  }
  if (customer.referenceUrl && !/^https?:\/\//i.test(customer.referenceUrl)) {
    return "Please enter a complete website link beginning with https:// or http://.";
  }
  if (customer.dueDate) {
    const due = new Date(customer.dueDate + "T12:00:00");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(customer.dueDate) || !Number.isFinite(due.getTime()) || due <= new Date()) {
      return "Choose a future target date, or leave the date blank.";
    }
  }
  return null;
}

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Vary", "Origin");
  if (req.method === "OPTIONS") return res.status(204).end();

  try {
    if (req.method === "GET" && req.query?.action === "public") {
      const data = await readData();
      return json(res, 200, {
        services: Object.entries(SERVICES).map(([id, s]) => ({ id, ...s, available: data.availability[id] !== false })),
        paypalConfigured: Boolean(process.env.PAYPAL_CLIENT_ID && process.env.PAYPAL_CLIENT_SECRET)
      });
    }

    if (req.method === "POST" && req.query?.action === "request") {
      const body = typeof req.body === "string" ? JSON.parse(req.body) : (req.body || {});
      if (clean(body.companyWebsite, 200)) return json(res, 200, { ok: true, orderId: "Received", emailSent: true });
      const serviceId = clean(body.serviceId, 30);
      const service = SERVICES[serviceId];
      if (!service) return json(res, 400, { error: "Choose a valid service." });
      const data = await readData();
      if (data.availability[serviceId] === false) return json(res, 409, { error: "This service is temporarily unavailable. Please contact OmniAIHub." });

      const customer = parseCustomer(body);
      const errMsg = validateCustomer(customer);
      if (errMsg) return json(res, 400, { error: errMsg });

      const orderId = "OMNI-Q-" + Date.now().toString(36).toUpperCase() + "-" + crypto.randomBytes(3).toString("hex").toUpperCase();
      const amount = service.price > 0 ? "Starting at $" + service.price.toFixed(2) : "Custom quote";
      const order = {
        id: orderId,
        serviceId,
        service: service.name,
        amount,
        currency: "USD",
        customer,
        status: "New order",
        paymentStatus: "Not paid yet",
        quoteRequest: true,
        createdAt: new Date().toISOString()
      };
      data.orders.unshift(order);
      await writeData(data);

      const details = "<p>New OmniAIHub order / quote request <strong>" + orderId + "</strong></p>" +
        "<p>" + escapeHtml(customer.name) + " · " + escapeHtml(customer.email) + "</p>" +
        "<p>" + escapeHtml(customer.company || "No company") + " · " + escapeHtml(service.name) + " · " + escapeHtml(amount) + "</p>" +
        "<p>Target date: " + escapeHtml(customer.dueDate || "Not specified") + "</p>" +
        "<p>Website / Link: " + escapeHtml(customer.referenceUrl || "Not provided") + "</p>" +
        "<p>Project details:<br>" + escapeHtml(customer.instructions).replace(/\n/g, "<br>") + "</p>";

      const [adminSent] = await Promise.all([
        sendEmail(process.env.OMNI_ORDER_EMAIL || "Jonathan@OmniAIHub.net", "New OmniAIHub order " + orderId, details),
        sendEmail(customer.email, "We received your OmniAIHub order request " + orderId,
          "<p>Thank you, " + escapeHtml(customer.name) + ". Your request for <strong>" + escapeHtml(service.name) + "</strong> has been received.</p><p>Reference: <strong>" + orderId + "</strong></p><p>Jonathan will review the project and follow up with a written scope, exact price, and proposed timeline.</p>")
      ]);

      return json(res, 200, { ok: true, orderId, status: "New order", emailSent: Boolean(adminSent) });
    }

    if (req.method === "POST" && req.query?.action === "create") {
      if (String(process.env.OMNI_PAYMENTS_ENABLED || "").toLowerCase() !== "true") {
        return json(res, 503, { error: "PayPal checkout is temporarily paused. Please submit a project request instead." });
      }
      const body = typeof req.body === "string" ? JSON.parse(req.body) : (req.body || {});
      if (clean(body.companyWebsite, 200)) return json(res, 400, { error: "Invalid submission." });
      const serviceId = clean(body.serviceId, 30);
      const service = SERVICES[serviceId];
      if (!service) return json(res, 400, { error: "Choose a valid service." });
      const data = await readData();
      if (data.availability[serviceId] === false) return json(res, 409, { error: "This service is temporarily unavailable. Please choose another service." });

      const customer = parseCustomer(body);
      const errMsg = validateCustomer(customer);
      if (errMsg) return json(res, 400, { error: errMsg });

      let numericAmount = Number(body.customAmount);
      if (!Number.isFinite(numericAmount) || numericAmount <= 0) {
        numericAmount = service.price;
      }
      if (!Number.isFinite(numericAmount) || numericAmount < 1 || numericAmount > 50000) {
        return json(res, 400, { error: "Enter a valid PayPal payment amount between $1.00 and $50,000.00." });
      }
      const formattedAmount = numericAmount.toFixed(2);

      const orderId = "OMNI-" + Date.now().toString(36).toUpperCase() + "-" + crypto.randomBytes(3).toString("hex").toUpperCase();
      const order = {
        id: orderId,
        serviceId,
        service: service.name,
        amount: formattedAmount,
        currency: "USD",
        customer,
        status: "Awaiting payment",
        paymentStatus: "Pending",
        quoteRequest: false,
        createdAt: new Date().toISOString(),
        paypalOrderId: null
      };
      data.orders.unshift(order);
      await writeData(data);

      const token = await paypalToken();
      const response = await fetch(paypalBase() + "/v2/checkout/orders", {
        method: "POST",
        headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
        body: JSON.stringify({
          intent: "CAPTURE",
          purchase_units: [{
            reference_id: orderId,
            custom_id: orderId,
            description: "OmniAIHub — " + service.name,
            amount: { currency_code: "USD", value: formattedAmount }
          }]
        })
      });
      const paypal = await response.json();
      if (!response.ok || !paypal.id) throw new Error("PayPal could not create the checkout. Please try again.");
      order.paypalOrderId = paypal.id;
      await writeData(data);
      return json(res, 200, { id: paypal.id, orderId, amount: formattedAmount });
    }

    if (req.method === "POST" && req.query?.action === "capture") {
      const body = typeof req.body === "string" ? JSON.parse(req.body) : (req.body || {});
      const paypalOrderId = clean(body.orderID, 100);
      if (!paypalOrderId) return json(res, 400, { error: "Missing PayPal order ID." });
      const data = await readData();
      const order = data.orders.find(o => o.paypalOrderId === paypalOrderId);
      if (!order) return json(res, 404, { error: "Order record not found. Contact OmniAIHub before retrying payment." });
      if (order.paymentStatus === "Paid") return json(res, 200, { ok: true, orderId: order.id, alreadyCaptured: true, emailSent: true });

      const token = await paypalToken();
      const detailsResponse = await fetch(paypalBase() + "/v2/checkout/orders/" + encodeURIComponent(paypalOrderId), {
        headers: { Authorization: "Bearer " + token }
      });
      const details = await detailsResponse.json();
      const unit = details.purchase_units?.[0];
      if (!detailsResponse.ok || unit?.custom_id !== order.id || unit?.amount?.currency_code !== "USD" || unit?.amount?.value !== order.amount) {
        return json(res, 400, { error: "The PayPal order details did not match this OmniAIHub order." });
      }

      const captureResponse = await fetch(paypalBase() + "/v2/checkout/orders/" + encodeURIComponent(paypalOrderId) + "/capture", {
        method: "POST",
        headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" }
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

      const html = "<p>New PAID OmniAIHub order <strong>" + order.id + "</strong></p>" +
        "<p>" + escapeHtml(order.customer.name) + " · " + escapeHtml(order.customer.email) + "</p>" +
        "<p>" + escapeHtml(order.service) + " — $" + escapeHtml(order.amount) + " USD (PayPal Capture: " + escapeHtml(capture.id) + ")</p>" +
        "<p>Target date: " + escapeHtml(order.customer.dueDate || "Not specified") + "</p>" +
        "<p>Website / Link: " + escapeHtml(order.customer.referenceUrl || "Not provided") + "</p>" +
        "<p>Project details:<br>" + escapeHtml(order.customer.instructions).replace(/\n/g, "<br>") + "</p>";

      const [adminSent] = await Promise.all([
        sendEmail(process.env.OMNI_ORDER_EMAIL || "Jonathan@OmniAIHub.net", "New PAID OmniAIHub order " + order.id, html),
        sendEmail(order.customer.email, "Payment confirmed — OmniAIHub order " + order.id,
          "<p>Thank you, " + escapeHtml(order.customer.name) + ". Your payment of $" + escapeHtml(order.amount) + " for " + escapeHtml(order.service) + " is confirmed.</p><p>Order number: <strong>" + order.id + "</strong></p>")
      ]);

      return json(res, 200, { ok: true, orderId: order.id, status: "Paid", amount: order.amount, captureId: capture.id, emailSent: Boolean(adminSent) });
    }

    if (!adminOK(req)) return json(res, 401, { error: "Admin sign-in required. Enter your OMNI_ADMIN_PASSWORD configured in Vercel." });

    if (req.method === "GET" && req.query?.action === "admin") {
      const data = await readData();
      return json(res, 200, {
        orders: data.orders,
        availability: data.availability,
        emailConfigured: Boolean(process.env.RESEND_API_KEY),
        paypalEnvironment: (process.env.PAYPAL_ENV || "live").toLowerCase()
      });
    }

    if (req.method === "PATCH" && req.query?.action === "admin") {
      const body = typeof req.body === "string" ? JSON.parse(req.body) : (req.body || {});
      const data = await readData();
      if (body.serviceId && SERVICES[body.serviceId] && typeof body.available === "boolean") {
        data.availability[body.serviceId] = body.available;
      } else if (body.orderId && body.status) {
        const order = data.orders.find(o => o.id === body.orderId);
        if (!order) return json(res, 404, { error: "Order not found." });
        if (!ALLOWED_STATUSES.includes(body.status)) return json(res, 400, { error: "Invalid order status." });
        order.status = body.status;
        order.updatedAt = new Date().toISOString();
      } else {
        return json(res, 400, { error: "Unsupported admin update." });
      }
      await writeData(data);
      return json(res, 200, { ok: true });
    }

    if (req.method === "DELETE" && req.query?.action === "admin") {
      const body = typeof req.body === "string" ? JSON.parse(req.body) : (req.body || {});
      const orderId = clean(body.orderId, 80);
      if (!orderId) return json(res, 400, { error: "Missing orderId." });
      const data = await readData();
      const before = data.orders.length;
      data.orders = data.orders.filter(o => o.id !== orderId);
      if (data.orders.length === before) return json(res, 404, { error: "Order not found." });
      await writeData(data);
      return json(res, 200, { ok: true });
    }

    return json(res, 405, { error: "Unsupported request." });
  } catch (error) {
    console.error("Omni orders API:", error);
    return json(res, 500, { error: error.message || "OmniAIHub order service failed." });
  }
};
