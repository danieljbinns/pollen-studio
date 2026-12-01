/* Pollen Studio: dead-simple image generation for Pollinations.
 * No localStorage, cookies or IndexedDB. The API key and generated images live in memory only.
 * Parameter rules come from gen.pollinations.ai/src/schemas/image.ts and shared/registry in
 * github.com/pollinations/pollinations, plus the live /image/models catalog. */
(function () {
  'use strict';
  var GEN = 'https://gen.pollinations.ai';
  var ENTER = 'https://enter.pollinations.ai';
  var CLASSIC = 'https://image.pollinations.ai/prompt/';
  var CLASSIC_ID = '__classic__';
  var VERSION = '8';
  var UPLOAD_TYPES = ['image/png', 'image/jpeg', 'image/webp'], UPLOAD_MAX = 10 * 1024 * 1024, UPLOAD_TOTAL = 20 * 1024 * 1024;
  var AUTH_STATE = 'ps_oauth_state'; // only used if the popup is blocked; removed on return
  var $ = function (s) { return document.querySelector(s); };
  var bus = {};
  function on(ev, fn) { (bus[ev] = bus[ev] || []).push(fn); }
  function emit(ev, d) { (bus[ev] || []).forEach(function (fn) { try { fn(d); } catch (e) { if (window.console) console.error(e); } }); }

  var state = {
    key: null, models: [], byId: {}, model: null, mode: 'simple', api: 'url',
    values: {}, errors: {}, refs: [], addons: [], filters: {}, forceType: 'image', sort: 'price', freeOnly: false, freeQuest: true, publisher: '', priceIdx: -1, busy: null, results: [], current: -1, authState: null
  };

  // ------------------------------------------------------------------ per-model rules (from docs/registry)
  var SEED_MODELS = ['black-forest-labs/flux.1-schnell', 'black-forest-labs/flux.1.1-pro', 'tongyi-mai/z-image-turbo',
    'bytedance/seedream-4.0', 'black-forest-labs/flux.2-klein-4b', 'bytedance/seedance-2.0', CLASSIC_ID];
  var TRANSPARENT_MODELS = ['openai/gpt-image-1-mini', 'openai/gpt-image-1.5', 'openai/gpt-image-2.5-flare',
    'openai/gpt-image-2.5-sunburst', 'openai/gpt-image-2.6-flare', 'openai/gpt-image-2.6-sunburst'];
  // From gen.pollinations.ai/src/image/models: guidance_scale reaches FLUX.2 Pro/Flex (Azure) and FLUX.2 Klein; reasoning reaches Gemini 3.1 Flash (Lite) Image.
  var GUIDANCE_MODELS = ['black-forest-labs/flux.2-pro', 'black-forest-labs/flux.2-flex', 'black-forest-labs/flux.2-klein-4b'];
  var REASONING_MODELS = ['google/gemini-3.1-flash-image', 'google/gemini-3.1-flash-lite-image'];
  var GIF_MODELS = { 'openai/gpt-image-2.6-flare': ['png', 'webp', 'gif'], 'openai/gpt-image-2.6-sunburst': ['png', 'gif'] };
  var WIDE_RATIOS = ['21:9', '16:9', '4:3', '1:1', '3:4', '9:16'];
  var SAFE_TOKENS = [['privacy', 'Privacy'], ['secrets', 'Secrets'], ['sexual', 'Sexual'], ['violence', 'Violence'], ['shield', 'Shield']];
  var SAFE_OPTIONS = [['', 'Off (default)'], ['true', 'Privacy + secrets'], ['nsfw', 'Sexual + violence'],
    ['privacy,secrets,sexual,violence,shield', 'All filters']];

  function isClassic(m) { return m && m.name === CLASSIC_ID; }
  function isVideo(m) { return m && m.category === 'video'; }
  function has(list, x) { return list.indexOf(x) !== -1; }

  function dimRules(m) {
    var n = m.name, r = { min: 64, max: 4096, mult: 1, maxPx: 0, note: '' };
    if (n === 'black-forest-labs/flux.1-schnell') { r.max = 8192; r.note = 'FLUX schnell may snap oversized sizes down to its pixel cap.'; }
    else if (n === 'black-forest-labs/flux.1.1-pro') { r.min = 256; r.max = 1440; r.mult = 32; r.maxPx = 1600000; }
    else if (n === 'black-forest-labs/flux.2-pro' || n === 'black-forest-labs/flux.2-flex') { r.mult = 16; }
    else if (/^microsoft\/mai-image/.test(n)) { r.min = 768; r.mult = 16; r.maxPx = 2359296; }
    else if (n === 'tongyi-mai/z-image-turbo' || n === 'black-forest-labs/flux.2-klein-4b') { r.min = 256; r.maxPx = 2359296; }
    else if (isClassic(m)) { r.min = 64; r.max = 2048; }
    return r;
  }
  function aspectOptions(m) {
    var n = m.name;
    if (n === 'bytedance/seedream-5.0-flash') return ['adaptive', '1:1', '4:3', '3:4', '16:9', '9:16'];
    if (!isVideo(m)) return null;
    if (n === 'minimax/minimax-h3') return ['16:9'];
    if (has(['minimax/minimax-h3-max', 'minimax/minimax-h3-max-turbo', 'black-forest-labs/flux-3-max', 'kwaivgi/kling-v4.0-flash'], n)) return WIDE_RATIOS;
    if (/seedance-2\.(0|5)/.test(n)) return ['16:9', '9:16', 'adaptive'];
    return ['16:9', '9:16'];
  }
  function maxRefImages(m) {
    if (isClassic(m) || isVideo(m)) return 0;
    if (typeof m.max_reference_images === 'number') return m.max_reference_images;
    return has(m.input_modalities || [], 'image') ? 1 : 0;
  }
  function vcaps(m) { return m.video_capabilities || []; }

  // Field catalogue. applies(m) returns false or a config object.
  var FIELDS = [
    { key: 'width', label: 'Width (px)', type: 'number', help: function (c) { return 'Output width in pixels. ' + c.range; },
      applies: function (m) { if (isVideo(m)) return false; var d = dimRules(m); return dimCfg(d); } },
    { key: 'height', label: 'Height (px)', type: 'number', help: function (c) { return 'Output height in pixels. ' + c.range; },
      applies: function (m) { if (isVideo(m)) return false; var d = dimRules(m); return dimCfg(d); } },
    { key: 'resolution', label: 'Resolution', type: 'select', help: function () { return 'Output resolution tier this model advertises. The first one is the default; higher tiers bill at their listed rate.'; },
      applies: function (m) { return m.resolutions && m.resolutions.length ? { options: m.resolutions.map(function (v) { return [v, v.toUpperCase()]; }), def: m.resolutions[0] } : false; } },
    { key: 'aspectRatio', label: 'Aspect ratio', type: 'select', help: function (c, m) { return isVideo(m) ? 'Shape of the video. Image-to-video follows the start frame. Default is set by the model (often 16:9).' : 'Overrides width/height for this model. “adaptive” lets the provider choose.'; },
      applies: function (m) { var o = aspectOptions(m); return o ? { options: [['', 'Model default']].concat(o.map(function (v) { return [v, v]; })), def: '' } : false; } },
    { key: 'duration', label: 'Duration (s)', type: 'number', help: function (c) { return 'Video length in seconds. ' + c.range + ' Billed per second.'; },
      applies: function (m) {
        if (!isVideo(m)) return false;
        if (m.allowed_durations && m.allowed_durations.length) return { type: 'select', options: m.allowed_durations.map(function (v) { return [String(v), v + ' s']; }), def: String(m.default_duration || m.allowed_durations[0]), range: 'Allowed: ' + m.allowed_durations.join(', ') + ' s.' };
        var min = m.min_duration || 1, max = m.max_duration || 120;
        return { min: min, max: max, step: 1, def: String(m.default_duration || min), range: 'Range ' + min + '–' + max + ' s.' };
      } },
    { key: 'quality', label: 'Quality', type: 'select', help: function () { return 'Quality level. Higher quality costs more on token-billed models and takes longer.'; },
      applies: function (m) {
        if (/^openai\/gpt-image/.test(m.name)) return { options: ['low', 'medium', 'high', 'hd', 'auto'].map(function (v) { return [v, v]; }), def: 'medium' };
        if (m.name === 'x-ai/grok-imagine-image-2.0') return { options: [['low', 'low'], ['medium', 'medium']], def: 'medium' };
        return false;
      } },
    { key: 'guidance_scale', label: 'Guidance scale', type: 'number', help: function () { return 'How strictly the image follows your prompt (passed to the provider as guidance). Higher = closer to the prompt but can look harsher; lower = looser and more natural. Leave empty for the model default. This app allows 1–10 in steps of 0.5 (FLUX.2 Flex documents 1.5–10).'; },
      applies: function (m) { return has(GUIDANCE_MODELS, m.name) ? { min: 1, max: 10, step: 0.5, def: '', optional: true, decimal: true } : false; } },
    { key: 'reasoning', label: 'Thinking level', type: 'select', help: function () { return 'How much the Gemini model plans before drawing: fast = minimal thinking, balanced = model default, pro = high thinking (slower, better at complex scenes and text). Not sent with uploaded images.'; },
      applies: function (m) { return has(REASONING_MODELS, m.name) ? { options: [['', 'Default (balanced)'], ['fast', 'Fast'], ['pro', 'Pro']], def: '' } : false; } },
    { key: 'seed', label: 'Seed', type: 'seed', help: function () { return 'Every Generate uses a new random seed, so you get a new picture each time. Tick Lock (or type a number) to reuse a seed: same seed + same settings = same image. Range 0 to 2,147,483,647; empty or -1 = random.'; },
      applies: function (m) { return has(SEED_MODELS, m.name) ? { min: -1, max: 2147483647, step: 1, def: '', optional: true } : false; } },
    { key: 'image', label: 'Reference image URL(s)', type: 'urls', full: true, help: function (c) { return 'Public http(s) image link(s) to edit or use as a style reference. One per line, up to ' + c.max + '.'; },
      applies: function (m) { var n = maxRefImages(m); return n > 0 ? { max: n, def: '' } : false; } },
    { key: 'start_frame', label: 'Start frame URL', type: 'urls', full: true, help: function () { return 'Public http(s) image to use as the first frame (image-to-video). Sent as image[0].'; },
      applies: function (m) { return isVideo(m) && has(vcaps(m), 'start_frame') ? { max: 1, def: '' } : false; } },
    { key: 'end_frame', label: 'End frame URL', type: 'urls', full: true, help: function () { return 'Public http(s) image for the last frame. Needs a start frame. Sent as image[1].'; },
      applies: function (m) { return isVideo(m) && has(vcaps(m), 'end_frame') ? { max: 1, def: '' } : false; } },
    { key: 'reference_images', label: 'Reference images', type: 'urls', full: true, help: function () { return 'Public http(s) image URLs for visual guidance, separate from start/end frames. One per line.'; },
      applies: function (m) { return isVideo(m) && has(vcaps(m), 'reference_images') ? { max: 9, def: '' } : false; } },
    { key: 'reference_videos', label: 'Reference videos', type: 'urls', full: true, help: function (c) { return 'Public http(s) video URLs for motion or style guidance. Up to ' + c.max + '.'; },
      applies: function (m) { return isVideo(m) && has(vcaps(m), 'reference_videos') ? { max: m.max_reference_videos || 3, def: '' } : false; } },
    { key: 'reference_audios', label: 'Reference audio', type: 'urls', full: true, help: function () { return 'Public http(s) audio URLs for audio-driven generation (e.g. lip sync). One per line.'; },
      applies: function (m) { return isVideo(m) && has(vcaps(m), 'reference_audios') ? { max: 3, def: '' } : false; } },
    { key: 'audio', label: 'Audio', type: 'select', help: function () { return 'Generate a soundtrack. Some models always add audio; Veo only bills audio when this is On.'; },
      applies: function (m) { return isVideo(m) && has(vcaps(m), 'audio_output') ? { options: [['', 'Model default'], ['true', 'On'], ['false', 'Off']], def: '' } : false; } },
    { key: 'output_format', label: 'Output format', type: 'select', help: function () { return 'PNG (default), WebP, or animated GIF. GIF needs frame count and frame duration.'; },
      applies: function (m) { var o = GIF_MODELS[m.name]; return o ? { options: [['', 'Default']].concat(o.map(function (v) { return [v, v.toUpperCase()]; })), def: '' } : false; } },
    { key: 'frame_count', label: 'GIF frames', type: 'number', help: function () { return 'Number of GIF frames, 2 to 16. Required for GIF output.'; },
      applies: function (m) { return GIF_MODELS[m.name] && state.values.output_format === 'gif' ? { min: 2, max: 16, step: 1, def: '4' } : false; } },
    { key: 'frame_duration_ms', label: 'Frame duration (ms)', type: 'number', help: function () { return 'Milliseconds per GIF frame, 20 to 2000. Total animation must be 10 s or less.'; },
      applies: function (m) { return GIF_MODELS[m.name] && state.values.output_format === 'gif' ? { min: 20, max: 2000, step: 1, def: '250' } : false; } },
    { key: 'transparent', label: 'Transparent background', type: 'check', help: function () { return 'Return a PNG with a transparent background. Only GPT Image models support this; GIFs cannot be transparent.'; },
      applies: function (m) { return has(TRANSPARENT_MODELS, m.name) ? { def: false } : false; } },
    { key: 'safe', label: 'Safety checks (safe)', type: 'multi', full: true, help: function (c) { return 'Pollinations’ only safety control is the safe parameter (there is no per-model tolerance slider). Each check reads your prompt text: privacy redacts names, emails, phones, addresses; secrets redacts keys and passwords; sexual, violence and shield block matching requests. Off by default.' + (c.required.length ? ' This model always runs: ' + c.required.join(', ') + ' (cannot be turned off).' : ''); },
      applies: function (m) { return isClassic(m) ? false : { options: SAFE_TOKENS, required: (m.required_safety || []).slice(), def: '' }; } }
  ];
  function dimCfg(d) {
    var range = 'Range ' + d.min + '–' + d.max + ' px' + (d.mult > 1 ? ', multiple of ' + d.mult : '') +
      (d.maxPx ? ', max ' + (d.maxPx / 1e6).toFixed(2).replace(/\.?0+$/, '') + ' MP total' : '') + '.' + (d.note ? ' ' + d.note : '');
    return { min: d.min, max: d.max, step: d.mult, def: '1024', range: range, rules: d };
  }

  // ------------------------------------------------------------------ pricing
  function num(x) { var v = parseFloat(x); return isFinite(v) ? v : 0; }
  function fmt(p) {
    if (!p) return '0';
    if (p >= 1) return p.toFixed(2);
    if (p >= 0.01) return p.toFixed(3).replace(/0+$/, '').replace(/\.$/, '');
    return Number(p.toPrecision(2)).toString();
  }
  function activePricing(m, v) {
    var base = m.pricing || {};
    if (!m.pricing_variants || !m.pricing_dimensions) return { pricing: base, label: m.pricing_default_label || '' };
    var dims = m.pricing_dimensions;
    function want(dim) {
      var sel = v[dim.key];
      if (dim.key === 'resolution' && (!sel || (m.resolutions && sel === m.resolutions[0]))) return String(dim.values[''] || '').toLowerCase();
      if (dim.key === 'quality' && (!sel || sel === 'medium')) return String(dim.values[''] || sel || '').toLowerCase();
      return String(sel || dim.values[''] || '').toLowerCase();
    }
    for (var i = 0; i < m.pricing_variants.length; i++) {
      var pv = m.pricing_variants[i], ok = true;
      for (var j = 0; j < dims.length; j++) {
        var lbl = String(dims[j].values[pv.name] || '').toLowerCase();
        if (!lbl || lbl !== want(dims[j])) { ok = false; break; }
      }
      if (ok) return { pricing: pv.pricing || base, label: pv.label };
    }
    return { pricing: base, label: m.pricing_default_label || '' };
  }
  function countUrls(s) { return splitUrls(s).length; }
  // Uploads go straight into POST /v1/images/edits as multipart files (the API turns them into data URIs);
  // nothing is uploaded to a file host and the File objects only live in this tab's memory.
  function canUpload(m) { return !!m && !isClassic(m) && !isVideo(m) && maxRefImages(m) > 0 && has(m.supported_endpoints || [], '/v1/images/edits'); }
  function selectedRefs() { return state.refs.filter(function (r) { return r.selected; }); }
  function activeUploads() { return canUpload(state.model) ? selectedRefs() : []; }
  function estimate(m, v) {
    if (isClassic(m)) return { total: 0, text: 'Free', sub: 'Classic API · no key, shared rate limit', rates: [] };
    var ap = activePricing(m, v), pr = ap.pricing, units = m.pricing_units || {};
    var total = 0, exact = true, rates = [], extra = [];
    var flat = m.flat_rate != null ? m.flat_rate : !num(pr.promptTextTokens);
    if (isVideo(m)) {
      var secs = num(v.duration) || m.default_duration || m.min_duration || 5;
      if (pr.completionVideoSeconds) { total += num(pr.completionVideoSeconds) * secs; rates.push(fmt(num(pr.completionVideoSeconds)) + '/s video'); }
      if (pr.completionAudioSeconds) { rates.push(fmt(num(pr.completionAudioSeconds)) + '/s audio'); if (v.audio === 'true') total += num(pr.completionAudioSeconds) * secs; else extra.push('audio may add ' + fmt(num(pr.completionAudioSeconds)) + '/s'); }
      if (pr.completionVideoTokens) { exact = false; rates.push(fmt(num(pr.completionVideoTokens) * 1e6) + '/M video tokens'); }
      if (pr.promptVideoSeconds) { rates.push(fmt(num(pr.promptVideoSeconds)) + '/s input video'); if (countUrls(v.reference_videos)) exact = false; }
      if (pr.promptImageTokens) { var refs = countUrls(v.start_frame) + countUrls(v.end_frame) + countUrls(v.reference_images); total += num(pr.promptImageTokens) * refs; rates.push(fmt(num(pr.promptImageTokens)) + '/input image'); }
      if (pr.promptTextTokens) { total += num(pr.promptTextTokens) * promptTokens(); rates.push(fmt(num(pr.promptTextTokens) * 1e6) + '/M prompt tokens'); }
      if (!rates.length) exact = false;
      return finish(m, total, exact, rates, extra, ap.label, secs + ' s clip');
    }
    var w = num(v.width) || 1024, h = num(v.height) || 1024;
    if (m.resolutions && v.resolution && /k$/.test(v.resolution)) { var k = parseInt(v.resolution, 10) || 1; w = h = 1024 * k; }
    var mp = (w * h) / 1e6, nref = countUrls(v.image) + activeUploads().length;
    if (pr.completionImageTokens) {
      var r = num(pr.completionImageTokens), u = units.completionImageTokens;
      if (u && u.unit === 'megapixel') { var perMp = r * (u.quantity || 1); total += perMp * mp; rates.push(fmt(perMp) + '/MP'); }
      else if (flat) { total += r; rates.push(fmt(r) + '/image'); }
      else { total += r * (w * h / 1024); exact = false; rates.push(fmt(r * 1e6) + '/M image tokens'); }
    }
    if (pr.promptImageTokens) {
      var ri = num(pr.promptImageTokens), ui = units.promptImageTokens;
      if (ui && ui.unit === 'megapixel') { total += ri * (ui.quantity || 1) * nref; rates.push(fmt(ri * (ui.quantity || 1)) + '/MP input'); if (nref) exact = false; }
      else if (flat) { total += ri * nref; rates.push(fmt(ri) + '/input image'); }
      else { total += ri * 1024 * nref; if (nref) exact = false; rates.push(fmt(ri * 1e6) + '/M input image tokens'); }
    }
    if (pr.promptTextTokens) { total += num(pr.promptTextTokens) * promptTokens(); exact = false; rates.push(fmt(num(pr.promptTextTokens) * 1e6) + '/M prompt tokens'); }
    if (pr.completionTextTokens) { exact = false; rates.push(fmt(num(pr.completionTextTokens) * 1e6) + '/M output tokens'); if (!pr.completionImageTokens) { total += num(pr.completionTextTokens) * 2000; extra.push('assumes ~2K output tokens (SVG/text output varies)'); } else extra.push('plus output tokens (varies)'); }
    (m.pricing_adjustments || []).forEach(function (a) {
      if (a.unit === 'generation') { total += num(a.price); rates.push('+' + fmt(num(a.price)) + ' ' + (a.label || 'per generation').toLowerCase()); }
      else if (/second/i.test(a.unit)) { exact = false; rates.push(fmt(num(a.price)) + '/' + a.unit); extra.push('billed by processing time'); }
    });
    if (!rates.length) exact = false;
    return finish(m, total, exact, rates, extra, ap.label, w + '×' + h);
  }
  function promptTokens() { return Math.max(1, Math.ceil(finalPrompt().length / 4)); }
  // ------------------------------------------------------------------ prompt add-ons (realistic photo + people quality only)
  var ADDONS = [
    { g: 'Quality', items: [['sharp', 'Sharp focus', 'sharp focus'], ['detail', 'High detail', 'highly detailed'], ['fine', 'Fine detail', 'ultra-fine detail, crisp textures']] },
    { g: 'Photo', items: [['photo', 'Photorealistic', 'photorealistic'], ['dslr', 'DSLR photo', 'shot on a DSLR camera'], ['85mm', '85mm portrait lens', '85mm portrait lens'], ['dof', 'Shallow depth of field', 'shallow depth of field, soft background bokeh'], ['natural', 'Natural light', 'natural lighting'], ['golden', 'Golden hour', 'golden hour light'], ['studio', 'Studio lighting', 'professional studio lighting'], ['soft', 'Soft light', 'soft diffused light']] },
    { g: 'People', items: [['skin', 'Natural skin texture', 'natural skin texture'], ['eyes', 'Realistic eyes', 'realistic detailed eyes'], ['hands', 'Accurate hands', 'anatomically accurate hands'], ['pose', 'Natural pose', 'natural relaxed pose']] }
  ];
  function addonText(id) { for (var i = 0; i < ADDONS.length; i++) for (var j = 0; j < ADDONS[i].items.length; j++) if (ADDONS[i].items[j][0] === id) return ADDONS[i].items[j][2]; return ''; }
  function addonParts() { return state.addons.map(addonText).filter(Boolean); }
  function finalPrompt() {
    var p = ($('#prompt').value || '').trim(), a = addonParts();
    return a.length ? (p ? p.replace(/[\s,.;]+$/, '') + ', ' : '') + a.join(', ') : p;
  }
  function renderAddons() {
    var box = $('#addon-chips'); if (!box) return;
    box.innerHTML = ADDONS.map(function (g) {
      return '<div class="fgroup"><div class="flabel">' + esc(g.g) + '</div><div class="chips">' + g.items.map(function (it) {
        var on = has(state.addons, it[0]);
        return '<button type="button" class="chip addon' + (on ? ' on' : '') + '" aria-pressed="' + on + '" data-a="' + it[0] + '">' + esc(it[1]) +
          ' <span class="tip" tabindex="0" data-tip="Appends: ' + esc(it[2]) + '">ⓘ</span></button>';
      }).join('') + '</div></div>';
    }).join('');
    box.querySelectorAll('.chip').forEach(function (b) {
      b.addEventListener('click', function (e) {
        if (e.target.classList.contains('tip')) return;
        var id = b.dataset.a, i = state.addons.indexOf(id);
        if (i === -1) state.addons.push(id); else state.addons.splice(i, 1);
        renderAddons(); refresh();
      });
    });
    $('#addon-count').textContent = state.addons.length ? state.addons.length + ' on' : '';
  }
  function renderPreview() {
    var el = $('#prompt-preview'); if (!el) return;
    var p = ($('#prompt').value || '').trim(), a = addonParts();
    if (!p && !a.length) { el.innerHTML = '<span class="muted">Your final prompt appears here.</span>'; return; }
    el.innerHTML = '<span class="pp-user">' + esc(p.replace(/[\s,.;]+$/, '') || '…') + '</span>' + a.map(function (t) { return ' <span class="pp-tag">' + esc(t) + '</span>'; }).join('');
  }
  function finish(m, total, exact, rates, extra, label, what) {
    var text = total > 0 ? (exact ? '' : '≈ ') + fmt(total) + ' pollen' : (rates.length ? 'Varies' : 'Not listed');
    var sub = (exact ? 'per ' : 'rough estimate per ') + what + (label ? ' · ' + label + ' rate' : '') + (total > 0 ? ' · ≈ $' + fmt(total) : '');
    if (!exact && total > 0 && !isVideo(m)) sub += ' (token estimate ≈ 1 token per 32×32 px)';
    if (extra.length) sub += ' · ' + extra.join(', ');
    return { total: total, text: text, sub: sub, rates: rates };
  }

  // ------------------------------------------------------------------ models
  function classicModel() {
    return { name: CLASSIC_ID, title: 'Classic (free, no key)', publisher: 'Pollinations', category: 'image', paid_only: false,
      description: 'The free legacy endpoint at image.pollinations.ai. No account needed. It currently serves one shared model (Sana) and has a busy-hour rate limit, so expect the odd “try again in 10 s”.',
      input_modalities: ['text'], output_modalities: ['image'], aliases: ['sana'], health: null };
  }
  function fetchJson(url, ms) {
    var ctrl = typeof AbortController === 'function' ? new AbortController() : null;
    var t = setTimeout(function () { if (ctrl) ctrl.abort(); }, ms);
    return fetch(url, ctrl ? { signal: ctrl.signal, cache: 'no-store' } : { cache: 'no-store' })
      .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
      .then(function (list) { clearTimeout(t); list = Array.isArray(list) ? list : (list && list.data) || []; if (!list.length) throw new Error('empty'); return list; },
            function (e) { clearTimeout(t); throw e; });
  }
  function setModelStatus(text, bad) { var el = $('#model-status'); if (!el) return; el.textContent = text; el.classList.toggle('bad', !!bad); }
  function applyModels(list, source) {
    list = list.filter(function (m) { return m && m.name && (m.category === 'image' || m.category === 'video') && (!m.health || m.health.status !== 'down'); });
    var keep = state.model ? state.model.name : null;
    state.models = [classicModel()].concat(list);
    state.byId = {}; state.models.forEach(function (m) { state.byId[m.name] = m; });
    state.modelSource = source;
    renderPublishers(); renderFilters(); renderModelSelect();
    emit('models', state.models);
    selectModel(keep && state.byId[keep] && !(state.key && keep === CLASSIC_ID) ? keep : (state.key ? defaultKeyed() : CLASSIC_ID));
    setModelStatus((source === 'live' ? 'Live list' : 'Saved snapshot (live list unreachable)') + ' · ' + list.length + ' models', source !== 'live');
  }
  function renderPublishers() {
    var sel = $('#pub-select'); if (!sel) return;
    var counts = {};
    state.models.forEach(function (m) { if (!isClassic(m) && m.publisher) counts[m.publisher] = (counts[m.publisher] || 0) + 1; });
    sel.innerHTML = '<option value="">All providers</option>' + Object.keys(counts).sort(function (a, b) { return a.localeCompare(b); }).map(function (p) { return '<option value="' + esc(p) + '">' + esc(p) + ' (' + counts[p] + ')</option>'; }).join('');
    sel.value = state.publisher || '';
  }
  function loadModels() {
    // Classic works instantly; the full list arrives from the live API, or from the bundled snapshot if that fails or is slow.
    state.models = [classicModel()]; state.byId = {}; state.byId[CLASSIC_ID] = state.models[0];
    renderModelSelect(); selectModel(CLASSIC_ID);
    setModelStatus('Loading the model list…');
    var done = false;
    var snap = function () { return fetchJson('models.json?v=' + VERSION, 8000); };
    var slow = setTimeout(function () { if (!done) snap().then(function (l) { if (!done) { done = 'snapshot'; applyModels(l, 'snapshot'); } }, function () {}); }, 6000);
    return fetchJson(GEN + '/image/models', 12000)
      .then(function (l) { clearTimeout(slow); if (done !== 'live') { done = 'live'; applyModels(l, 'live'); } })
      .catch(function () {
        clearTimeout(slow);
        if (done) return;
        return snap().then(function (l) { done = 'snapshot'; applyModels(l, 'snapshot'); }, function () {
          setModelStatus('Could not load models. Only the free Classic model is available. Check your connection or ad blocker and reload.', true);
        });
      });
  }
  function defaultKeyed() { return state.byId['tongyi-mai/z-image-turbo'] ? 'tongyi-mai/z-image-turbo' : CLASSIC_ID; }
  function groupOf(m) {
    if (isClassic(m)) return '0|Free · no key needed';
    if (isVideo(m)) return '4|Video · paid only';
    if (m.community) return '3|Community image models';
    return m.paid_only ? '2|Image · paid pollen only' : '1|Image · quest pollen OK';
  }
  // ------------------------------------------------------------------ catalog filters (derived from the live catalog; AND across groups, OR inside Output/Cost/Source/Safety)
  var PRICE_STEPS = [0.005, 0.01, 0.02, 0.05, 0.1, 0.25, 0.5, 1, 2, Infinity];
  var FILTER_GROUPS = [
    { id: 'type', label: 'Output', mode: 'or', opts: [
      ['image', 'Image', function (m) { return !isVideo(m); }], ['video', 'Video', isVideo]] },
    { id: 'cost', label: 'Cost', mode: 'or', opts: [
      ['free', 'Free · no key', isClassic],
      ['quest', 'Quest pollen OK', function (m) { return !isClassic(m) && !isVideo(m) && !m.paid_only; }],
      ['paid', 'Paid only', function (m) { return !isClassic(m) && (isVideo(m) || !!m.paid_only); }]] },
    { id: 'feat', label: 'Image features', mode: 'and', opts: [
      ['ref', 'Accepts reference image', function (m) { return maxRefImages(m) > 0; }],
      ['upload', 'Upload from device', function (m) { return canUpload(m); }],
      ['ref5', '5+ reference images', function (m) { return maxRefImages(m) >= 5; }],
      ['seed', 'Seed control', function (m) { return has(SEED_MODELS, m.name); }],
      ['transparent', 'Transparent background', function (m) { return has(TRANSPARENT_MODELS, m.name); }],
      ['gif', 'GIF / WebP output', function (m) { return !!GIF_MODELS[m.name]; }],
      ['quality', 'Quality tiers', function (m) { return /^openai\/gpt-image/.test(m.name) || m.name === 'x-ai/grok-imagine-image-2.0'; }],
      ['res', 'Resolution tiers', function (m) { return !isVideo(m) && (m.resolutions || []).length > 1; }],
      ['svg', 'Vector / SVG', function (m) { return /\bsvg\b|vector/i.test((m.name || '') + ' ' + (m.title || '') + ' ' + (m.description || '')); }]] },
    { id: 'video', label: 'Video features', mode: 'and', opts: [
      ['audio', 'Audio', function (m) { return has(vcaps(m), 'audio_output'); }],
      ['start', 'Start frame', function (m) { return has(vcaps(m), 'start_frame'); }],
      ['end', 'End frame', function (m) { return has(vcaps(m), 'end_frame'); }],
      ['vref', 'Reference video / audio', function (m) { return has(vcaps(m), 'reference_videos') || has(vcaps(m), 'reference_audios'); }],
      ['long', '10 s+ clips', function (m) { return isVideo(m) && (m.max_duration || 0) >= 10; }],
      ['hd', '1080p or higher', function (m) { return isVideo(m) && (m.resolutions || []).some(function (r) { return /1080p|2k|4k/.test(r); }); }]] },
    { id: 'safety', label: 'Safety', mode: 'or', opts: [
      ['nosafe', 'No forced checks', function (m) { return !(m.required_safety || []).length; }],
      ['req', 'Forced safety checks', function (m) { return (m.required_safety || []).length > 0; }]] },
    { id: 'src', label: 'Source', mode: 'or', opts: [
      ['official', 'Official', function (m) { return !m.community; }], ['community', 'Community', function (m) { return !!m.community; }]] },
    { id: 'health', label: 'Health', mode: 'and', opts: [
      ['healthy', 'Healthy only (hide degraded / unknown)', function (m) { return isClassic(m) || !!(m.health && m.health.status === 'healthy'); }]] }
  ];
  function priceOf(m) { if (m._price === undefined) m._price = isClassic(m) ? 0 : safeTotal(m); return m._price; }
  function searchText() { return ($('#model-filter').value || '').trim().toLowerCase(); }
  function matchSearch(m, f) { return !f || (m.name + ' ' + (m.title || '') + ' ' + (m.aliases || []).join(' ') + ' ' + (m.publisher || '')).toLowerCase().indexOf(f) !== -1; }
  function matchPrice(m) {
    if (state.priceIdx < 0 || state.priceIdx >= PRICE_STEPS.length - 1) return true;
    var p = priceOf(m); return isClassic(m) || (p > 0 && p <= PRICE_STEPS[state.priceIdx] + 1e-12);
  }
  function isQuestOk(m) { return !isClassic(m) && !isVideo(m) && !m.paid_only; }
  function matches(m, skip) {
    if (state.forceType === 'image' && isVideo(m)) return false;
    if (state.forceType === 'video' && !isVideo(m)) return false;
    if (state.publisher && (m.publisher || '') !== state.publisher) return false;
    if (state.freeOnly && !(isClassic(m) || (state.freeQuest && isQuestOk(m)))) return false;
    if (skip !== 'search' && !matchSearch(m, searchText())) return false;
    if (skip !== 'publisher' && state.publisher && (m.publisher || 'Unknown') !== state.publisher) return false;
    if (skip !== 'price' && !matchPrice(m)) return false;
    for (var i = 0; i < FILTER_GROUPS.length; i++) {
      var g = FILTER_GROUPS[i], act = state.filters[g.id]; if (!act || !act.length || g.id === skip) continue;
      var preds = g.opts.filter(function (o) { return has(act, o[0]); }).map(function (o) { return o[2]; });
      var ok = g.mode === 'or' ? preds.some(function (fn) { return safePred(fn, m); }) : preds.every(function (fn) { return safePred(fn, m); });
      if (!ok) return false;
    }
    return true;
  }
  function safePred(fn, m) { try { return !!fn(m); } catch (e) { return false; } }
  function activeFilterCount() {
    var n = (state.publisher ? 1 : 0) + (state.priceIdx >= 0 && state.priceIdx < PRICE_STEPS.length - 1 ? 1 : 0);
    Object.keys(state.filters).forEach(function (k) { n += (state.filters[k] || []).length; });
    return n;
  }
  function toggleFilter(gid, oid) {
    var a = state.filters[gid] = state.filters[gid] || [], i = a.indexOf(oid);
    if (i === -1) a.push(oid); else a.splice(i, 1);
    onFiltersChanged();
  }
  function clearFilters() { state.filters = {}; state.publisher = ''; state.freeOnly = false; if ($('#pub-select')) $('#pub-select').value = ''; if ($('#free-only')) { $('#free-only').checked = false; $('#free-quest-wrap').hidden = true; } state.priceIdx = PRICE_STEPS.length - 1; $('#model-filter').value = ''; onFiltersChanged(); }
  function onFiltersChanged() { renderFilters(); renderModelSelect(); }
  function renderFilters() {
    var body = $('#filter-body'); if (!body || state.models.length < 2) return;
    var html = '';
    FILTER_GROUPS.forEach(function (g) {
      if (g.id === 'type' && state.forceType) return;
      if (g.id === 'video' && state.forceType === 'image') return;
      if (g.id === 'feat' && state.forceType === 'video') return;
      var act = state.filters[g.id] || [], chips = '';
      g.opts.forEach(function (o) {
        var total = state.models.filter(function (m) { return safePred(o[2], m) && (!state.forceType || (state.forceType === 'video') === !!isVideo(m)); }).length;
        if (!total) return; // only offer options some model actually has
        var n = state.models.filter(function (m) { return (g.mode === 'or' ? matches(m, g.id) : matches(m)) && safePred(o[2], m); }).length;
        var on = has(act, o[0]);
        chips += '<button type="button" class="chip' + (on ? ' on' : '') + '" aria-pressed="' + on + '" data-g="' + g.id + '" data-o="' + o[0] + '"' + (!n && !on ? ' disabled' : '') + '>' + esc(o[1]) + ' <span class="n">' + n + '</span></button>';
      });
      if (chips) html += '<div class="fgroup"><div class="flabel">' + esc(g.label) + (g.mode === 'or' ? '' : ' <span class="muted">(all of)</span>') + '</div><div class="chips">' + chips + '</div></div>';
    });
    // publisher
    var pubs = {}; state.models.forEach(function (m) { var p = m.publisher || 'Unknown'; pubs[p] = pubs[p] || 0; if (matches(m, 'publisher')) pubs[p]++; });
    var names = Object.keys(pubs).sort(function (a, b) { return a.localeCompare(b); });
    html += '<div class="frow"><div class="fgroup"><label class="flabel" for="f-publisher">Publisher</label><select id="f-publisher"><option value="">Any publisher</option>' +
      names.map(function (p) { return '<option value="' + esc(p) + '"' + (p === state.publisher ? ' selected' : '') + (pubs[p] ? '' : ' disabled') + '>' + esc(p) + ' (' + pubs[p] + ')</option>'; }).join('') + '</select></div>';
    // price
    if (state.priceIdx < 0) state.priceIdx = PRICE_STEPS.length - 1;
    var pc = state.models.filter(function (m) { return matches(m); }).length, step = PRICE_STEPS[state.priceIdx];
    html += '<div class="fgroup"><label class="flabel" for="f-price">Max estimated price <span class="tip" tabindex="0" data-tip="Uses each model’s estimate at its default settings (1024×1024 image or default-length clip). Models priced only by tokens or processing time count as unknown and are hidden when a limit is set.">ⓘ</span></label>' +
      '<input id="f-price" type="range" min="0" max="' + (PRICE_STEPS.length - 1) + '" step="1" value="' + state.priceIdx + '"><div class="muted small" id="f-price-label">' + (step === Infinity ? 'Any price' : '≤ ' + step + ' pollen per generation') + '</div></div></div>';
    html += '<div class="factions"><span id="filter-result" class="muted small">' + pc + ' of ' + state.models.length + ' models match</span><button type="button" id="btn-clear-filters" class="btn small ghost"' + (activeFilterCount() || searchText() ? '' : ' disabled') + '>Clear filters</button></div>';
    body.innerHTML = html;
    var cnt = activeFilterCount(); $('#filter-count').textContent = cnt ? cnt + ' active · ' + pc + ' match' : pc + ' models';
    body.querySelectorAll('.chip').forEach(function (b) { b.addEventListener('click', function () { toggleFilter(b.dataset.g, b.dataset.o); }); });
    $('#f-publisher').addEventListener('change', function (e) { state.publisher = e.target.value; onFiltersChanged(); });
    $('#f-price').addEventListener('input', function (e) { state.priceIdx = Number(e.target.value); var st = PRICE_STEPS[state.priceIdx]; $('#f-price-label').textContent = st === Infinity ? 'Any price' : '≤ ' + st + ' pollen per generation'; renderModelSelect(); refreshFilterCounts(); });
    $('#f-price').addEventListener('change', function () { onFiltersChanged(); });
    $('#btn-clear-filters').addEventListener('click', clearFilters);
  }
  function refreshFilterCounts() { var pc = state.models.filter(function (m) { return matches(m); }).length, el = $('#filter-result'); if (el) el.textContent = pc + ' of ' + state.models.length + ' models match'; }
  function renderModelSelect() {
    var sel = $('#model'), cur = state.model && state.model.name;
    var groups = {}, matched = 0;
    state.models.forEach(function (m) {
      if (!matches(m)) return;
      matched++;
      (groups[groupOf(m)] = groups[groupOf(m)] || []).push(m);
    });
    var curOut = cur && state.byId[cur] && !matches(state.byId[cur]);
    if (curOut && !matched) (groups[groupOf(state.byId[cur])] = groups[groupOf(state.byId[cur])] || []).push(state.byId[cur]); // nothing matches: keep current visible
    sel.innerHTML = '';
    Object.keys(groups).sort().forEach(function (g) {
      var og = document.createElement('optgroup'); og.label = g.split('|')[1];
      groups[g].sort(sorter())
        .forEach(function (m) {
          var o = document.createElement('option'), label = '';
          try { label = ' · ' + estimate(m, defaultsFor(m)).text; } catch (err) { label = ''; }
          o.value = m.name; o.textContent = (m.title || m.name) + label; og.appendChild(o);
        });
      sel.appendChild(og);
    });
    var note = '';
    if (curOut && matched) {
      var first = sel.options[0] && sel.options[0].value, oldTitle = state.byId[cur].title || cur;
      if (first) { selectModel(first); note = ' · switched from ' + oldTitle + ' (it doesn’t match the filters)'; }
    } else if (cur && state.byId[cur]) sel.value = cur;
    var total = state.models.length, filtering = activeFilterCount() || searchText();
    if (filtering) setModelStatus(matched ? 'Showing ' + matched + ' of ' + total + ' models' + note : 'No models match these filters. Clear some filters.', !matched);
    else if (state.modelSource) setModelStatus((state.modelSource === 'live' ? 'Live list' : 'Saved snapshot (live list unreachable)') + ' · ' + (total - 1) + ' models', state.modelSource !== 'live');
  }
  function healthRank(m) { var h = m.health && m.health.status; return isClassic(m) ? 0 : h === 'healthy' ? 1 : h === 'unknown' || !h ? 2 : 3; }
  function sorter() {
    var byName = function (a, b) { return String(a.title || a.name).localeCompare(String(b.title || b.name)); };
    return function (a, b) {
      if (isClassic(a)) return -1; if (isClassic(b)) return 1;
      if (state.sort === 'name') return byName(a, b);
      if (state.sort === 'newest') return ((b.added_date || 0) - (a.added_date || 0)) || byName(a, b);
      if (state.sort === 'health') return (healthRank(a) - healthRank(b)) || (((b.health && b.health.success_rate) || 0) - ((a.health && a.health.success_rate) || 0)) || byName(a, b);
      var pa = priceOf(a) || Infinity, pb = priceOf(b) || Infinity; // unknown prices last
      return (pa === pb ? 0 : pa < pb ? -1 : 1) || byName(a, b);
    };
  }
  function safeTotal(m) { try { return estimate(m, {}).total || 0; } catch (e) { return 0; } }
  function defaultsFor(m) {
    var v = {};
    FIELDS.forEach(function (fd) { var c = fd.applies(m); if (c && c.def !== undefined && c.def !== '') v[fd.key] = c.def; });
    return v;
  }
  function selectModel(name) {
    var m = state.byId[name] || state.byId[CLASSIC_ID];
    var old = state.values; state.model = m; state.values = {};
    // keep compatible values the user already typed
    FIELDS.forEach(function (fd) {
      var c = fd.applies(m); if (!c) return;
      var keep = old[fd.key];
      if (keep !== undefined && fd.type === 'select') { var opts = (c.options || []).map(function (o) { return o[0]; }); if (!has(opts, keep)) keep = undefined; }
      if (keep !== undefined && fd.type === 'urls' && countUrls(keep) > c.max) keep = undefined;
      state.values[fd.key] = keep !== undefined ? keep : (c.def === undefined ? '' : c.def);
    });
    $('#model').value = m.name;
    renderCard(); renderFields(); renderUploads(); refresh();
  }
  function renderCard() {
    var m = state.model, c = $('#model-card'), e = estimate(m, state.values);
    var b = [];
    if (isClassic(m)) b.push('<span class="badge free">Free · no key</span>');
    else if (isVideo(m) || m.paid_only) b.push('<span class="badge paid" title="Quest pollen cannot pay for this model">Paid pollen only</span>');
    else b.push('<span class="badge quest" title="Free quest pollen can pay for this model">Quest pollen OK</span>');
    b.push('<span class="badge">' + esc(m.category) + '</span>');
    if (m.community) b.push('<span class="badge warn">Community</span>');
    if (m.alpha) b.push('<span class="badge warn">Alpha</span>');
    if (m.input_modalities) b.push('<span class="badge" title="Inputs → outputs">' + esc(m.input_modalities.join('+')) + ' → ' + esc((m.output_modalities || []).join('+')) + '</span>');
    if (maxRefImages(m)) b.push('<span class="badge">≤ ' + maxRefImages(m) + ' reference image' + (maxRefImages(m) > 1 ? 's' : '') + '</span>');
    if (m.health && m.health.status) b.push('<span class="badge' + (m.health.status === 'healthy' ? '' : ' warn') + '" title="' + (m.health.success_rate != null ? Math.round(m.health.success_rate * 10) / 10 + '% success over ' + m.health.requests + ' recent requests' : 'No recent requests') + '">' + esc(m.health.status) + '</span>');
    if (m.per_user_rpm) b.push('<span class="badge">' + m.per_user_rpm + ' req/min</span>');
    var aliases = (m.aliases || []).filter(Boolean);
    c.innerHTML = '<h4>' + esc(m.title || m.name) + ' <span class="muted">' + esc(m.publisher || '') + '</span></h4>' +
      (isClassic(m) ? '' : '<div class="muted" style="font-size:12px;word-break:break-all">' + esc(m.name) + (aliases.length ? ' · aka ' + esc(aliases.join(', ')) : '') + '</div>') +
      '<div class="badges">' + b.join('') + '</div>' +
      (m.description ? '<p class="desc">' + esc(m.description) + '</p>' : '') +
      '<div class="price"><b id="price-main">' + esc(e.text) + '</b><span class="muted" id="price-sub">' + esc(e.sub) + '</span></div>' +
      (e.rates.length ? '<div class="rates" id="price-rates">Rates: ' + esc(e.rates.join(' · ')) + ' (1 pollen ≈ $1)</div>' : '');
  }
  function updatePrice() {
    var e = estimate(state.model, state.values), a = $('#price-main'), s = $('#price-sub');
    if (a) a.textContent = e.text; if (s) s.textContent = e.sub;
  }

  // ------------------------------------------------------------------ fields
  function activeFields() {
    var out = [];
    FIELDS.forEach(function (fd) { var c = fd.applies(state.model); if (c) out.push({ fd: fd, c: c, type: c.type || fd.type }); });
    return out;
  }
  function renderFields() {
    var box = $('#fields'); box.innerHTML = '';
    var list = activeFields();
    list.forEach(function (it) { if (state.values[it.fd.key] === undefined) state.values[it.fd.key] = it.c.def === undefined ? '' : it.c.def; });
    if (!list.length) { box.innerHTML = '<p class="muted full">This model takes only a prompt.</p>'; return; }
    list.forEach(function (it) {
      var fd = it.fd, c = it.c, id = 'f-' + fd.key, wrap = document.createElement('div');
      wrap.className = 'field' + (fd.full || it.type === 'check' ? ' full' : '');
      var tip = '<span class="tip" tabindex="0" data-tip="' + esc(fd.help(c, state.model)) + '">ⓘ</span>';
      var val = state.values[fd.key];
      if (it.type === 'check') {
        wrap.innerHTML = '<label class="check"><input type="checkbox" id="' + id + '"' + (val ? ' checked' : '') + '> ' + esc(fd.label) + ' ' + tip + '</label>';
      } else if (it.type === 'select') {
        wrap.innerHTML = '<label for="' + id + '">' + esc(fd.label) + ' ' + tip + '</label><select id="' + id + '">' +
          c.options.map(function (o) { return '<option value="' + esc(o[0]) + '"' + (String(val) === o[0] ? ' selected' : '') + '>' + esc(o[1]) + '</option>'; }).join('') + '</select>';
      } else if (it.type === 'multi') {
        var chosen = String(val || '').split(',').filter(Boolean);
        wrap.innerHTML = '<label>' + esc(fd.label) + ' ' + tip + '</label><div class="multi" id="' + id + '">' + c.options.map(function (o) {
          var req = has(c.required, o[0]);
          return '<label class="check chipcheck' + (req ? ' req' : '') + '"><input type="checkbox" value="' + o[0] + '"' + (req || has(chosen, o[0]) ? ' checked' : '') + (req ? ' disabled' : '') + '> ' + esc(o[1]) + (req ? ' <span class="muted">(required)</span>' : '') + '</label>';
        }).join('') + '</div>';
      } else if (it.type === 'seed') {
        wrap.className = 'field full';
        wrap.innerHTML = '<label for="' + id + '">' + esc(fd.label) + ' ' + tip + '</label><div class="seedrow">' +
          '<input id="' + id + '" type="number" inputmode="numeric" min="-1" max="2147483647" step="1" placeholder="random each time">' +
          '<button type="button" class="btn small ghost" id="seed-dice" title="New random seed" aria-label="New random seed">🎲</button>' +
          '<label class="check"><input type="checkbox" id="seed-lock"' + (state.seedLocked ? ' checked' : '') + '> Lock</label></div>';
        wrap.querySelector('input').value = val;
      } else if (it.type === 'urls') {
        wrap.innerHTML = '<label for="' + id + '">' + esc(fd.label) + ' <span class="muted">(optional' + (c.max > 1 ? ', up to ' + c.max : '') + ')</span> ' + tip + '</label>' +
          '<textarea id="' + id + '" rows="' + (c.max > 1 ? 2 : 1) + '" placeholder="https://example.com/photo.jpg" spellcheck="false"></textarea>';
        wrap.querySelector('textarea').value = val || '';
      } else {
        wrap.innerHTML = '<label for="' + id + '">' + esc(fd.label) + ' ' + tip + '</label>' +
          '<input id="' + id + '" type="number" inputmode="numeric" min="' + c.min + '" max="' + c.max + '" step="' + (c.step || 1) + '" placeholder="' + (c.optional ? 'random / default' : c.def) + '">';
        wrap.querySelector('input').value = val;
      }
      var err = document.createElement('span'); err.className = 'err'; err.id = 'err-' + fd.key; err.hidden = true; wrap.appendChild(err);
      box.appendChild(wrap);
      if (it.type === 'multi') {
        wrap.querySelectorAll('input[type=checkbox]:not([disabled])').forEach(function (cb) {
          cb.addEventListener('change', function () {
            state.values[fd.key] = Array.prototype.filter.call(wrap.querySelectorAll('input[type=checkbox]:not([disabled])'), function (x) { return x.checked; }).map(function (x) { return x.value; }).join(',');
            refresh();
          });
        });
        return;
      }
      var input = wrap.querySelector('input,select,textarea');
      if (it.type === 'seed') {
        wrap.querySelector('#seed-dice').addEventListener('click', function () { input.value = state.values.seed = String(randomSeed()); setLock(true); refresh(); });
        wrap.querySelector('#seed-lock').addEventListener('change', function (e) { setLock(e.target.checked); if (!e.target.checked && Number(input.value) === -1) input.value = ''; refresh(); });
      }
      input.addEventListener(it.type === 'select' || it.type === 'check' ? 'change' : 'input', function () {
        state.values[fd.key] = it.type === 'check' ? input.checked : input.value;
        if (fd.key === 'seed') setLock(input.value !== '' && Number(input.value) !== -1);
        if (fd.key === 'output_format') { renderFields(); }
        if (fd.key === 'image') renderUploads();
        refresh();
      });
    });
  }

  // ------------------------------------------------------------------ validation
  function splitUrls(s) { return String(s || '').split(/[\n|]+|,(?=\s*https?:\/\/)/).map(function (x) { return x.trim(); }).filter(Boolean); }
  function validUrl(u) { try { var x = new URL(u); return (x.protocol === 'http:' || x.protocol === 'https:') && !!x.hostname; } catch (e) { return false; } }
  function validate() {
    var errs = {}, v = state.values, p = $('#prompt').value.trim();
    if (!p) errs.prompt = 'Type a prompt first.';
    else if (finalPrompt().length > 2000) errs.prompt = 'Prompt plus add-ons is ' + finalPrompt().length + ' characters; keep it under 2,000.';
    activeFields().forEach(function (it) {
      var fd = it.fd, c = it.c, val = v[fd.key];
      if (it.type === 'number' || it.type === 'seed') {
        if (val === '' || val == null) { if (!c.optional) errs[fd.key] = 'Required.'; return; }
        var n = Number(val);
        if (!isFinite(n) || (!c.decimal && Math.floor(n) !== n)) errs[fd.key] = c.decimal ? 'Numbers only.' : 'Whole numbers only.';
        else if (n < c.min || n > c.max) errs[fd.key] = 'Must be ' + c.min + '–' + c.max + '.';
        else if (c.decimal && Math.abs(n / c.step - Math.round(n / c.step)) > 1e-9) errs[fd.key] = 'Use steps of ' + c.step + '.';
        else if (!c.decimal && c.step > 1 && n % c.step) errs[fd.key] = 'Must be a multiple of ' + c.step + '.';
      } else if (it.type === 'urls') {
        var us = splitUrls(val);
        if (us.length > c.max) errs[fd.key] = 'At most ' + c.max + ' URL' + (c.max > 1 ? 's' : '') + '.';
        else { var bad = us.filter(function (u) { return !validUrl(u); }); if (bad.length) errs[fd.key] = 'Not a valid http(s) URL: ' + bad[0].slice(0, 60); }
      } else if (it.type === 'select') {
        if (!has(c.options.map(function (o) { return o[0]; }), String(val))) errs[fd.key] = 'Pick one of the options.';
      }
    });
    var d = activeFields().filter(function (it) { return it.fd.key === 'width'; })[0];
    if (d && !errs.width && !errs.height && d.c.rules.maxPx && Number(v.width) * Number(v.height) > d.c.rules.maxPx)
      errs.height = 'Width × height is over this model’s ' + (d.c.rules.maxPx / 1e6).toFixed(2) + ' MP limit.';
    if (canUpload(state.model) && selectedRefs().length) {
      var maxR = maxRefImages(state.model), totalRefs = selectedRefs().length + countUrls(v.image), bytes = 0;
      selectedRefs().forEach(function (u) { bytes += u.file.size; });
      if (totalRefs > maxR) errs.uploads = 'This model takes at most ' + maxR + ' reference image' + (maxR > 1 ? 's' : '') + ' (uploads + URLs). Remove ' + (totalRefs - maxR) + '.';
      else if (bytes > UPLOAD_TOTAL) errs.uploads = 'Uploads total ' + mb(bytes) + '; keep it under ' + mb(UPLOAD_TOTAL) + '.';
    }
    if (v.end_frame && !splitUrls(v.start_frame).length && !errs.end_frame) errs.end_frame = 'Add a start frame too.';
    if (v.output_format === 'gif') {
      if (v.transparent) errs.transparent = 'GIFs cannot be transparent.';
      if (!errs.frame_count && !errs.frame_duration_ms && Number(v.frame_count) * Number(v.frame_duration_ms) > 10000) errs.frame_duration_ms = 'Frames × duration must be 10,000 ms or less.';
    }
    state.errors = errs;
    return errs;
  }
  function showErrors() {
    var errs = state.errors, adv = state.mode === 'adv';
    var ue = $('#err-uploads'); if (ue) { ue.hidden = !errs.uploads; ue.textContent = errs.uploads || ''; }
    ['prompt'].concat(FIELDS.map(function (f) { return f.key; })).forEach(function (k) {
      var el = $('#err-' + k), inp = k === 'prompt' ? $('#prompt') : $('#f-' + k);
      var show = !!(errs[k] && (k !== 'prompt' || state.touched));
      if (el) { el.hidden = !show; el.textContent = show ? errs[k] : ''; }
      if (inp) inp.classList.toggle('invalid', show);
    });
    var hidden = Object.keys(errs).filter(function (k) { return k !== 'prompt' && k !== 'uploads'; });
    return { count: Object.keys(errs).length, hiddenAdvErr: !adv && hidden.length };
  }

  // ------------------------------------------------------------------ request building
  function buildRequest() {
    var m = state.model, v = state.values, p = finalPrompt();
    var q = [];
    function add(k, val) { if (val !== '' && val != null && val !== false) q.push([k, String(val)]); }
    if (isClassic(m)) {
      add('width', v.width); add('height', v.height); add('seed', seedFor());
      return { url: CLASSIC + encodeURIComponent(p) + qs(q), classic: true, video: false };
    }
    add('model', m.name);
    var imgs = [];
    activeFields().forEach(function (it) {
      var k = it.fd.key, val = v[k], c = it.c;
      if (k === 'image' || k === 'start_frame' || k === 'end_frame') { imgs = imgs.concat(splitUrls(val)); return; }
      if (it.type === 'urls') { if (splitUrls(val).length) add(k, splitUrls(val).join('|')); return; }
      if (k === 'resolution' && val === c.def) return;           // first advertised = default
      if (k === 'quality' && val === 'medium') return;           // schema default
      if (k === 'safe' && !val) return;
      if (k === 'seed') return;
      if (it.type === 'check') { if (val) add(k, 'true'); return; }
      add(k, val);
    });
    add('seed', seedFor()); // models without seed support ignore it, but it stops the API returning a cached copy
    var ups = activeUploads();
    if (ups.length) {
      // Multipart POST /v1/images/edits: the documented way to send local files.
      var f = [['model', m.name], ['prompt', p]];
      if (v.width && v.height) f.push(['size', v.width + 'x' + v.height]);
      q.forEach(function (kv) { if (kv[0] !== 'model' && kv[0] !== 'width' && kv[0] !== 'height' && kv[0] !== 'aspectRatio' && kv[0] !== 'reasoning') f.push(kv); });
      f.push(['response_format', 'b64_json']);
      return { edit: true, url: GEN + '/v1/images/edits', fields: f, files: ups, urls: imgs, classic: false, video: false };
    }
    if (imgs.length) add('image', imgs.join('|')); // docs: put image= last
    var path = isVideo(m) ? '/video/' : '/image/';
    return { url: GEN + path + encodeURIComponent(p) + qs(q), classic: false, video: isVideo(m) };
  }
  function randomSeed() { var a = new Uint32Array(1); crypto.getRandomValues(a); return a[0] % 2147483647; }
  function setLock(on) { state.seedLocked = !!on; var l = $('#seed-lock'); if (l) l.checked = !!on; }
  // Seed used by the next request: locked + valid number = reuse it; otherwise the pending random seed.
  function seedFor() {
    var v = state.values.seed;
    if (state.seedLocked && v !== '' && v != null && Number(v) >= 0) return String(Number(v));
    if (state.nextSeed == null) state.nextSeed = randomSeed();
    return String(state.nextSeed);
  }
  function qs(q) { return q.length ? '?' + q.map(function (kv) { return encodeURIComponent(kv[0]) + '=' + encodeURIComponent(kv[1]); }).join('&') : ''; }
  function maskedKey() { return state.key ? 'sk_••••••••••••' : 'YOUR_API_KEY'; }
  function renderApi() {
    var r = buildRequest(), out;
    var ext = r.video ? 'mp4' : 'jpg';
    if (state.api === 'py' || state.api === 'agent') { $('#api-code').textContent = codeFor(r, state.api); return; }
    if (r.edit) {
      var shq = function (x) { return "'" + String(x).replace(/'/g, "'\\''") + "'"; };
      var fileNames = r.files.map(function (u, i) { return 'your-image-' + (i + 1) + '.' + (u.file.type.split('/')[1] || 'png').replace('jpeg', 'jpg'); });
      if (state.api === 'url') out = 'POST ' + r.url + '\nAuthorization: Bearer ' + maskedKey() + '\nContent-Type: multipart/form-data\n\n' +
        r.fields.map(function (kv) { return kv[0] + ' = ' + kv[1]; }).join('\n') + '\n' +
        fileNames.map(function (n) { return 'image = <file: ' + n + '>'; }).join('\n') + (r.urls.length ? '\n' + r.urls.map(function (u) { return 'image = ' + u; }).join('\n') : '') +
        '\n\n# Response: JSON { data: [{ b64_json, media_type }] }';
      else if (state.api === 'curl') out = 'curl ' + r.url + ' \\\n  -H "Authorization: Bearer ' + maskedKey() + '" \\\n' +
        r.fields.map(function (kv) { return '  -F ' + shq(kv[0] + '=' + kv[1]) + ' \\\n'; }).join('') +
        fileNames.map(function (n) { return '  -F image=@' + n + ' \\\n'; }).join('') + r.urls.map(function (u) { return '  -F ' + shq('image=' + u) + ' \\\n'; }).join('') +
        "  | jq -r '.data[0].b64_json' | base64 -d > output." + ext;
      else out = 'const form = new FormData();\n' + r.fields.map(function (kv) { return 'form.append(' + JSON.stringify(kv[0]) + ', ' + JSON.stringify(kv[1]) + ');'; }).join('\n') + '\n' +
        fileNames.map(function (n) { return 'form.append("image", fileInput.files[0]); // ' + n; }).join('\n') + (r.urls.length ? '\n' + r.urls.map(function (u) { return 'form.append("image", ' + JSON.stringify(u) + ');'; }).join('\n') : '') +
        '\nconst res = await fetch("' + r.url + '", {\n  method: "POST",\n  headers: { Authorization: "Bearer ' + maskedKey() + '" },\n  body: form\n});\nconst { data } = await res.json();\nconst src = "data:" + data[0].media_type + ";base64," + data[0].b64_json;';
      $('#api-code').textContent = out; return;
    }
    if (state.api === 'url') out = r.url + (r.classic ? '' : '\n\n# Header: Authorization: Bearer ' + maskedKey());
    else if (state.api === 'curl') out = 'curl -L "' + r.url + '" \\\n' + (r.classic ? '' : '  -H "Authorization: Bearer ' + maskedKey() + '" \\\n') + '  -o output.' + ext;
    else out = 'const res = await fetch("' + r.url + '"' + (r.classic ? '' : ', {\n  headers: { Authorization: "Bearer ' + maskedKey() + '" }\n}') + ');\nif (!res.ok) throw new Error((await res.json()).error?.message);\nconst blob = await res.blob();\nconst src = URL.createObjectURL(blob);';
    $('#api-code').textContent = out;
  }

  function codeFor(r, kind) {
    var ext = r.video ? 'mp4' : 'jpg';
    if (kind === 'py') {
      if (r.classic) return 'import requests\n\nurl = ' + JSON.stringify(r.url) + '\nres = requests.get(url, timeout=300)\nres.raise_for_status()\nopen("output.jpg", "wb").write(res.content)';
      if (r.edit) return 'import base64, os, requests\n\nres = requests.post(\n    "' + r.url + '",\n    headers={"Authorization": "Bearer " + os.environ["POLLINATIONS_API_KEY"]},\n    data=' + JSON.stringify(r.fields.reduce(function (o, kv) { o[kv[0]] = kv[1]; return o; }, {}), null, 4).replace(/\n/g, '\n    ') + ',\n    files=[' + r.files.map(function (u, i) { return '("image", open("your-image-' + (i + 1) + '.png", "rb"))'; }).join(', ') + '],\n    timeout=300,\n)\nres.raise_for_status()\nitem = res.json()["data"][0]\nopen("output.png", "wb").write(base64.b64decode(item["b64_json"]))';
      return 'import os, requests\n\nurl = ' + JSON.stringify(r.url) + '\nres = requests.get(url, headers={"Authorization": "Bearer " + os.environ["POLLINATIONS_API_KEY"]}, timeout=600)\nres.raise_for_status()\nopen("output.' + ext + '", "wb").write(res.content)';
    }
    // short, copy-paste brief for an AI agent
    var what = r.video ? 'video' : 'image';
    if (r.classic) return 'Generate an image for me with the free Pollinations Classic API (no key needed).\nGET ' + r.url + '\nSave the response body (JPEG) as output.jpg. If you get 402/503, wait 45 seconds and retry once.';
    if (r.edit) return 'Edit my image(s) with the Pollinations API.\nPOST ' + r.url + ' as multipart/form-data\nHeader: Authorization: Bearer $POLLINATIONS_API_KEY (read it from the environment, never print it)\nForm fields: ' + r.fields.map(function (kv) { return kv[0] + '=' + kv[1]; }).join(', ') + '\nAttach my image file(s) as "image" (' + r.files.length + ' file' + (r.files.length > 1 ? 's' : '') + ').\nThe reply is JSON: base64-decode data[0].b64_json and save it as output.png. On 402, tell me I am out of pollen.';
    return 'Generate an ' + what + ' with the Pollinations API.\nGET ' + r.url + '\nHeader: Authorization: Bearer $POLLINATIONS_API_KEY (read it from the environment, never print it)\nSave the response body as output.' + ext + '. On 402, tell me I am out of pollen; on 5xx, retry once.\nPrices and models: https://gen.pollinations.ai/image/models';
  }

  // ------------------------------------------------------------------ refresh / UI state
  function refresh() {
    if (!state.model) return;
    var p = $('#prompt').value, fp = finalPrompt(); $('#prompt-count').textContent = (fp.length !== p.trim().length ? fp.length + ' with add-ons' : p.length) + ' / 2000';
    renderPreview(); renderSizes();
    validate(); var st = showErrors(); updatePrice(); if (state.mode === 'adv') renderApi();
    var m = state.model, btn = $('#btn-gen'), note = '';
    var needsKey = m && !isClassic(m) && !state.key;
    btn.disabled = !!state.busy || st.count > 0 || !m;
    btn.textContent = state.busy ? 'Generating…' : needsKey ? 'Connect to generate' : isVideo(m) ? 'Generate video' : 'Generate';
    if (needsKey) { btn.disabled = !!state.busy || st.count > 0; note = 'This model needs a Pollinations key. Connect Pollen or paste a key, or pick “Classic (free, no key)”.'; }
    else if (state.errors.prompt && !state.touched) note = 'Type a prompt to start.';
    else if (st.hiddenAdvErr) note = 'Some settings are invalid. Open Advanced to fix them.';
    else if (m && (m.paid_only || isVideo(m)) && state.key) note = 'Paid-only model: spends purchased pollen, not quest pollen.';
    else if (isClassic(m)) note = 'Free and anonymous. Busy at times; the app retries once automatically.';
    $('#gen-note').textContent = note;
  }
  function setMode(mode) {
    state.mode = mode;
    $('#tab-simple').classList.toggle('active', mode === 'simple'); $('#tab-simple').setAttribute('aria-selected', mode === 'simple');
    $('#tab-adv').classList.toggle('active', mode === 'adv'); $('#tab-adv').setAttribute('aria-selected', mode === 'adv');
    $('#adv').hidden = mode !== 'adv'; $('#api').hidden = mode !== 'adv';
    refresh();
  }
  function showMsg(text, kind) { var el = $('#msg'); el.hidden = !text; el.textContent = text || ''; el.className = 'msg' + (kind ? ' ' + kind : ''); }

  // ------------------------------------------------------------------ generate
  function friendlyError(status, body, isClassicReq) {
    var e = (body && body.error) || {}, code = e.code || '', msg = e.message || (typeof body === 'string' ? body : '');
    if (isClassicReq && status === 402) return 'Free limit reached: the Classic API allows 1 image every 45 seconds per connection. ' + (msg.match(/Retry after \d+s/) ? msg.match(/Retry after \d+s/)[0] + ', or connect' : 'Wait a bit, or connect') + ' a key for unlimited images.';
    if (isClassicReq && (status === 503 || status === 429)) return 'The free Classic API is busy right now. Wait a few seconds and try again, or connect a key for full access.';
    if (status === 401) return 'Your key is missing, invalid or expired. Connect Pollen again or paste a fresh key.';
    if (status === 402) {
      if (code === 'KEY_BUDGET_EXHAUSTED') return 'This key has used up its budget. Raise its budget at enter.pollinations.ai/keys, or connect again.';
      if (code === 'QUEST_POLLEN_ONLY') return 'This key can only spend quest pollen, and this model needs paid pollen. Allow paid balance on the key or pick a “Quest pollen OK” model.';
      if (code === 'QUEST_POLLEN_RESTRICTED') return 'Your quest pollen is locked until a first purchase. Pick a different model or top up.';
      return 'Not enough pollen for this request. Paid-only models need purchased pollen (quest pollen doesn’t count). Try a “Quest pollen OK” model or top up at enter.pollinations.ai.';
    }
    if (status === 403) return 'This key doesn’t have permission for that model. Reconnect and allow it.';
    if (status === 400) return 'The model rejected these settings: ' + (msg || 'invalid parameters') + '.';
    if (status === 422) return 'Blocked by the content policy. Try rewording the prompt.';
    if (status === 429) return 'Too many requests. Wait a moment and try again.' + (msg ? ' (' + msg + ')' : '');
    if (status >= 500) return 'The provider failed or is busy (' + status + '). It’s safe to try again' + (msg ? ': ' + msg : '.');
    return 'Something went wrong (' + status + ')' + (msg ? ': ' + msg : '.');
  }
  function uid(p) { return window.PSStore ? PSStore.uid(p) : (p || '') + Date.now().toString(36) + Math.random().toString(36).slice(2, 10); }
  function headersObj(h) { var o = {}; try { h.forEach(function (v, k) { o[k] = v; }); } catch (e) {} return o; }
  function snapshotValues() { var v = {}; Object.keys(state.values).forEach(function (k) { v[k] = state.values[k]; }); return v; }
  function generate() {
    var m = state.model;
    state.touched = true; validate();
    if (Object.keys(state.errors).length) { refresh(); return; }
    if (!isClassic(m) && !state.key) { startConnect(); return; }
    var seedUsed = seedFor(); // the seed shown in the API view; a fresh one is rolled after each request
    if (!state.seedLocked && $('#f-seed')) { $('#f-seed').value = ''; $('#f-seed').placeholder = 'random · last ' + seedUsed; state.values.seed = ''; }
    state.lastSeed = seedUsed;
    var req = buildRequest(), ctrl = new AbortController(), timeoutMs = req.video ? 600000 : 240000;
    var timer = setTimeout(function () { ctrl.abort('timeout'); }, timeoutMs);
    state.busy = ctrl; $('#stage').classList.add('busy'); $('#btn-cancel').hidden = false; showMsg(req.video ? 'Generating video… this can take a few minutes.' : 'Generating…'); refresh();
    var t0 = Date.now(), tries = 0;
    var ctx = { kind: isVideo(m) ? 'video' : 'image', model: m.name, prompt: finalPrompt(), rawPrompt: ($('#prompt').value || '').trim(), addons: state.addons.slice(), values: snapshotValues(), seed: seedUsed, refs: activeUploads().length };
    emit('prompt', { id: uid('p'), ts: Date.now(), kind: ctx.kind, text: ctx.rawPrompt, addons: ctx.addons, model: ctx.model, values: ctx.values });
    function reqInfo() {
      var info = { method: req.edit ? 'POST' : 'GET', url: req.url, headers: req.classic ? {} : { Authorization: 'Bearer ' + maskedKey() } };
      if (req.edit) { info.headers['Content-Type'] = 'multipart/form-data'; info.body = req.fields.map(function (kv) { return kv[0] + '=' + kv[1]; }).concat(req.files.map(function (u, i) { return 'image=<file ' + (u.name || 'image-' + (i + 1)) + ', ' + mb(u.file.size) + '>'; })).concat(req.urls.map(function (u) { return 'image=' + u; })); }
      return info;
    }
    function log(res, body, extra) {
      var rec = { id: uid('log'), ts: Date.now(), kind: ctx.kind, model: ctx.model, ms: Date.now() - t0, request: reqInfo(),
        status: res ? res.status : 0, ok: !!(res && res.ok), responseHeaders: res ? headersObj(res.headers) : {}, responseBody: body };
      if (extra) Object.keys(extra).forEach(function (k) { rec[k] = extra[k]; });
      emit('log', rec);
      return rec;
    }
    function attempt() {
      tries++;
      var opts = { signal: ctrl.signal };
      if (!req.classic) opts.headers = { Authorization: 'Bearer ' + state.key };
      if (req.edit) {
        var form = new FormData();
        req.fields.forEach(function (kv) { form.append(kv[0], kv[1]); });
        req.files.forEach(function (u) { form.append('image', u.file, u.name || 'image.png'); });
        req.urls.forEach(function (u) { form.append('image', u); });
        opts.method = 'POST'; opts.body = form;
      }
      return fetch(req.url, opts).then(function (res) {
        if (!res.ok) {
          return res.text().then(function (t) {
            var body; try { body = JSON.parse(t); } catch (e) { body = t.slice(0, 200); }
            var lr = log(res, t.slice(0, 4000), { error: true });
            if (req.classic && (res.status === 503 || res.status === 429) && tries < 2) {
              var wait = Math.min(15, parseInt(res.headers.get('retry-after'), 10) || 10);
              showMsg('Free Classic API is busy. Retrying in ' + wait + ' s…');
              return new Promise(function (ok) { setTimeout(ok, wait * 1000); }).then(attempt);
            }
            if (req.classic && res.status === 403) return loadViaImg(req.url, m, t0, ctx); // site needs Turnstile for CORS fetch: plain <img> still works
            throw { friendly: friendlyError(res.status, body, req.classic), logId: lr.id };
          });
        }
        if (req.edit) return res.json().then(function (j) {
          var d = j && j.data && j.data[0];
          var shown = JSON.stringify(j, function (k, v) { return k === 'b64_json' && typeof v === 'string' ? '<base64, ' + v.length + ' chars>' : v; }, 2);
          if (!d || !(d.b64_json || d.url)) { log(res, shown, { error: true }); throw { friendly: 'The model returned no image. Try again.' }; }
          if (d.url && !d.b64_json) return fetch(d.url).then(function (r2) { return r2.blob(); }).then(function (blob) { addResult(blob, res, m, Date.now() - t0, ctx, shown); });
          var bin = atob(d.b64_json), arr = new Uint8Array(bin.length);
          for (var i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
          addResult(new Blob([arr], { type: d.media_type || 'image/png' }), res, m, Date.now() - t0, ctx, shown);
        });
        return res.blob().then(function (blob) { addResult(blob, res, m, Date.now() - t0, ctx, '<' + (blob.type || 'binary') + ', ' + mb(blob.size) + '>'); });
      });
    }
    ctx.log = log;
    attempt().catch(function (err) {
      if (err && err.friendly) showMsg(err.friendly, 'error');
      else if (ctrl.signal.aborted) { log(null, '', { error: true, note: String(ctrl.signal.reason || 'aborted') }); showMsg(ctrl.signal.reason === 'timeout' ? 'Timed out. The provider took too long; try again or pick a faster model.' : 'Cancelled.', ctrl.signal.reason === 'timeout' ? 'error' : ''); }
      else { log(null, String(err && err.message || err), { error: true, note: 'network error' }); showMsg('Network error: could not reach Pollinations. Check your connection and try again.', 'error'); }
    }).then(function () {
      if (!state.seedLocked) state.nextSeed = randomSeed();
      clearTimeout(timer); state.busy = null; $('#stage').classList.remove('busy'); $('#btn-cancel').hidden = true; refresh();
    });
  }
  function loadViaImg(url, m, t0, ctx) {
    return new Promise(function (ok, fail) {
      var img = new Image();
      img.onload = function () {
        var meta = 'sana (classic) · seed ' + state.lastSeed + ' · ' + img.naturalWidth + '×' + img.naturalHeight + ' · ' + ((Date.now() - t0) / 1000).toFixed(1) + ' s · free';
        var lr = ctx.log(null, '<loaded via <img>: ' + img.naturalWidth + '×' + img.naturalHeight + '>', { note: 'CORS fetch needed Turnstile; loaded as a plain image', status: 200, ok: true });
        var item = { id: uid('it'), ts: Date.now(), kind: 'image', external: url, ext: 'jpg', type: 'image/jpeg', model: ctx.model, modelUsed: 'sana', prompt: ctx.prompt, rawPrompt: ctx.rawPrompt, addons: ctx.addons, values: ctx.values, seed: ctx.seed, cost: 0, meta: meta, logId: lr.id, ms: Date.now() - t0 };
        emit('result', item);
        state.results.unshift({ id: item.id, url: url, video: false, ext: 'jpg', external: true, meta: meta, prompt: ctx.prompt });
        show(0); showMsg(''); ok();
      };
      img.onerror = function () { fail({ friendly: 'The free Classic API refused this request (it may be rate limited: 1 image every 45 s). Try again shortly or connect a key.' }); };
      img.src = url;
    });
  }
  function actualCost(res, m) {
    if (!m.pricing) return null;
    var map = { promptTextTokens: 'x-usage-prompt-text-tokens', promptCachedTokens: 'x-usage-prompt-cached-tokens', promptImageTokens: 'x-usage-prompt-image-tokens',
      completionTextTokens: 'x-usage-completion-text-tokens', completionImageTokens: 'x-usage-completion-image-tokens',
      completionVideoSeconds: 'x-usage-completion-video-seconds', completionVideoTokens: 'x-usage-completion-video-tokens', completionAudioSeconds: 'x-usage-completion-audio-seconds', promptVideoSeconds: 'x-usage-prompt-video-seconds' };
    var pr = activePricing(m, state.values).pricing, total = 0, seen = false;
    Object.keys(map).forEach(function (k) { var h = res.headers.get(map[k]); if (h != null && pr[k]) { total += num(h) * num(pr[k]); seen = true; } });
    return seen ? total : null;
  }
  function addResult(blob, res, m, ms, ctx, bodySummary) {
    var type = blob.type || res.headers.get('content-type') || '';
    if (/json|text\/html/.test(type)) { if (ctx) ctx.log(res, bodySummary, { error: true }); showMsg('The server returned no image. Try again.', 'error'); return; }
    var url = URL.createObjectURL(blob), cost = req2cost(res, m);
    var ext = /svg/.test(type) ? 'svg' : /png/.test(type) ? 'png' : /webp/.test(type) ? 'webp' : /gif/.test(type) ? 'gif' : /mp4|video/.test(type) ? 'mp4' : 'jpg';
    var used = res.headers.get('x-model-used') || (isClassic(m) ? 'sana (classic)' : m.name);
    var dims = res.headers.get('x-image-dimensions');
    var meta = used + ' · seed ' + state.lastSeed + (dims ? ' · ' + dims : '') + ' · ' + (ms / 1000).toFixed(1) + ' s' + (res.headers.get('x-cache') === 'HIT' ? ' · cached' : '') + (cost != null ? ' · billed ≈ ' + fmt(cost) + ' pollen' : isClassic(m) ? ' · free' : '');
    var lr = ctx ? ctx.log(res, bodySummary, { cost: cost }) : null;
    var item = { id: uid('it'), ts: Date.now(), kind: /video|mp4/.test(type) ? 'video' : 'image', blob: blob, type: type, ext: ext, model: m.name, modelUsed: used, prompt: ctx ? ctx.prompt : finalPrompt(), rawPrompt: ctx && ctx.rawPrompt, addons: ctx && ctx.addons, values: ctx && ctx.values, seed: state.lastSeed, cost: isClassic(m) ? 0 : cost, meta: meta, logId: lr && lr.id, ms: ms, dims: dims };
    emit('result', item);
    state.results.unshift({ id: item.id, url: url, video: /video|mp4/.test(type), ext: ext, meta: meta, prompt: item.prompt });
    show(0); showMsg('');
  }
  function req2cost(res, m) { try { return isClassic(m) ? null : actualCost(res, m); } catch (e) { return null; } }
  function show(i) {
    var r = state.results[i]; if (!r) return; state.current = i;
    var st = $('#stage'); st.classList.remove('empty'); st.innerHTML = '';
    var el = document.createElement(r.video ? 'video' : 'img');
    el.src = r.url; if (r.video) { el.controls = true; el.autoplay = true; el.loop = true; el.playsInline = true; } else el.alt = r.prompt;
    st.appendChild(el);
    $('#result-bar').hidden = false; $('#result-meta').textContent = r.meta;
    var dl = $('#btn-dl'); dl.href = r.url;
    if (r.external) { dl.removeAttribute('download'); dl.target = '_blank'; dl.textContent = 'Open full size'; }
    else { dl.download = 'pollen-studio-' + Date.now() + '.' + r.ext; dl.removeAttribute('target'); dl.textContent = 'Download'; }
    var th = $('#thumbs'); th.innerHTML = '';
    state.results.forEach(function (x, j) {
      var b = document.createElement('button'); b.type = 'button'; b.title = x.prompt; if (j === i) b.className = 'active';
      b.innerHTML = x.video ? '<span class="vid">🎬</span>' : '<img alt="">';
      if (!x.video) b.querySelector('img').src = x.url;
      b.addEventListener('click', function () { show(j); });
      th.appendChild(b);
    });
  }

  // ------------------------------------------------------------------ auth (memory only)
  function setKey(k) {
    state.key = k || null;
    $('#auth-pill').textContent = k ? 'Key connected' : 'Free mode';
    $('#auth-pill').classList.toggle('on', !!k);
    $('#btn-connect').hidden = !!k; $('#btn-paste').hidden = !!k; $('#btn-forget').hidden = !k;
    emit('key', !!k);
    if (k && state.model && isClassic(state.model) && state.models.length > 1) selectModel(defaultKeyed());
    else if (!k && state.model && !isClassic(state.model)) refresh();
    else refresh();
  }
  function randomToken() { var b = crypto.getRandomValues(new Uint8Array(18)), s = ''; for (var i = 0; i < b.length; i++) s += ('0' + b[i].toString(16)).slice(-2); return s; }
  function authUrl(st) {
    var p = new URLSearchParams({ redirect_uri: location.origin + location.pathname, state: st, budget: '2', expiry: '1' });
    return ENTER + '/authorize?' + p.toString();
  }
  function startConnect() {
    var st = randomToken(); state.authState = st;
    var w = window.open(authUrl(st), 'pollen-auth', 'width=520,height=760');
    if (!w) { // popup blocked: full redirect; the state survives the trip in sessionStorage and is deleted on return
      try { sessionStorage.setItem(AUTH_STATE, st); } catch (e) {}
      location.href = authUrl(st);
      return;
    }
    showMsg('Finish connecting in the Pollinations window…');
  }
  function handleReturn() {
    if (!location.hash || location.hash.length < 2) return false;
    var h = new URLSearchParams(location.hash.slice(1));
    if (!h.has('api_key') && !h.has('error')) return false;
    history.replaceState(null, '', location.pathname + location.search);
    // In the popup: hand the key to the opener tab and close.
    if (window.opener && window.opener !== window) {
      try { window.opener.postMessage({ type: 'pollen-studio-auth', key: h.get('api_key'), error: h.get('error'), state: h.get('state') }, location.origin); } catch (e) {}
      window.close();
      return true;
    }
    var expected = null; try { expected = sessionStorage.getItem(AUTH_STATE); sessionStorage.removeItem(AUTH_STATE); } catch (e) {}
    if (h.get('error')) showMsg('Connection cancelled (' + h.get('error') + ').', 'error');
    else if (expected && h.get('state') !== expected) showMsg('Connection failed a security check. Please try again.', 'error');
    else if (/^sk_/.test(h.get('api_key') || '')) { setKey(h.get('api_key')); showMsg('Connected. Your key lives in this tab only.', 'ok'); }
    return false;
  }
  window.addEventListener('message', function (e) {
    if (e.origin !== location.origin || !e.data || e.data.type !== 'pollen-studio-auth') return;
    if (e.data.error) { showMsg('Connection cancelled (' + e.data.error + ').', 'error'); return; }
    if (!state.authState || e.data.state !== state.authState) { showMsg('Connection failed a security check. Please try again.', 'error'); return; }
    state.authState = null;
    if (/^sk_/.test(e.data.key || '')) { setKey(e.data.key); showMsg('Connected. Your key lives in this tab only.', 'ok'); }
  });

  // ------------------------------------------------------------------ size presets (snapped to the model's documented limits)
  var SIZE_PRESETS = [['Square', 1024, 1024], ['Portrait 2:3', 1024, 1536], ['Landscape 3:2', 1536, 1024], ['Portrait 4:5', 1024, 1280], ['HD 16:9', 1920, 1080], ['Vertical 9:16', 1080, 1920]];
  function snapDims(w, h, r) {
    var s = 1;
    if (r.maxPx && w * h > r.maxPx) s = Math.sqrt(r.maxPx / (w * h));
    s = Math.min(s, r.max / w, r.max / h);
    var m = r.mult > 1 ? r.mult : 8;
    var W = Math.floor(w * s / m) * m, H = Math.floor(h * s / m) * m;
    if (W < r.min || H < r.min) { var up = Math.max(r.min / W, r.min / H); W = Math.ceil(W * up / m) * m; H = Math.ceil(H * up / m) * m; }
    return [W, H];
  }
  function renderSizes() {
    var box = $('#size-box'); if (!box) return;
    var m = state.model, wf = m && !isVideo(m) && FIELDS[0].applies(m);
    box.hidden = !wf; if (!wf) return;
    var r = wf.rules, cw = Number(state.values.width), ch = Number(state.values.height);
    var html = SIZE_PRESETS.map(function (p) {
      var d = snapDims(p[1], p[2], r), on = d[0] === cw && d[1] === ch, snapped = d[0] !== p[1] || d[1] !== p[2];
      return '<button type="button" class="chip' + (on ? ' on' : '') + '" data-w="' + d[0] + '" data-h="' + d[1] + '" title="' + (snapped ? 'Requested ' + p[1] + '×' + p[2] + ', snapped to this model’s limits' : '') + '">' + esc(p[0]) + ' <span class="n">' + d[0] + '×' + d[1] + (snapped ? '*' : '') + '</span></button>';
    }).join('');
    if (box.dataset.sig !== html) {
      box.dataset.sig = html;
      $('#size-chips').innerHTML = html;
      box.querySelectorAll('.chip').forEach(function (b) {
        b.addEventListener('click', function () {
          state.values.width = b.dataset.w; state.values.height = b.dataset.h;
          if ($('#f-width')) $('#f-width').value = b.dataset.w; if ($('#f-height')) $('#f-height').value = b.dataset.h;
          refresh();
        });
      });
    }
    $('#size-note').textContent = r.mult > 1 || r.maxPx || r.min > 64 ? '* adjusted to this model: ' + dimCfg(r).range.replace(/^Range /, '') : '';
  }

  // ------------------------------------------------------------------ uploads (memory only)
  function mb(n) { return (n / 1048576).toFixed(n < 1048576 ? 2 : 1) + ' MB'; }
  function refLimit() { return canUpload(state.model) ? Math.max(0, maxRefImages(state.model) - countUrls(state.values.image)) : 0; }
  function makeRef(blob, name, id, ts, persist) {
    var r = { id: id || uid('ref'), file: blob, name: name || 'image', url: URL.createObjectURL(blob), ts: ts || Date.now(), selected: false };
    state.refs.unshift(r);
    if (persist) emit('ref-added', { id: r.id, ts: r.ts, name: r.name, type: blob.type, blob: blob });
    return r;
  }
  function addFiles(list, opts) {
    var rejected = [], added = 0;
    Array.prototype.forEach.call(list || [], function (file) {
      if (!file) return;
      if (!has(UPLOAD_TYPES, file.type)) { rejected.push((file.name || 'file') + ': only PNG, JPG or WebP'); return; }
      if (file.size > UPLOAD_MAX) { rejected.push((file.name || 'file') + ': ' + mb(file.size) + ' is over ' + mb(UPLOAD_MAX)); return; }
      var r = makeRef(file, file.name || (opts && opts.name) || 'pasted image', null, null, true);
      if (selectedRefs().length < refLimit()) r.selected = true;
      added++;
    });
    var note = added && canUpload(state.model) ? '' : added ? ' Saved to your reference gallery; pick a model that takes reference images to use them.' : '';
    showMsg(rejected.length ? 'Skipped ' + rejected.join('; ') + '.' + note : note.trim(), rejected.length ? 'error' : '');
    renderUploads(); refresh();
    return added;
  }
  function toggleRef(id) {
    var r = state.refs.filter(function (x) { return x.id === id; })[0]; if (!r) return;
    if (!r.selected && selectedRefs().length >= refLimit()) { showMsg('This model takes at most ' + maxRefImages(state.model) + ' reference image' + (maxRefImages(state.model) > 1 ? 's' : '') + '. Unselect one first.', 'error'); return; }
    r.selected = !r.selected; renderUploads(); refresh();
  }
  function deleteRef(id) {
    state.refs = state.refs.filter(function (x) { if (x.id === id) { URL.revokeObjectURL(x.url); return false; } return true; });
    emit('ref-removed', id); renderUploads(); refresh();
  }
  function renderUploads() {
    var box = $('#upload-box'), m = state.model, ok = canUpload(m);
    box.hidden = !ok; if (!ok) return;
    var max = maxRefImages(m), sel = selectedRefs().length;
    $('#upload-max').textContent = sel + ' of ' + max + ' selected · PNG, JPG, WebP · ' + mb(UPLOAD_MAX) + ' each';
    var list = $('#upload-list'); list.innerHTML = '';
    list.className = 'ref-grid';
    state.refs.forEach(function (u) {
      var d = document.createElement('div'); d.className = 'ref' + (u.selected ? ' on' : '');
      d.innerHTML = '<button type="button" class="ref-pick" aria-pressed="' + u.selected + '" title="' + esc(u.name) + ' · ' + mb(u.file.size) + '"><img alt=""><span class="ref-check">' + (u.selected ? '✓' : '') + '</span></button><button type="button" class="up-x" aria-label="Delete from reference gallery">×</button>';
      d.querySelector('img').src = u.url;
      d.querySelector('.ref-pick').addEventListener('click', function () { toggleRef(u.id); });
      d.querySelector('.up-x').addEventListener('click', function () { deleteRef(u.id); });
      list.appendChild(d);
    });
    $('#upload-drop').classList.toggle('full', false);
  }
  function initUploads() {
    var drop = $('#upload-drop'), input = $('#upload-input');
    input.addEventListener('change', function () { addFiles(input.files); input.value = ''; });
    drop.addEventListener('click', function (e) { if (e.target === drop || e.target.closest('.up-cta')) input.click(); });
    drop.addEventListener('keydown', function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); input.click(); } });
    ['dragenter', 'dragover'].forEach(function (t) { drop.addEventListener(t, function (e) { e.preventDefault(); drop.classList.add('over'); }); });
    ['dragleave', 'drop'].forEach(function (t) { drop.addEventListener(t, function (e) { e.preventDefault(); drop.classList.remove('over'); }); });
    drop.addEventListener('drop', function (e) { addFiles(e.dataTransfer && e.dataTransfer.files); });
    document.addEventListener('paste', function (e) {
      if (!canUpload(state.model)) return;
      var items = (e.clipboardData && e.clipboardData.items) || [], files = [];
      for (var i = 0; i < items.length; i++) if (items[i].kind === 'file') { var f = items[i].getAsFile(); if (f) files.push(f); }
      if (files.length) { e.preventDefault(); addFiles(files); }
    });
  }

  // ------------------------------------------------------------------ helpers
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }

  // ------------------------------------------------------------------ init
  function init() {
    if (handleReturn()) return;
    $('#prompt').addEventListener('input', function () { state.touched = true; refresh(); });
    $('#prompt').addEventListener('keydown', function (e) { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !$('#btn-gen').disabled) generate(); });
    $('#model').addEventListener('change', function () { selectModel($('#model').value); });
    initUploads(); renderAddons();
    $('#model-filter').value = '';
    $('#model-filter').addEventListener('input', onFiltersChanged);
    $('#sort-select').addEventListener('change', function () { state.sort = this.value; renderModelSelect(); });
    $('#pub-select').addEventListener('change', function () { state.publisher = this.value; renderFilters(); renderModelSelect(); });
    var fo = $('#free-only'), fq = $('#free-quest');
    var syncFree = function () { state.freeOnly = fo.checked; state.freeQuest = fq.checked; $('#free-quest-wrap').hidden = !fo.checked; renderFilters(); renderModelSelect(); };
    fo.addEventListener('change', syncFree); fq.addEventListener('change', syncFree);
    $('#tab-simple').addEventListener('click', function () { setMode('simple'); });
    $('#tab-adv').addEventListener('click', function () { setMode('adv'); });
    document.querySelectorAll('[data-api]').forEach(function (b) {
      b.addEventListener('click', function () {
        state.api = b.dataset.api; document.querySelectorAll('[data-api]').forEach(function (x) { x.classList.toggle('active', x === b); }); renderApi();
      });
    });
    $('#btn-copy').addEventListener('click', function () {
      var t = $('#api-code').textContent;
      (navigator.clipboard ? navigator.clipboard.writeText(t) : Promise.reject()).then(function () { $('#btn-copy').textContent = 'Copied'; setTimeout(function () { $('#btn-copy').textContent = 'Copy'; }, 1200); }, function () {});
    });
    $('#btn-gen').addEventListener('click', generate);
    $('#btn-cancel').addEventListener('click', function () { if (state.busy) state.busy.abort('user'); });
    $('#btn-connect').addEventListener('click', startConnect);
    $('#btn-paste').addEventListener('click', function () { $('#key-form').hidden = false; $('#key-input').focus(); });
    $('#key-cancel').addEventListener('click', function () { $('#key-form').hidden = true; $('#key-input').value = ''; $('#key-err').hidden = true; });
    $('#key-form').addEventListener('submit', function (e) {
      e.preventDefault();
      var k = $('#key-input').value.trim(), err = $('#key-err');
      if (/^pk_/.test(k)) { err.textContent = 'That’s a publishable pk_ key. Generation needs a secret sk_ key.'; err.hidden = false; return; }
      if (!/^sk_[A-Za-z0-9_\-]{8,}$/.test(k)) { err.textContent = 'Keys look like sk_ followed by letters and numbers.'; err.hidden = false; return; }
      $('#key-input').value = ''; err.hidden = true; $('#key-form').hidden = true; setKey(k);
    });
    $('#btn-forget').addEventListener('click', function () { setKey(null); showMsg('Key forgotten.'); });
    var tip = document.querySelector('meta[name="tip-url"]'), tv = tip && tip.content.trim();
    if (tv && /^https:\/\//.test(tv)) { $('#tip-link').href = tv; $('#tip-wrap').hidden = false; }
    window.addEventListener('pagehide', function () { state.results.forEach(function (r) { if (!r.external) URL.revokeObjectURL(r.url); }); state.key = null; });
    setKey(null);
    loadModels();
  }
  // ------------------------------------------------------------------ public API for app.js (never exposes the raw key except to same-page code that needs to call the API)
  window.PS = {
    on: on, emit: emit, esc: esc, fmt: fmt, mb: mb, GEN: GEN, uid: uid,
    getKey: function () { return state.key; }, setKey: setKey, maskedKey: maskedKey, connect: startConnect,
    models: function () { return state.models; }, model: function () { return state.model; }, byId: function (n) { return state.byId[n]; },
    estimate: function (m, v) { try { return estimate(m, v || defaultsFor(m)); } catch (e) { return { total: 0, text: '—', sub: '', rates: [] }; } },
    isClassic: isClassic, isVideo: isVideo, isQuestOk: isQuestOk, canUpload: canUpload, maxRefImages: maxRefImages,
    setForceType: function (t) { state.forceType = t; if (state.models.length) { renderFilters(); renderModelSelect(); } },
    setSort: function (v) { state.sort = v; renderModelSelect(); },
    setFreeOnly: function (on, quest) { state.freeOnly = !!on; state.freeQuest = quest !== false; renderFilters(); renderModelSelect(); },
    selectModel: function (n) { if (state.byId[n]) { var m = state.byId[n]; PS.setForceType(isVideo(m) ? 'video' : 'image'); clearFilters(); selectModel(n); renderModelSelect(); } },
    restore: function (e) {
      var m = state.byId[e.model]; if (!m) return false;
      state.forceType = isVideo(m) ? 'video' : 'image'; clearFilters();
      state.values = {}; Object.keys(e.values || {}).forEach(function (k) { state.values[k] = e.values[k]; });
      if (e.seed && e.lockSeed) { state.values.seed = String(e.seed); setLock(true); }
      selectModel(m.name); renderModelSelect();
      state.addons = (e.addons || []).filter(function (a) { return !!addonText(a); }); renderAddons();
      $('#prompt').value = e.text != null ? e.text : (e.rawPrompt || e.prompt || ''); state.touched = true;
      renderFields(); refresh(); return true;
    },
    loadRefs: function (recs) { recs.slice().reverse().forEach(function (r) { if (r.blob && !state.refs.some(function (x) { return x.id === r.id; })) makeRef(r.blob, r.name, r.id, r.ts, false); }); state.refs.sort(function (a, b) { return b.ts - a.ts; }); renderUploads(); },
    addRefBlob: function (blob, name) { var f; try { f = new File([blob], name || 'image.png', { type: blob.type }); } catch (e) { f = blob; } return addFiles([f]); },
    clearRefs: function () { state.refs.forEach(function (r) { URL.revokeObjectURL(r.url); }); state.refs = []; renderUploads(); refresh(); },
    showMsg: showMsg
  };
  // test hook (no secrets exposed)
  window.__pollenStudio = { count: function () { return state.models.filter(function (m) { return matches(m); }).map(function (m) { return m.name; }); }, estimate: function () { return estimate(state.model, state.values); }, request: function () { var r = buildRequest(); return r.edit ? { edit: true, url: r.url, fields: r.fields, files: r.files.length, urls: r.urls } : r; }, errors: function () { return state.errors; } };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
