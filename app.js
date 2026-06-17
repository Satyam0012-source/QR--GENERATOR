/* ============================================================
   QR TAG — App logic
   Handles: content-type tabs, dynamic form fields, building the
   string that gets encoded, live QR rendering via QRCode.js,
   and exporting the result as a PNG (or copying it to clipboard).
   ============================================================ */

(function () {
  "use strict";

  /* ---------- Field templates per content type ----------
     Each template describes the inputs shown for that tab and
     a `build(values)` function that turns those values into the
     exact string that gets encoded into the QR code. */
  const FIELD_TEMPLATES = {
    text: {
      fields: [
        { id: "text-value", label: "Text", type: "textarea", placeholder: "Type or paste anything…" }
      ],
      build: (v) => v["text-value"].trim()
    },

    url: {
      fields: [
        { id: "url-value", label: "Web address", type: "url", placeholder: "https://example.com" }
      ],
      build: (v) => {
        let url = v["url-value"].trim();
        if (url && !/^https?:\/\//i.test(url)) {
          url = "https://" + url;
        }
        return url;
      },
      validate: (v) => {
        const url = v["url-value"].trim();
        if (!url) return "";
        try {
          new URL(/^https?:\/\//i.test(url) ? url : "https://" + url);
          return "";
        } catch {
          return "That doesn't look like a valid web address.";
        }
      }
    },

    email: {
      fields: [
        { id: "email-address", label: "Email address", type: "email", placeholder: "name@example.com" },
        { id: "email-subject", label: "Subject (optional)", type: "text", placeholder: "Quick question" },
        { id: "email-body", label: "Message (optional)", type: "textarea", placeholder: "Hi there…" }
      ],
      build: (v) => {
        const address = v["email-address"].trim();
        if (!address) return "";
        const params = new URLSearchParams();
        if (v["email-subject"].trim()) params.set("subject", v["email-subject"].trim());
        if (v["email-body"].trim()) params.set("body", v["email-body"].trim());
        const query = params.toString();
        return `mailto:${address}${query ? "?" + query : ""}`;
      },
      validate: (v) => {
        const address = v["email-address"].trim();
        if (!address) return "";
        const looksValid = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address);
        return looksValid ? "" : "That doesn't look like a valid email address.";
      }
    },

    phone: {
      fields: [
        { id: "phone-number", label: "Phone number", type: "tel", placeholder: "+91 98765 43210" }
      ],
      build: (v) => {
        const digits = v["phone-number"].trim();
        return digits ? `tel:${digits.replace(/[^\d+]/g, "")}` : "";
      },
      validate: (v) => {
        const value = v["phone-number"].trim();
        if (!value) return "";
        const digitCount = value.replace(/[^\d]/g, "").length;
        return digitCount >= 7 ? "" : "Add a few more digits for a valid phone number.";
      }
    },

    wifi: {
      fields: [
        { id: "wifi-ssid", label: "Network name (SSID)", type: "text", placeholder: "Home WiFi" },
        { id: "wifi-password", label: "Password", type: "password", placeholder: "Leave blank if open network" },
        {
          id: "wifi-security", label: "Security", type: "select",
          options: [
            { value: "WPA", label: "WPA / WPA2" },
            { value: "WEP", label: "WEP" },
            { value: "nopass", label: "None (open network)" }
          ]
        }
      ],
      build: (v) => {
        const ssid = v["wifi-ssid"].trim();
        if (!ssid) return "";
        const security = v["wifi-security"];
        const escape = (str) => str.replace(/([\\;,:"])/g, "\\$1");
        const password = security === "nopass" ? "" : `P:${escape(v["wifi-password"])};`;
        return `WIFI:T:${security};S:${escape(ssid)};${password};`;
      }
    }
  };

  /* ---------- DOM references ---------- */
  const dynamicFields = document.getElementById("dynamicFields");
  const fieldMsg = document.getElementById("fieldMsg");
  const typeTabs = document.querySelectorAll(".type-tab");

  const sizeRange = document.getElementById("sizeRange");
  const sizeValue = document.getElementById("sizeValue");
  const fgColor = document.getElementById("fgColor");
  const bgColor = document.getElementById("bgColor");
  const errorLevel = document.getElementById("errorLevel");

  const qrContainer = document.getElementById("qrcode");
  const qrPlaceholder = document.getElementById("qrPlaceholder");
  const downloadBtn = document.getElementById("downloadPng");
  const copyBtn = document.getElementById("copyBtn");

  let activeType = "text";
  let qrInstance = null;
  let debounceTimer = null;

  /* ---------- Rendering the form fields for the active tab ---------- */
  function renderFields(type) {
    const template = FIELD_TEMPLATES[type];
    dynamicFields.innerHTML = "";

    template.fields.forEach((field) => {
      const wrapper = document.createElement("div");
      wrapper.className = "field";

      const label = document.createElement("label");
      label.setAttribute("for", field.id);
      label.textContent = field.label;
      wrapper.appendChild(label);

      let input;
      if (field.type === "textarea") {
        input = document.createElement("textarea");
      } else if (field.type === "select") {
        input = document.createElement("select");
        field.options.forEach((opt) => {
          const optionEl = document.createElement("option");
          optionEl.value = opt.value;
          optionEl.textContent = opt.label;
          input.appendChild(optionEl);
        });
      } else {
        input = document.createElement("input");
        input.type = field.type;
      }

      input.id = field.id;
      if (field.placeholder) input.placeholder = field.placeholder;
      input.addEventListener("input", scheduleUpdate);
      if (field.type === "select") {
        input.addEventListener("change", scheduleUpdate);
      }

      wrapper.appendChild(input);
      dynamicFields.appendChild(wrapper);
    });
  }

  /* ---------- Collecting current field values ---------- */
  function collectValues(type) {
    const values = {};
    FIELD_TEMPLATES[type].fields.forEach((field) => {
      const el = document.getElementById(field.id);
      values[field.id] = el ? el.value : "";
    });
    return values;
  }

  /* ---------- Debounce so the QR doesn't regenerate on every keystroke ---------- */
  function scheduleUpdate() {
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(updateQRCode, 220);
  }

  /* ---------- Building the QR code ---------- */
  function updateQRCode() {
    const template = FIELD_TEMPLATES[activeType];
    const values = collectValues(activeType);

    const warning = template.validate ? template.validate(values) : "";
    fieldMsg.textContent = warning;

    const data = warning ? "" : template.build(values);

    if (!data) {
      clearQRCode();
      return;
    }

    renderQRCode(data);
  }

  function clearQRCode() {
    qrContainer.innerHTML = "";
    qrContainer.classList.remove("has-code");
    qrPlaceholder.classList.remove("is-hidden");
    downloadBtn.disabled = true;
    copyBtn.disabled = true;
    qrInstance = null;
  }

  function renderQRCode(data) {
    qrContainer.innerHTML = "";

    qrInstance = new QRCode(qrContainer, {
      text: data,
      width: Number(sizeRange.value),
      height: Number(sizeRange.value),
      colorDark: fgColor.value,
      colorLight: bgColor.value,
      correctLevel: QRCode.CorrectLevel[errorLevel.value]
    });

    qrContainer.classList.add("has-code");
    qrPlaceholder.classList.add("is-hidden");
    downloadBtn.disabled = false;
    copyBtn.disabled = !canCopyImages();
  }

  function canCopyImages() {
    return Boolean(window.ClipboardItem && navigator.clipboard && navigator.clipboard.write);
  }

  /* ---------- Tab switching ---------- */
  function setActiveType(type) {
    activeType = type;

    typeTabs.forEach((tab) => {
      const isActive = tab.dataset.type === type;
      tab.classList.toggle("is-active", isActive);
      tab.setAttribute("aria-selected", String(isActive));
    });

    fieldMsg.textContent = "";
    renderFields(type);
    clearQRCode();
  }

  typeTabs.forEach((tab) => {
    tab.addEventListener("click", () => setActiveType(tab.dataset.type));
  });

  /* ---------- Global controls (size, colors, error correction) ---------- */
  sizeRange.addEventListener("input", () => {
    sizeValue.textContent = `${sizeRange.value} px`;
    scheduleUpdate();
  });

  [fgColor, bgColor, errorLevel].forEach((el) => {
    el.addEventListener("input", scheduleUpdate);
    el.addEventListener("change", scheduleUpdate);
  });

  /* ---------- Download as PNG ---------- */
  downloadBtn.addEventListener("click", () => {
    const canvas = qrContainer.querySelector("canvas");
    if (!canvas) return;

    const link = document.createElement("a");
    link.download = "qr-tag.png";
    link.href = canvas.toDataURL("image/png");
    link.click();
  });

  /* ---------- Copy generated image to clipboard ---------- */
  copyBtn.addEventListener("click", async () => {
    const canvas = qrContainer.querySelector("canvas");
    if (!canvas || !canCopyImages()) return;

    try {
      const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
      await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
      flashButtonLabel(copyBtn, "Copied!");
    } catch (err) {
      flashButtonLabel(copyBtn, "Couldn't copy");
    }
  });

  function flashButtonLabel(button, message) {
    const original = button.textContent;
    button.textContent = message;
    setTimeout(() => {
      button.textContent = original;
    }, 1600);
  }

  /* ---------- Init ---------- */
  setActiveType(activeType);
})();
