/**
 * Trade sounds + the filterable trade log (ROUND322 / roadmap P4-05)
 *
 * Two gaps this closes:
 *
 * 1. SOUNDS. Price alerts had six selectable sounds; TRADE events had exactly
 *    one, shared with them (whatever the price-alert sound happened to be). So a
 *    stop being hit and a position opening sounded identical — the one distinction
 *    a trader actually needs to hear from another room. Four events now get four
 *    distinct, deliberately different sounds:
 *
 *      fill        a rising two-note "done" chime
 *      sl          a falling two-note tone, and LOW
 *      tp          a bright three-note arpeggio going up
 *      margincall  a hard repeating buzz, the loudest thing in the app
 *
 * 2. THE LOG. The existing list is a flat, un-filterable stream of every event.
 *    The moment there is real trading history, the question is "show me my stop
 *    hits", and a flat list cannot answer it. `TradeLog` adds tags + severities
 *    and a pure `filter()` so the panel can filter without a second model.
 *
 * WHY `filter()` IS PURE AND LIVES HERE: the panel runs it on every 1.2s poll,
 * and a filter implemented in the render path cannot be tested without a DOM,
 * cannot be reused by a CSV export, and drifts from what the count chip says.
 *
 * THE SOUNDS ARE SYNTHESIZED. No audio assets are added: the app already ships a
 * WebAudio sound engine for alerts (6 sounds, no files), and a binary asset would
 * be the only new binary in the tree for a 300ms beep.
 *
 * @module trade/trade-sound
 */

/** The four events from the roadmap, plus the generic one for everything else. */
const EVENTS = ['fill', 'sl', 'tp', 'margincall', 'other'];

/**
 * Severity is what the log colours and filters on. It is DERIVED from the event
 * type in one place so a row can never be stored with a severity that disagrees
 * with its tag.
 */
const SEVERITY = {
  fill: 'info', open: 'info', place: 'info', close: 'info', partial: 'info',
  slmod: 'info', tpmod: 'info',
  sl: 'warn', tp: 'ok',
  margincall: 'critical',
};

/** Which sound a trade event plays. `other` keeps the old shared behaviour by
 *  returning null, and the caller falls back to the price-alert sound. */
const SOUND_FOR = {
  fill: 'fill', open: 'fill', place: 'fill',
  sl: 'sl',
  tp: 'tp',
  margincall: 'margincall',
};

/**
 * A trade event reduced to the type the settings and the sound table use.
 * `slmod`/`tpmod` deliberately map to `other`: moving a stop is housekeeping, and
 * a sound for it would train the user to ignore the sound that matters.
 */
function eventOf(type) {
  const t = String(type || '');
  if (t === 'fill' || t === 'open' || t === 'place') return 'fill';
  if (t === 'sl') return 'sl';
  if (t === 'tp') return 'tp';
  if (t === 'margincall' || t === 'stopout' || t === 'margin') return 'margincall';
  return 'other';
}

function severityOf(type) {
  return SEVERITY[String(type || '')] || 'info';
}

/**
 * The four trade sounds, synthesized.
 *
 * Each one is built from the SAME shape: a frequency sweep (or a note sequence)
 * plus an explicit envelope, because a raw `start()`/`stop()` on an oscillator
 * clicks (a hard edge is a broadband transient) and a click every fill is
 * unbearable within an hour.
 *
 * The frequencies are picked to be tellable apart, not to be pretty:
 *   fill  rising  660 -> 880 (up = something started)
 *   sl    falling 520 -> 330 (down = something ended, badly)
 *   tp    rising  660 880 1320 (a major arpeggio, unmistakably "good")
 *   margin 190+200 square, gated — the only one that is unpleasant on purpose
 */
const SOUNDS = {
  fill(c, t) {
    [[660, 0], [880, 0.11]].forEach(([f, off]) => {
      const o = c.createOscillator(), g = c.createGain();
      o.connect(g); g.connect(c.destination);
      o.type = 'sine'; o.frequency.setValueAtTime(f, t + off);
      g.gain.setValueAtTime(0.0001, t + off);
      g.gain.exponentialRampToValueAtTime(0.2, t + off + 0.015);
      g.gain.exponentialRampToValueAtTime(0.0001, t + off + 0.18);
      o.start(t + off); o.stop(t + off + 0.2);
    });
  },
  sl(c, t) {
    [[520, 0], [330, 0.13]].forEach(([f, off]) => {
      const o = c.createOscillator(), g = c.createGain();
      o.connect(g); g.connect(c.destination);
      o.type = 'triangle'; o.frequency.setValueAtTime(f, t + off);
      g.gain.setValueAtTime(0.0001, t + off);
      g.gain.exponentialRampToValueAtTime(0.22, t + off + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, t + off + 0.28);
      o.start(t + off); o.stop(t + off + 0.3);
    });
  },
  tp(c, t) {
    [660, 880, 1320].forEach((f, i) => {
      const off = i * 0.09;
      const o = c.createOscillator(), g = c.createGain();
      o.connect(g); g.connect(c.destination);
      o.type = 'sine'; o.frequency.setValueAtTime(f, t + off);
      g.gain.setValueAtTime(0.0001, t + off);
      g.gain.exponentialRampToValueAtTime(0.18, t + off + 0.012);
      g.gain.exponentialRampToValueAtTime(0.0001, t + off + 0.22);
      o.start(t + off); o.stop(t + off + 0.24);
    });
  },
  margincall(c, t) {
    /* a gated square buzz: two 190 Hz bursts with a 200 Hz detune beat, so it
       reads as machine alarm rather than a note */
    for (let i = 0; i < 3; i++) {
      const off = i * 0.24;
      for (const f of [190, 200]) {
        const o = c.createOscillator(), g = c.createGain();
        o.connect(g); g.connect(c.destination);
        o.type = 'square'; o.frequency.setValueAtTime(f, t + off);
        g.gain.setValueAtTime(0.0001, t + off);
        g.gain.exponentialRampToValueAtTime(0.11, t + off + 0.01);
        g.gain.setValueAtTime(0.11, t + off + 0.15);
        g.gain.exponentialRampToValueAtTime(0.0001, t + off + 0.18);
        o.start(t + off); o.stop(t + off + 0.2);
      }
    }
  },
};

/** Per-sound length in ms — the repeat gap and the test clock both use it. */
const SOUND_LEN = { fill: 340, sl: 460, tp: 360, margincall: 950 };

/**
 * The log model. Rows are `{ id, type, msg, at }` (the shape the existing panel
 * and the existing persisted list already use), plus two DERIVED fields added on
 * read so nothing has to migrate:
 *
 *   tag      the short label the list shows
 *   sev      info | ok | warn | critical
 */
const TradeLog = {
  /** Short label for a row's tag chip. Unknown types say INFO, never blank. */
  tagOf(type) {
    const t = String(type || '');
    const named = {
      open: 'OPEN', place: 'ORDER', fill: 'FILL', slmod: 'SL', tpmod: 'TP',
      partial: 'PARTIAL', close: 'CLOSE', sl: 'SL HIT', tp: 'TP HIT',
      margincall: 'MARGIN',
    };
    return named[t] || 'INFO';
  },

  /** Decorate a stored row for display. Never mutates the input. */
  decorate(row) {
    const r = row || {};
    return {
      id: r.id, msg: r.msg || '', at: Number(r.at) || 0, type: String(r.type || 'info'),
      tag: this.tagOf(r.type), sev: severityOf(r.type),
    };
  },

  /**
   * THE FILTER. `opts` is `{ types: [...] | null, q: string, since: ms | null }`.
   *
   *   types  null/empty  -> every type
   *   q                  -> case-insensitive substring of the message
   *   since              -> only rows at or after this time (0/absent = all)
   *
   * Rows come back newest first (the stored order), never mutated. Pure: the same
   * input always gives the same output, which is what makes the count chip and the
   * list impossible to disagree.
   */
  filter(rows, opts) {
    const o = opts || {};
    const wanted = Array.isArray(o.types) && o.types.length ? new Set(o.types) : null;
    const q = String(o.q || '').trim().toLowerCase();
    const since = Number(o.since) || 0;
    return (rows || [])
      .map((r) => this.decorate(r))
      .filter((r) => (wanted ? wanted.has(r.type) : true))
      .filter((r) => (q ? r.msg.toLowerCase().includes(q) : true))
      .filter((r) => (since > 0 ? r.at >= since : true))
      .sort((a, b) => b.at - a.at);
  },

  /** Every type present in a set of rows, for building the filter chips from the
   *  data the user actually has (an empty chip for an event that never happened is
   *  noise). */
  typesIn(rows) {
    const set = new Set();
    for (const r of rows || []) set.add(String((r && r.type) || 'info'));
    return Array.from(set);
  },
};

export {
  TradeLog, SOUNDS, SOUND_LEN, SOUND_FOR, SEVERITY, EVENTS,
  eventOf, severityOf,
};
