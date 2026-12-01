# 🌼 Pollen Studio

**Live:** https://danieljbinns.github.io/pollen-studio/

A simple, clean studio for [Pollinations](https://pollinations.ai): images, video, text and voice. It's a static site with no server and no build step. Your work stays in your browser.

![Pollen Studio](screenshot.png)

## Tabs
- **Image / Video:** prompt, photo add-ons, size presets, reference images and the live model list. Each tab shows only its own kind of model.
- **Text:** a simple chat (`POST /v1/chat/completions`). Shows the price per million tokens, the actual cost of each reply and a copyable curl call. Temperature appears only for models that list it.
- **Voice:**
  - Text to speech (`POST /v1/audio/speech`) with each model's real voices and formats. Duration is offered for music and sound-effect models.
  - Transcription (`POST /v1/audio/transcriptions`) of an audio file or your last speech result, as text, SRT or detailed JSON.
- **History:** every generation (this session plus saved) and every prompt. Prompts are editable. **Reuse** restores the model, settings and add-ons.
- **Gallery:** images, videos and speech. Sort by date, model or cost. Open, reuse, download, delete, or send an image to the reference gallery.
- **Models:** the full live catalog for image, video, text and voice. Includes descriptions, prices, capabilities, health, provider filter, sort and a **Use** button.
- **Log:** the raw request and response of every call. You get the masked key, status, all response headers, a body summary and the cost from the `x-usage-*` headers. Each log entry is linked from its gallery item.
- **Storage, Help, FAQ.**

## Model picking
- **Sort** by price, name, newest or health.
- **Provider** filter.
- **Free only**, with a toggle to include quest-pollen models or show only models that need no key at all.
- The v7 filter panel is still there:
  - cost
  - image and video features
  - forced safety checks
  - official or community
  - healthy only
  - max price
- Prices are estimated from the catalog's own pricing fields. After a keyed call, the actual billed cost is shown.
- Only the fields the selected model accepts are shown, with validation as you type and ⓘ help.
- Real tuning params only: `guidance_scale` (FLUX.2), `reasoning` (Gemini 3.1 Flash Image) and the real `safe` checks.

## Reference gallery
- Add images by picking, dragging or pasting them.
- Tap to select the ones to send, up to the model's limit.
- Uploads are kept between visits when Remember is on.
- Files go straight into the official `POST /v1/images/edits` multipart request. Nothing is uploaded to a file host.

## Storage (browser only)
- **IndexedDB** holds generations, reference images, prompts and the log.
- **localStorage** holds small preferences: theme, remember setting.
- **Remember my work on this device** is on by default. Turn it off to keep new work in the tab only.
- **Storage manager:**
  - usage per category
  - clear a category
  - delete single items in Gallery, History or Log
  - **Clear all**
- **Export all:** a single JSON file with images, video and audio embedded as data URLs. It never contains your key.
- **Restore from file:** merges the file into what's already saved.
- **Your key is not saved** unless you tick *Remember this key on this device*. That shows a warning, and you can delete the key in Storage.

## Copy as code
The Advanced view gives the exact request in several forms:
- URL
- curl
- JavaScript
- Python
- **Agent**: a short brief to paste into an AI agent

The key is always masked. The code reads `POLLINATIONS_API_KEY` from the environment. There is no Pollen Studio server or API.

## Keys
- **Connect Pollen** opens the Pollinations consent screen in a popup: legacy fragment flow, 2-pollen budget, 1-day expiry.
- **Paste key** accepts your own `sk_` key.
- **Free path:** with no key, the Image tab uses the free Classic API (`image.pollinations.ai`, about one image every 45 s), with a random seed per image.

## Model snapshots
The app fetches the live catalogs on every visit. `models.json`, `models-text.json` and `models-audio.json` are fallbacks. A daily GitHub Action (`update-models.yml`, to be placed in `.github/workflows/`) refreshes them and commits only when something changed.

## Files
- `index.html`
- `style.css`
- `store.js`: IndexedDB, prefs, export and restore
- `script.js`: image and video generator
- `app.js`: tabs, history, gallery, models, log, text, voice and storage UI

No dependencies.

Built with [pollinations.ai](https://pollinations.ai/?ref=badge). Light and dark themes follow your system until you pick one.
