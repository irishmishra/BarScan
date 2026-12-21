/* =========================================================
   BarScan — webcam barcode scanner
   Engine 1: native BarcodeDetector (Chrome / Edge)
   Engine 2: ZXing-js fallback (loaded from CDN)
   ========================================================= */

(() => {
  "use strict";

  // ---------- Elements ----------
  const video      = document.getElementById("video");
  const stage      = document.getElementById("stage");
  const overlay    = document.getElementById("overlay");
  const detectBox  = document.getElementById("detectBox");
  const placeholder= document.getElementById("placeholder");
  const statusPill = document.getElementById("statusPill");
  const engineBadge= document.getElementById("engineBadge");

  const startBtn   = document.getElementById("startBtn");
  const stopBtn    = document.getElementById("stopBtn");
  const flipBtn    = document.getElementById("flipBtn");
  const imageBtn   = document.getElementById("imageBtn");
  const fileInput  = document.getElementById("fileInput");
  const clearBtn   = document.getElementById("clearBtn");
  const exportBtn  = document.getElementById("exportBtn");

  const soundToggle   = document.getElementById("soundToggle");
  const vibrateToggle = document.getElementById("vibrateToggle");
  const lookupToggle  = document.getElementById("lookupToggle");
  const formatFilter  = document.getElementById("formatFilter");

  const productCard     = document.getElementById("productCard");
  const productSrc      = document.getElementById("productSrc");
  const productLoading  = document.getElementById("productLoading");
  const productEmpty    = document.getElementById("productEmpty");
  const productBody     = document.getElementById("productBody");
  const productImg      = document.getElementById("productImg");
  const productName     = document.getElementById("productName");
  const productBrand    = document.getElementById("productBrand");
  const productChips    = document.getElementById("productChips");
  const productIngredients = document.getElementById("productIngredients");
  const productLink     = document.getElementById("productLink");

  const lastResult = document.getElementById("lastResult");
  const historyEl  = document.getElementById("history");
  const countLabel = document.getElementById("countLabel");

  // ---------- State ----------
  let stream = null;
  let running = false;
  let rafId = null;
  let facingMode = "environment";
  let scans = [];
  let lastValue = "";
  let lastAt = 0;
  let audioCtx = null;

  // Product lookup
  const productCache = new Map(); // barcode -> product | null
  let lookupSeq = 0;

  // Format groups -> native detector format names
  const NATIVE_FORMATS = {
    all: undefined,
    ean: ["ean_13", "ean_8", "upc_a", "upc_e", "itf"],
    code128: ["code_128", "code_39", "code_93"],
    qr: ["qr_code", "data_matrix", "aztec", "pdf_417"],
  };

  // Format groups -> ZXing BarcodeFormat names
  const ZXING_FORMATS = {
    all: undefined,
    ean: ["EAN_13", "EAN_8", "UPC_A", "UPC_E", "ITF"],
    code128: ["CODE_128", "CODE_39", "CODE_93"],
    qr: ["QR_CODE", "DATA_MATRIX", "AZTEC", "PDF_417"],
  };

  // =========================================================
  // Engine setup
  // =========================================================
  const hasNative = "BarcodeDetector" in window;
  const hasZXing = typeof window.ZXing !== "undefined";

  let nativeDetector = null;
  let zxingReader = null;
  let zxingCanvas = null;
  let zxingCtx = null;

  function currentEngine() {
    if (hasNative) return "native";
    if (hasZXing) return "zxing";
    return null;
  }

  function makeNativeDetector() {
    const wanted = NATIVE_FORMATS[formatFilter.value];
    try {
      return wanted ? new BarcodeDetector({ formats: wanted }) : new BarcodeDetector();
    } catch (err) {
      console.warn("BarcodeDetector init failed, using defaults:", err);
      return new BarcodeDetector();
    }
  }

  function makeZXingReader() {
    const reader = new window.ZXing.MultiFormatReader();
    reader.setHints(buildZXingHints());
    return reader;
  }

  function initEngine() {
    const engine = currentEngine();
    if (engine === "native") {
      nativeDetector = makeNativeDetector();
      engineBadge.textContent = "native BarcodeDetector";
      engineBadge.dataset.ready = "true";
    } else if (engine === "zxing") {
      zxingReader = makeZXingReader();
      zxingCanvas = document.createElement("canvas");
      zxingCtx = zxingCanvas.getContext("2d", { willReadFrequently: true });
      engineBadge.textContent = "ZXing fallback";
      engineBadge.dataset.ready = "true";
    } else {
      engineBadge.textContent = "no decoder available";
      engineBadge.dataset.ready = "false";
      showStatus("No barcode decoder could be loaded. Check your connection and reload.", "error", 8000);
    }
    return engine;
  }

  // =========================================================
  // Camera
  // =========================================================
  async function startCamera() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      throw new Error(
        "Camera API unavailable. Open this page over HTTPS or on localhost."
      );
    }
    stopCamera();

    const constraints = {
      audio: false,
      video: {
        facingMode: { ideal: facingMode },
        width: { ideal: 1280 },
        height: { ideal: 720 },
      },
    };

    stream = await navigator.mediaDevices.getUserMedia(constraints);
    video.srcObject = stream;
    await video.play();

    // Re-apply resolution-dependent canvas sizing after metadata loads
    if (currentEngine() === "zxing") {
      await new Promise((res) => {
        if (video.readyState >= 1) return res();
        video.onloadedmetadata = () => res();
      });
      zxingCanvas.width = video.videoWidth || 640;
      zxingCanvas.height = video.videoHeight || 480;
    }
  }

  function stopCamera() {
    if (stream) {
      stream.getTracks().forEach((t) => t.stop());
      stream = null;
    }
    video.srcObject = null;
  }

  // =========================================================
  // Scanning loop
  // =========================================================
  async function loop() {
    if (!running) return;

    try {
      const detections = await detectOnce();
      if (detections && detections.length) {
        handleDetection(detections[0]);
        drawBox(detections[0].boundingBox);
      } else {
        hideBox();
      }
    } catch (err) {
      console.warn("Detection error:", err);
    }

    // ~12 fps is plenty for barcodes and keeps the CPU sane
    rafId = setTimeout(() => requestAnimationFrame(loop), 80);
  }

  async function detectOnce() {
    if (!video.videoWidth) return null;
    return decodeFrame(video, video.videoWidth, video.videoHeight);
  }

  /**
   * Run the active engine over any visual source (video frame, image file…).
   * Returns an array of detections, or null when nothing was found.
   */
  async function decodeFrame(source, width, height) {
    const engine = currentEngine();

    if (engine === "native") {
      if (!nativeDetector) nativeDetector = makeNativeDetector();
      try {
        return await nativeDetector.detect(source);
      } catch (err) {
        console.warn("Native detection failed:", err);
        return null;
      }
    }

    if (engine === "zxing" && width && height) {
      const ZX = window.ZXing;

      // Paint white first: transparent PNGs otherwise read as solid black.
      zxingCanvas.width = width;
      zxingCanvas.height = height;
      zxingCtx.fillStyle = "#ffffff";
      zxingCtx.fillRect(0, 0, width, height);
      zxingCtx.drawImage(source, 0, 0, width, height);

      try {
        const sourceLum = new ZX.HTMLCanvasElementLuminanceSource(zxingCanvas);
        const bitmap = new ZX.BinaryBitmap(new ZX.HybridBinarizer(sourceLum));
        const result = zxingReader.decode(bitmap);

        // This ZXing build ignores the POSSIBLE_FORMATS hint, so enforce
        // the symbology filter on the result ourselves.
        const wanted = ZXING_FORMATS[formatFilter.value];
        if (wanted) {
          const name = ZX.BarcodeFormat[result.getBarcodeFormat()];
          if (!wanted.includes(name)) return null;
        }

        return [{
          rawValue: result.getText(),
          format: ZX.BarcodeFormat[result.getBarcodeFormat()] || "unknown",
          boundingBox: zxingBoxToRect(result.getResultPoints(), zxingCanvas),
        }];
      } catch (err) {
        // ZXing throws NotFoundException on every empty frame — that's normal.
        return null;
      }
    }

    return null;
  }

  function buildZXingHints() {
    const ZX = window.ZXing;
    const hints = new Map();
    // NOTE: POSSIBLE_FORMATS is unreliable in this build, so the symbology
    // filter is enforced on the decoded result instead (see detectOnce).
    hints.set(ZX.DecodeHintType.TRY_HARDER, true);
    return hints;
  }

  /** Convert ZXing result points into a normalized rect on the canvas. */
  function zxingBoxToRect(points, canvas) {
    if (!points || !points.length) return null;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const p of points) {
      const x = p.getX(), y = p.getY();
      minX = Math.min(minX, x); maxX = Math.max(maxX, x);
      minY = Math.min(minY, y); maxY = Math.max(maxY, y);
    }
    const pad = 12;
    return {
      x: Math.max(0, minX - pad),
      y: Math.max(0, minY - pad),
      width: Math.min(canvas.width, maxX - minX + pad * 2),
      height: Math.min(canvas.height, maxY - minY + pad * 2),
      canvasWidth: canvas.width,
      canvasHeight: canvas.height,
    };
  }

  // =========================================================
  // Results
  // =========================================================
  function handleDetection(det) {
    const now = Date.now();
    const value = det.rawValue;

    // Debounce: ignore repeats of the same code within 2 seconds
    if (value === lastValue && now - lastAt < 2000) return;
    lastValue = value;
    lastAt = now;

    const format = normalizeFormat(det.format);
    addScan(value, format);
    beep();
    const canVibrate =
      vibrateToggle.checked &&
      navigator.vibrate &&
      (!navigator.userActivation || navigator.userActivation.hasBeenActive);
    if (canVibrate) navigator.vibrate(60);

    showStatus("✓ " + format.toUpperCase() + " detected", "ok", 1400);
    updateProduct(value);
  }

  function normalizeFormat(fmt) {
    if (!fmt) return "unknown";
    const f = String(fmt).toLowerCase();

    // Native detector returns snake_case, ZXing returns enum names
    if (f.includes("qr")) return "qr_code";
    if (f.includes("data_matrix")) return "data_matrix";
    if (f.includes("aztec")) return "aztec";
    if (f.includes("pdf")) return "pdf_417";
    if (f.includes("ean_13") || f === "ean13") return "ean_13";
    if (f.includes("ean_8") || f === "ean8") return "ean_8";
    if (f.includes("upc_a") || f === "upca") return "upc_a";
    if (f.includes("upc_e") || f === "upce") return "upc_e";
    if (f.includes("code_128") || f === "code128") return "code_128";
    if (f.includes("code_39") || f === "code39") return "code_39";
    if (f.includes("code_93") || f === "code93") return "code_93";
    if (f.includes("itf")) return "itf";
    if (f.includes("codabar")) return "codabar";
    return f;
  }

  function addScan(value, format) {
    const scan = { value, format, time: new Date().toISOString() };
    scans.unshift(scan);
    if (scans.length > 200) scans.pop();
    renderLast(scan);
    renderHistory();
    updateCount();
  }

  function renderLast(scan) {
    lastResult.innerHTML = "";

    const val = document.createElement("p");
    val.className = "last-result__value";
    val.textContent = scan.value;

    const meta = document.createElement("div");
    meta.className = "last-result__meta";

    const tag = document.createElement("span");
    tag.className = "tag";
    tag.textContent = scan.format.replace(/_/g, " ");

    const time = document.createElement("span");
    time.className = "last-result__time";
    time.textContent = new Date(scan.time).toLocaleTimeString();

    const copy = document.createElement("button");
    copy.className = "copy-btn";
    copy.textContent = "Copy";
    copy.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(scan.value);
        copy.textContent = "Copied!";
        setTimeout(() => (copy.textContent = "Copy"), 1200);
      } catch {
        copy.textContent = "Failed";
        setTimeout(() => (copy.textContent = "Copy"), 1200);
      }
    });

    meta.append(tag, time, copy);
    lastResult.append(val, meta);
  }

  function renderHistory() {
    historyEl.innerHTML = "";
    scans.forEach((scan, i) => {
      const li = document.createElement("li");

      const idx = document.createElement("span");
      idx.className = "history__idx";
      idx.textContent = String(scans.length - i);

      const body = document.createElement("div");
      body.className = "history__body";

      const value = document.createElement("div");
      value.className = "history__value";
      value.textContent = scan.value;

      const sub = document.createElement("div");
      sub.className = "history__sub";
      sub.textContent =
        scan.format.replace(/_/g, " ") +
        " · " +
        new Date(scan.time).toLocaleTimeString();

      body.append(value, sub);
      li.append(idx, body);
      li.title = "Click to copy";
      li.addEventListener("click", async () => {
        try {
          await navigator.clipboard.writeText(scan.value);
          showStatus("Copied to clipboard", "ok", 1200);
        } catch { /* clipboard unavailable */ }
      });

      historyEl.append(li);
    });
  }

  function updateCount() {
    countLabel.textContent = scans.length + (scans.length === 1 ? " scan" : " scans");
  }

  // =========================================================
  // Product lookup
  // Tries Open Food / Beauty / Products Facts, then Wikidata.
  // All four endpoints are CORS-enabled and key-free.
  // =========================================================
  const PRODUCT_FIELDS = [
    "product_name", "generic_name", "brands", "quantity", "image_front_url",
    "image_url", "categories", "nutriscore_grade", "ingredients_text", "url",
  ].join(",");

  const OPEN_FACTS_SOURCES = [
    {
      name: "Open Food Facts",
      api: (c) => `https://world.openfoodfacts.org/api/v2/product/${c}.json?fields=${PRODUCT_FIELDS}`,
      page: (c) => `https://world.openfoodfacts.org/product/${c}`,
    },
    {
      name: "Open Beauty Facts",
      api: (c) => `https://world.openbeautyfacts.org/api/v0/product/${c}.json`,
      page: (c) => `https://world.openbeautyfacts.org/product/${c}`,
    },
    {
      name: "Open Products Facts",
      api: (c) => `https://world.openproductsfacts.org/api/v0/product/${c}.json`,
      page: (c) => `https://world.openproductsfacts.org/product/${c}`,
    },
  ];

  /** Only run network lookups for things that look like product codes. */
  function isLookupCode(code) {
    if (typeof code !== "string") return false;
    if (/^[0-9]{8,14}$/.test(code)) return true;                 // EAN/UPC/ITF
    return /^[A-Za-z0-9][A-Za-z0-9._-]{3,38}$/.test(code);      // SKU-style, no URLs
  }

  function fromOpenFacts(data, source, code) {
    const p = data && data.product;
    if (!p || data.status !== 1) return null;

    const name = String(p.product_name || p.generic_name || "").trim();
    if (!name) return null;

    const grade = String(p.nutriscore_grade || "").trim().toLowerCase();
    const categories = String(p.categories || "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);

    return {
      name,
      brand: String(p.brands || "").split(",")[0].trim(),
      quantity: String(p.quantity || "").trim(),
      image: p.image_front_url || p.image_url || "",
      categories,
      nutri: /^[a-e]$/.test(grade) ? grade : "",
      ingredients: String(p.ingredients_text || "").trim(),
      url: p.url || source.page(code),
      source: source.name,
    };
  }

  async function lookupWikidata(code) {
    const query =
      'SELECT ?item ?itemLabel ?itemDescription WHERE { ' +
      `?item wdt:P7902 "${code}". ` +
      'SERVICE wikibase:label { bd:serviceParam wikibase:language "en". } } LIMIT 1';
    const res = await fetch(
      "https://query.wikidata.org/sparql?query=" + encodeURIComponent(query),
      { headers: { Accept: "application/sparql-results+json" } }
    );
    if (!res.ok) return null;

    const data = await res.json();
    const row = data.results && data.results.bindings && data.results.bindings[0];
    if (!row || !row.itemLabel) return null;

    return {
      name: row.itemLabel.value,
      brand: "",
      quantity: "",
      image: "",
      categories: row.itemDescription ? [row.itemDescription.value] : [],
      nutri: "",
      ingredients: "",
      url: row.item.value,
      source: "Wikidata",
    };
  }

  async function lookupProduct(code) {
    if (productCache.has(code)) return productCache.get(code);

    let found = null;
    for (const source of OPEN_FACTS_SOURCES) {
      try {
        const res = await fetch(source.api(code));
        if (!res.ok) continue; // 404 = not in this database
        found = fromOpenFacts(await res.json(), source, code);
        if (found) break;
      } catch (err) {
        console.warn(source.name + " lookup failed:", err);
      }
    }
    if (!found) {
      try {
        found = await lookupWikidata(code);
      } catch (err) {
        console.warn("Wikidata lookup failed:", err);
      }
    }

    productCache.set(code, found); // cache misses too, so we don't re-hit the network
    return found;
  }

  // ---------- Product card rendering ----------
  function setProductState(state) {
    productLoading.hidden = state !== "loading";
    productEmpty.hidden = state !== "empty";
    productBody.hidden = state !== "body";
    productLink.hidden = state !== "body";
    productCard.hidden = false;
  }

  function clearProductImage() {
    productImg.hidden = true;
    productImg.removeAttribute("src");
  }

  function renderProductLoading() {
    setProductState("loading");
    productSrc.textContent = "";
    clearProductImage();
  }

  function renderProductEmpty(message) {
    setProductState("empty");
    productEmpty.textContent = message;
    productSrc.textContent = "";
    productName.textContent = "";
    productBrand.textContent = "";
    productChips.innerHTML = "";
    productIngredients.textContent = "";
    clearProductImage();
  }

  function renderProduct(p) {
    setProductState("body");
    productSrc.textContent = p.source;
    productName.textContent = p.name;

    productBrand.textContent = p.brand;
    productBrand.hidden = !p.brand;

    if (p.image) {
      productImg.hidden = false;
      productImg.onerror = clearProductImage;
      productImg.src = p.image;
      productImg.alt = p.name;
    } else {
      clearProductImage();
    }

    // Chips: nutri-score, pack size, first category
    productChips.innerHTML = "";
    const chips = [];
    if (p.nutri) {
      chips.push({
        text: "Nutri-Score " + p.nutri.toUpperCase(),
        cls: "chip chip--nutri nutri-" + p.nutri,
      });
    }
    if (p.quantity) chips.push({ text: p.quantity, cls: "chip" });
    if (p.categories[0]) chips.push({ text: p.categories[0], cls: "chip" });
    for (const c of chips) {
      const el = document.createElement("span");
      el.className = c.cls;
      el.textContent = c.text;
      productChips.append(el);
    }

    productIngredients.textContent = p.ingredients ? "Ingredients: " + p.ingredients : "";
    productIngredients.hidden = !p.ingredients;

    productLink.href = p.url;
  }

  async function updateProduct(code) {
    if (!lookupToggle.checked) {
      productCard.hidden = true;
      return;
    }
    if (!isLookupCode(code)) {
      renderProductEmpty("No online lookup for this code type");
      return;
    }

    const seq = ++lookupSeq;
    renderProductLoading();

    let product = null;
    try {
      product = await lookupProduct(code);
    } catch (err) {
      console.warn("Product lookup error:", err);
    }
    if (seq !== lookupSeq) return; // a newer scan took over

    if (product) renderProduct(product);
    else renderProductEmpty('No product found for "' + code + '"');

    const scan = scans.find((s) => s.value === code);
    if (scan) scan.product = product ? product.name : "";
  }

  function resetProduct() {
    lookupSeq++;
    productCard.hidden = true;
  }

  lookupToggle.addEventListener("change", () => {
    if (!lookupToggle.checked) resetProduct();
    else if (lastValue) updateProduct(lastValue);
  });

  // =========================================================
  // Feedback helpers
  // =========================================================
  function beep() {
    if (!soundToggle.checked) return;
    try {
      audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(1180, audioCtx.currentTime);
      osc.frequency.exponentialRampToValueAtTime(1750, audioCtx.currentTime + 0.09);
      gain.gain.setValueAtTime(0.0001, audioCtx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.22, audioCtx.currentTime + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, audioCtx.currentTime + 0.18);
      osc.connect(gain).connect(audioCtx.destination);
      osc.start();
      osc.stop(audioCtx.currentTime + 0.2);
    } catch { /* audio blocked */ }
  }

  let statusTimer = null;
  function showStatus(text, kind = "ok", ms = 0) {
    statusPill.hidden = false;
    statusPill.textContent = text;
    statusPill.dataset.kind = kind;
    clearTimeout(statusTimer);
    if (ms) statusTimer = setTimeout(() => (statusPill.hidden = true), ms);
  }

  // =========================================================
  // Overlay box (accounts for object-fit: cover cropping)
  // =========================================================
  function drawBox(bb) {
    if (!bb) return hideBox();

    const cw = stage.clientWidth;
    const ch = stage.clientHeight;
    const vw = bb.canvasWidth || video.videoWidth;
    const vh = bb.canvasHeight || video.videoHeight;
    if (!vw || !vh) return hideBox();

    // ZXing boxes are already in canvas pixels; native ones are in video pixels.
    // Both map identically onto the cover-fitted <video>.
    const scale = Math.max(cw / vw, ch / vh);
    const offX = (cw - vw * scale) / 2;
    const offY = (ch - vh * scale) / 2;

    detectBox.hidden = false;
    detectBox.style.left = offX + bb.x * scale + "px";
    detectBox.style.top = offY + bb.y * scale + "px";
    detectBox.style.width = Math.max(8, bb.width * scale) + "px";
    detectBox.style.height = Math.max(8, bb.height * scale) + "px";
  }

  function hideBox() {
    detectBox.hidden = true;
  }

  // =========================================================
  // Controls
  // =========================================================
  async function startScanning() {
    startBtn.disabled = true;

    if (!currentEngine()) initEngine();

    try {
      await startCamera();
    } catch (err) {
      startBtn.disabled = false;
      const msg =
        err.name === "NotAllowedError"
          ? "Camera permission denied — allow access in your browser and retry."
          : err.name === "NotFoundError"
          ? "No camera found on this device."
          : err.message || "Could not start the camera.";
      showStatus(msg, "error", 6000);
      return;
    }

    running = true;
    stage.classList.add("is-live");
    overlay.hidden = false;
    stopBtn.disabled = false;
    flipBtn.disabled = false;
    startBtn.disabled = true;
    showStatus("Looking for a barcode…", "ok");
    hideBox();
    loop();
  }

  function stopScanning() {
    running = false;
    cancelAnimationFrame(rafId);
    clearTimeout(rafId);
    stopCamera();
    stage.classList.remove("is-live");
    overlay.hidden = true;
    stopBtn.disabled = true;
    startBtn.disabled = false;
    hideBox();
    statusPill.hidden = true;
  }

  startBtn.addEventListener("click", startScanning);
  stopBtn.addEventListener("click", stopScanning);

  flipBtn.addEventListener("click", async () => {
    facingMode = facingMode === "environment" ? "user" : "environment";
    if (running) {
      showStatus("Switching camera…", "warn");
      try {
        await startCamera();
        showStatus("Looking for a barcode…", "ok", 1500);
      } catch (err) {
        showStatus("Could not switch camera: " + (err.name || "error"), "error", 4000);
      }
    }
  });

  // Decode a barcode from a still image (works even with no camera)
  imageBtn.addEventListener("click", () => fileInput.click());
  fileInput.addEventListener("change", () => {
    const file = fileInput.files && fileInput.files[0];
    fileInput.value = "";
    if (file) scanImageFile(file);
  });

  async function scanImageFile(file) {
    if (!currentEngine()) {
      showStatus("No barcode decoder available", "error", 3000);
      return null;
    }

    showStatus("Reading image…", "warn");
    try {
      const bitmap = await createImageBitmap(file);
      const detections = await decodeFrame(bitmap, bitmap.width, bitmap.height);
      if (bitmap.close) bitmap.close();

      if (detections && detections.length) {
        handleDetection(detections[0]);
        return detections[0];
      }
      showStatus("No barcode found in that image", "error", 3000);
      return null;
    } catch (err) {
      console.warn(err);
      showStatus("Could not read that image", "error", 3000);
      return null;
    }
  }

  formatFilter.addEventListener("change", () => {
    if (currentEngine() === "native") nativeDetector = makeNativeDetector();
    if (currentEngine() === "zxing") zxingReader = makeZXingReader();
    lastValue = "";
    showStatus("Filter: " + formatFilter.options[formatFilter.selectedIndex].text, "warn", 1500);
  });

  clearBtn.addEventListener("click", () => {
    scans = [];
    renderHistory();
    updateCount();
    resetProduct();
    lastResult.innerHTML = '<div class="last-result__empty">No barcode scanned yet</div>';
  });

  exportBtn.addEventListener("click", () => {
    if (!scans.length) return showStatus("Nothing to export", "warn", 1500);
    const rows = [
      ["value", "format", "product", "timestamp"],
      ...scans.map((s) => [s.value, s.format, s.product || "", s.time]),
    ];
    const csv = rows
      .map((r) => r.map((c) => '"' + String(c).replace(/"/g, '""') + '"').join(","))
      .join("\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "barscan-" + new Date().toISOString().slice(0, 10) + ".csv";
    a.click();
    URL.revokeObjectURL(url);
    showStatus("CSV exported", "ok", 1500);
  });

  // Stop the camera if the tab is hidden, resume when visible again
  document.addEventListener("visibilitychange", () => {
    if (document.hidden && running) {
      cancelAnimationFrame(rafId);
      clearTimeout(rafId);
      stream?.getTracks().forEach((t) => (t.enabled = false));
    } else if (!document.hidden && running) {
      stream?.getTracks().forEach((t) => (t.enabled = true));
      showStatus("Looking for a barcode…", "ok", 1200);
      loop();
    }
  });

  window.addEventListener("pagehide", stopScanning);

  // ---------- Public API ----------
  window.BarScan = {
    start: startScanning,
    stop: stopScanning,
    scanImage: scanImageFile,
    lookupProduct: (code) => lookupProduct(String(code)),
    getScans: () => scans.slice(),
  };

  // ---------- Boot ----------
  initEngine();
})();
