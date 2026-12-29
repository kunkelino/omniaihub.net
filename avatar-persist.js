(function () {
  if (window.self !== window.top) {
    try {
      if (typeof window.parent.__omniAttachFrameNav === "function") {
        window.parent.__omniAttachFrameNav(document);
      }
    } catch (e) {}
    return;
  }
  if (document.getElementById("jonathan-avatar-display")) return;

  var css = [
    ".avatar-corner{position:fixed;top:70px;right:18px;z-index:110;width:160px;height:212px;pointer-events:auto;background:#10172b;border:2px solid #a9dbe5;border-radius:18px;box-shadow:0 0 0 1px rgba(255,255,255,.85),0 8px 24px rgba(16,23,43,.22);overflow:hidden;isolation:isolate;transition:width .2s ease,height .2s ease}",
    ".avatar-corner::after{content:\"\";position:absolute;inset:0;z-index:4;pointer-events:none;border-radius:16px;box-shadow:inset 0 0 0 1px rgba(255,255,255,.35)}",
    ".avatar-viewport{position:absolute;inset:0;width:100%;height:100%;border-radius:16px;overflow:hidden;overflow:clip;-webkit-clip-path:inset(0 round 16px);clip-path:inset(0 round 16px);transform:translateZ(0);background:#10172b;cursor:move;touch-action:pan-y}",
    ".avatar-scale{position:absolute;left:50%;top:50%;width:156px;height:208px;transform-origin:center center;transform:translate(-50%,-50%) scale(var(--avatar-scale,1));transition:transform .2s ease}",
    ".avatar-corner lemon-slice-widget{display:block;width:156px;height:208px;min-width:156px;min-height:208px;max-width:none;max-height:none;margin:0;padding:0;border:0}",
    ".avatar-controls{position:absolute;left:50%;bottom:8px;transform:translateX(-50%);display:flex;gap:6px;z-index:5;white-space:nowrap}",
    ".avatar-controls button{border:0;border-radius:999px;padding:7px 12px;font:700 12px Arial,Helvetica,sans-serif;cursor:pointer;box-shadow:0 2px 8px rgba(0,0,0,.25)}",
    ".avatar-call-button{background:#16a34a;color:#fff}",
    ".avatar-call-button.in-call{background:#dc2626;color:#fff}",
    ".avatar-expand-button{background:#263b78;color:#fff}",
    "@media(max-width:620px),(max-height:520px){.avatar-corner{top:72px;right:10px;width:120px;height:159px}.avatar-scale{--avatar-scale:.75}.avatar-controls{bottom:6px;gap:5px}.avatar-controls button{padding:5px 9px;font-size:11px}}"
  ].join("");

  var styleEl = document.createElement("style");
  styleEl.textContent = css;
  (document.head || document.documentElement).appendChild(styleEl);

  function mountAvatar() {
    if (!document.body || document.getElementById("jonathan-avatar-display")) return;
    var aside = document.createElement("aside");
    aside.className = "avatar-corner";
    aside.id = "jonathan-avatar-display";
    aside.setAttribute("aria-label", "Jonathan AI avatar");
    aside.innerHTML =
      '<div class="avatar-viewport"><div class="avatar-scale" id="jonathan-avatar-scale">' +
      '<lemon-slice-widget id="jonathan-avatar-widget" agent-id="agent_85c199489c7893dd" inline initial-state="active" hide-ui custom-active-width="156" custom-active-height="208"></lemon-slice-widget>' +
      '</div></div>' +
      '<div class="avatar-controls">' +
      '<button class="avatar-call-button" id="jonathan-avatar-call" type="button">Call</button>' +
      '<button class="avatar-expand-button" id="jonathan-avatar-expand" type="button" aria-pressed="false">Expand</button>' +
      '</div>';
    document.body.appendChild(aside);

    if (!document.querySelector('script[src*="lemon-slice-widget"]')) {
      var mod = document.createElement("script");
      mod.type = "module";
      mod.src = "https://unpkg.com/@lemonsliceai/lemon-slice-widget";
      document.body.appendChild(mod);
    }

    var w = document.getElementById("jonathan-avatar-widget");
    var scaleEl = document.getElementById("jonathan-avatar-scale");
    var call = document.getElementById("jonathan-avatar-call");
    var expand = document.getElementById("jonathan-avatar-expand");
    var display = document.getElementById("jonathan-avatar-display");
    if (!w || !scaleEl || !call || !expand || !display) return;

    var BASE_W = 156, BASE_H = 208, BORDER = 4;
    var hasCustomPos = false;
    var inCall = false;

    function setCallState(active) {
      inCall = active;
      call.classList.toggle("in-call", active);
      call.textContent = active ? "End Call" : "Call";
      call.setAttribute("aria-pressed", String(active));
    }

    function resetAvatarWidget() {
      var fresh = document.createElement("lemon-slice-widget");
      fresh.id = "jonathan-avatar-widget";
      fresh.setAttribute("agent-id", w.getAttribute("agent-id") || "agent_85c199489c7893dd");
      fresh.setAttribute("inline", "");
      fresh.setAttribute("initial-state", "active");
      fresh.setAttribute("hide-ui", "");
      fresh.setAttribute("custom-active-width", "156");
      fresh.setAttribute("custom-active-height", "208");
      scaleEl.replaceChildren(fresh);
      w = fresh;
    }

    function syncAvatarLayout() {
      var vw = window.innerWidth;
      var vh = (window.visualViewport && window.visualViewport.height) || window.innerHeight;
      var open = display.classList.contains("expanded");
      var isPortraitPhone = vw <= 620;
      var isLandscapePhone = vw > 620 && vh <= 520;
      var marginX = isPortraitPhone || isLandscapePhone ? 10 : 18;
      var safeTop = 70;
      var maxInnerW = Math.max(96, vw - marginX * 2 - BORDER);
      var maxInnerH = Math.max(128, vh - safeTop - 12 - BORDER);
      var targetW = open
        ? (isPortraitPhone ? 220 : (isLandscapePhone ? 210 : 280))
        : (isPortraitPhone ? 116 : (isLandscapePhone ? 124 : BASE_W));
      var innerW = Math.max(96, Math.floor(Math.min(targetW, maxInnerW, maxInnerH * BASE_W / BASE_H)));
      var innerH = Math.round(innerW * BASE_H / BASE_W);
      var outerW = innerW + BORDER;
      var outerH = innerH + BORDER;
      var scale = Math.max(innerW / BASE_W, innerH / BASE_H) * 1.01;
      display.style.width = outerW + "px";
      display.style.height = outerH + "px";
      scaleEl.style.setProperty("--avatar-scale", scale.toFixed(4));
      if (hasCustomPos) {
        var curLeft = parseFloat(display.style.left) || marginX;
        var curTop = parseFloat(display.style.top) || safeTop;
        display.style.left = Math.max(6, Math.min(vw - outerW - 6, curLeft)) + "px";
        display.style.top = Math.max(6, Math.min(vh - outerH - 6, curTop)) + "px";
        display.style.right = "auto";
      } else {
        display.style.left = "auto";
        display.style.right = marginX + "px";
        display.style.top = Math.max(6, Math.min(vh - outerH - 8, safeTop)) + "px";
      }
    }

    syncAvatarLayout();
    window.addEventListener("resize", syncAvatarLayout);
    window.addEventListener("orientationchange", function () { setTimeout(syncAvatarLayout, 120); });
    if (window.visualViewport) window.visualViewport.addEventListener("resize", syncAvatarLayout);

    expand.addEventListener("click", function () {
      var open = display.classList.toggle("expanded");
      expand.setAttribute("aria-pressed", String(open));
      expand.textContent = open ? "Shrink" : "Expand";
      syncAvatarLayout();
    });

    var drag = null;
    display.addEventListener("pointerdown", function (e) {
      if (e.target.closest(".avatar-controls")) return;
      if (e.pointerType === "mouse" && e.button !== 0) return;
      var r = display.getBoundingClientRect();
      drag = { id: e.pointerId, x: e.clientX, y: e.clientY, left: r.left, top: r.top, moved: false };
      try { display.setPointerCapture(e.pointerId); } catch (_) {}
    });
    display.addEventListener("pointermove", function (e) {
      if (!drag || drag.id !== e.pointerId) return;
      if (e.pointerType === "mouse" && (e.buttons & 1) === 0) { drag = null; return; }
      var dx = e.clientX - drag.x, dy = e.clientY - drag.y;
      if (!drag.moved && Math.hypot(dx, dy) < 12) return;
      drag.moved = true;
      hasCustomPos = true;
      var vh = (window.visualViewport && window.visualViewport.height) || window.innerHeight;
      display.style.left = Math.max(6, Math.min(window.innerWidth - display.offsetWidth - 6, drag.left + dx)) + "px";
      display.style.top = Math.max(6, Math.min(vh - display.offsetHeight - 6, drag.top + dy)) + "px";
      display.style.right = "auto";
    });
    function stopDrag(e) {
      if (drag && (!e || e.pointerId === undefined || drag.id === e.pointerId)) {
        if (drag.moved) {
          display.dataset.dragged = "1";
          setTimeout(function () { delete display.dataset.dragged; }, 0);
        }
        try { if (e && e.pointerId !== undefined) display.releasePointerCapture(e.pointerId); } catch (_) {}
        drag = null;
      }
    }
    display.addEventListener("pointerup", stopDrag);
    display.addEventListener("pointercancel", stopDrag);
    window.addEventListener("pointerup", stopDrag);
    window.addEventListener("blur", function () { drag = null; });
    display.addEventListener("click", function (e) {
      if (display.dataset.dragged === "1") { e.preventDefault(); e.stopPropagation(); }
    }, true);

    call.addEventListener("click", async function () {
      call.disabled = true;
      if (inCall) {
        try {
          if (w.micOff) await w.micOff();
          if (w.mute) await w.mute();
        } catch (e) { console.error(e); }
        resetAvatarWidget();
        setCallState(false);
        call.disabled = false;
        return;
      }
      call.textContent = "Calling...";
      try {
        if (typeof w.micOn !== "function") {
          await new Promise(function (r) { setTimeout(r, 250); });
        }
        await w.micOn();
        await w.unmute();
        await w.sendMessage("Please greet the visitor now. Introduce yourself as Jonathan and invite them to talk with you.");
        setCallState(true);
      } catch (e) {
        console.error(e);
        setCallState(false);
        alert("The call could not start. Please allow microphone access and try again.");
      } finally {
        call.disabled = false;
      }
    });
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", mountAvatar);
  else mountAvatar();
})();
