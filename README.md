# 🌼 Pollen Studio

**Live:** https://danieljbinns.github.io/pollen-studio/

A dead-simple, clean image (and video) generator for [Pollinations](https://pollinations.ai).

- **Live model list** from `gen.pollinations.ai/image/models`, grouped as Free · Quest pollen OK · Paid only · Community · Video.
- **Expected price** for every model and every setting, worked out from the catalog's own pricing fields (1 pollen ≈ $1). After a keyed generation it shows what was actually billed, read from the `x-usage-*` response headers.
- **Only the fields the selected model accepts** (size, seed, quality, reference images, transparency, GIF output, resolution, aspect ratio, duration, audio, start/end frames, safety filters). The rules come from the Pollinations API schema (`gen.pollinations.ai/src/schemas/image.ts`) and model registry.
- **Validation** as you type: drop-downs for fixed choices, min/max/step and pixel-cap checks for numbers, http(s) checks for URLs. Generate stays disabled until everything is valid.
- **Hover help** (ⓘ) on every parameter.
- **Simple** mode (prompt, model, Generate) and **Advanced · API** mode, which shows every allowed field plus the exact request as a URL, curl or JS, updated live. The key is masked.
- **Image uploads** for models that take reference images: choose files, drag and drop, or paste. PNG, JPG or WebP, up to 10 MB each and 20 MB in total, capped at each model's reference-image limit. Files go straight into the official `POST /v1/images/edits` multipart request, so nothing is uploaded to a file host first. They stay in tab memory and can be removed. The API view shows file placeholders, not base64.
- **Free path:** with no key it uses the free Classic API (`image.pollinations.ai`, currently the Sana model, about 1 image every 45 s per IP).
- **Nothing stored:** no cookies, no localStorage, no IndexedDB. Your key and images live in the tab's memory. Close or reload the tab and they're gone. Images are object URLs with a Download button.

## Keys
- **Connect Pollen** opens the Pollinations consent screen in a popup (legacy fragment flow, 2-pollen budget, 1-day expiry) and passes the key back in memory. If the popup is blocked, it falls back to a redirect. A one-time state value then sits in sessionStorage and is deleted on return.
- **Paste key** accepts your own `sk_` key, kept in memory only.

## Files
`index.html`, `style.css`, `script.js`. No build step and no dependencies.

Built with [pollinations.ai](https://pollinations.ai/?ref=badge).
