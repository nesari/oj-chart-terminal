/**
 * ROUND343 / roadmap P10-01 — image payloads for drawings.
 *
 * A drawing is stored as plain JSON inside ONE localStorage key (`mt5_drawings`)
 * and snapshotted again for every saved layout, so an embedded image is not
 * "just a field on a drawing": it is permanent storage weight, copied on every
 * layout save.
 *
 * The rules this module enforces, and why:
 *
 *  1. A HARD SIZE LIMIT PER IMAGE. An unbounded data URL is how a layout save
 *     starts throwing QuotaExceededError in the middle of a user's session —
 *     and because the storage seam swallows that error, the layout would simply
 *     stop saving with no message at all. 512 KB of base64 is a third of a
 *     megabyte of actual bytes: enough for a chart screenshot or a logo, small
 *     enough that a dozen of them still fit.
 *
 *  2. A HARD LIMIT FOR ALL IMAGES TOGETHER. Ten separate 400 KB images pass the
 *     per-image check and still blow the same budget, so the aggregate is
 *     bounded independently with the layout copy in mind.
 *
 *  3. REFUSAL IS LOUD AND DESCRIBED. The caller gets a message a dialog can show
 *     ("that image is 3.4 MB; the limit is 512 KB"), because a silently dropped
 *     image looks like a broken drop handler.
 *
 *  4. NOTHING HERE TOUCHES THE DOM. Reading a File needs FileReader, which is a
 *     renderer concern; this module takes an already-encoded data URL and only
 *     validates/measures it, so the policy is unit-testable in Node.
 *
 * @module drawing/images
 */

/* 512 KB of base64 → ~384 KB of bytes. */
export const MAX_IMAGE_CHARS = 512 * 1024;
/* Everything together, across every symbol bucket. */
export const MAX_TOTAL_CHARS = 2 * 1024 * 1024;
/* Formats a browser can actually paint into a canvas. */
const OK_MIME = /^image\/(png|jpeg|jpg|gif|webp|bmp)$/i;

const DATA_URL = /^data:([a-z0-9.+/-]+);base64,([A-Za-z0-9+/=\s]+)$/i;

/** human size for an error message */
export function fmtSize(chars) {
  const bytes = Math.round((chars || 0) * 0.75);
  if (bytes >= 1024 * 1024) return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
  if (bytes >= 1024) {
    /* 1 decimal: "384.0 KB" vs "384.1 KB" keeps a refusal from reading as if the
       image were exactly at the limit it was refused for. */
    return (bytes / 1024).toFixed(1) + ' KB';
  }
  return bytes + ' B';
}

/**
 * Validate one data URL.
 * @returns {{ok: true, mime: string, chars: number, bytes: number}
 *          |{ok: false, reason: string}}
 */
export function inspect(dataUrl) {
  if (typeof dataUrl !== 'string' || !dataUrl) {
    return { ok: false, reason: 'no image data' };
  }
  const m = DATA_URL.exec(dataUrl.trim());
  if (!m) {
    return { ok: false, reason: 'not a base64 data URL (only inline images are supported)' };
  }
  const mime = m[1].toLowerCase();
  if (!OK_MIME.test(mime)) {
    return { ok: false, reason: 'unsupported image type: ' + mime };
  }
  const chars = dataUrl.length;
  if (chars > MAX_IMAGE_CHARS) {
    /* report the EXCESS too: a refusal that quotes two identical rounded sizes
       ("384.0 KB; the limit is 384.0 KB") reads like a bug, not a rule. */
    const over = fmtSize(chars - MAX_IMAGE_CHARS);
    return {
      ok: false,
      reason: 'that image is ' + fmtSize(chars) + ', ' + over +
        ' over the ' + fmtSize(MAX_IMAGE_CHARS) + ' limit',
    };
  }
  return { ok: true, mime, chars, bytes: Math.round(chars * 0.75) };
}

/**
 * Total characters spent on images across every drawing in the store.
 * `buckets` is `Drawings.data` ({ symbol: { next, items[] } }).
 */
export function totalChars(buckets) {
  let n = 0;
  if (!buckets || typeof buckets !== 'object') return 0;
  for (const sym of Object.keys(buckets)) {
    const items = (buckets[sym] && buckets[sym].items) || [];
    for (const d of items) {
      const src = d && d.opts && d.opts.image;
      if (typeof src === 'string') n += src.length;
    }
  }
  return n;
}

/**
 * Would adding `dataUrl` keep the whole store inside its budget?
 * `buckets` may be the store WITH or WITHOUT the new image; the caller passes
 * the store as it is now and we add the new length ourselves.
 */
export function fitsStore(buckets, dataUrl) {
  const add = typeof dataUrl === 'string' ? dataUrl.length : 0;
  const have = totalChars(buckets);
  if (have + add > MAX_TOTAL_CHARS) {
    return {
      ok: false,
      reason: 'images already use ' + fmtSize(have) + ' of the ' + fmtSize(MAX_TOTAL_CHARS) +
        ' the layout can hold',
    };
  }
  return { ok: true, used: have + add, budget: MAX_TOTAL_CHARS };
}

/**
 * The one call the drop handler makes: validate the payload, then the budget.
 * @returns {{ok: true, mime, chars} | {ok: false, reason}}
 */
export function accept(dataUrl, buckets) {
  const one = inspect(dataUrl);
  if (!one.ok) return one;
  const all = fitsStore(buckets, dataUrl);
  if (!all.ok) return all;
  return { ok: true, mime: one.mime, chars: one.chars };
}

/** Defaults for a freshly dropped image drawing. */
export function defaultImageOpts() {
  return {
    image: '',
    imageName: '',
    /* height in PRICE-pane pixels; width follows the aspect ratio the browser
       reports once the image loads, so a tall screenshot is not stretched. */
    imageH: 120,
    imageW: 0,
    keepAspect: true,
    opacityVal: 1,
    color: '#2962ff',
    width: 1,
    style: 'solid',
  };
}

export const Images = {
  MAX_IMAGE_CHARS,
  MAX_TOTAL_CHARS,
  fmtSize,
  inspect,
  totalChars,
  fitsStore,
  accept,
  defaultImageOpts,
};

export default Images;
