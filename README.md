# BarScan

A webcam barcode scanner built with plain **HTML, CSS and JavaScript** — no build step, no framework, no CDN required.

## Features

- **Live webcam scanning** with a reticle overlay, animated scan laser and a bounding box around the detected code
- **Two decoding engines**, chosen automatically:
  - Native [`BarcodeDetector`](https://developer.mozilla.org/en-US/docs/Web/API/BarcodeDetector) in Chrome / Edge
  - Bundled [ZXing](https://github.com/zxing-js/library) fallback everywhere else (works offline)
- **Formats:** QR Code, EAN-13/8, UPC-A/E, Code 128, Code 39, Code 93, ITF, Data Matrix, Aztec, PDF417
- **Product details** — every product barcode is looked up online automatically and shown in a card: name, brand, pack size, product photo, Nutri-Score, ingredients and a link to the product page
- **Symbology filter** — restrict scanning to retail (EAN/UPC), linear codes (Code 128/39) or 2D codes
- **Scan history** with the latest result, one-click copy and **CSV export**
- **Feedback:** configurable beep (Web Audio) and vibration
- **Camera controls:** start/stop, front/rear camera flip, auto-pause when the tab is hidden
- **Scan from an image file** when you have no camera (or want to decode a photo)

## Run it

Camera access requires a secure context. Either:

```bash
# option 1 — any static server
npx serve .
python -m http.server 8000

# option 2 — just double-click index.html (works in Chrome/Edge/Firefox)
```

Open the page, press **Start scanning**, allow camera access, and hold a barcode steady inside the frame (about 15–25 cm away).

## Product details

After each scan the app resolves the barcode against free, key-free, CORS-enabled databases **in order** and stops at the first hit:

1. **Open Food Facts** — `world.openfoodfacts.org/api/v2` (slim `fields=` response)
2. **Open Beauty Facts** — `world.openbeautyfacts.org/api/v0`
3. **Open Products Facts** — `world.openproductsfacts.org/api/v0`
4. **Wikidata** — SPARQL on property [`P7902` (barcode)](https://www.wikidata.org/wiki/Property:P7902), a generic fallback for non-food products

Behaviour:

- Results are cached in memory, so re-scanning the same code never re-hits the network.
- Lookups only run for code shapes that can be product codes (8–14 digits or SKU-style `A-Z0-9._-`); QR codes holding URLs are skipped.
- Misses are cached too, and the card says *No product found* instead of retrying.
- The **Product lookup** toggle turns the feature off entirely (useful offline or for privacy).
- Product name is appended to the **CSV export**.

## Try it without a camera

Press the **Image** button and pick one of the files in `samples/`:

| File | Contains |
| --- | --- |
| `samples/product-ean13-sample.png` | `3017620422003` → resolves to **Nutella** by Ferrero |
| `samples/qr-sample.png` | `https://github.com/example/bar-scan-12345` |
| `samples/code128-sample.png` | `BARSCAN-0451-XZ` |
| `samples/ean13-sample.png` | `4006381333931` |

## Project structure

```
BarScan/
├── index.html      markup + controls
├── style.css       dark UI theme, reticle/animation styles
├── app.js          camera handling, detection loop, results & export
├── zxing.min.js    bundled fallback decoder
└── samples/        ready-made barcodes for testing
```

## Programmatic API

`app.js` exposes a small global API:

```js
await BarScan.start();          // start the camera + detection loop
await BarScan.stop();           // stop camera and scanning
await BarScan.scanImage(file);  // decode a File/Blob, returns the detection
await BarScan.lookupProduct(code); // resolve a barcode → product object (cached)
BarScan.getScans();             // array of { value, format, product, time }
```

## Notes

- The same code value is debounced for 2 seconds so one barcode isn't logged repeatedly.
- Detection runs at ~12 fps to keep CPU usage low.
- Works best in good light; make sure the whole barcode and its white margin are visible.
