// Domain logic: pure functions only (no DOM, no network, no React). Unit-tested in tests/logic.test.mjs.
// Plain script (no imports): build.js concatenates the source files, and the tests load this file whole.
// Schema reference: claude/schema-draft-v1.md (Part A storage, Part B import format, Part C app behavior).

const ID_CHARS = 'abcdefghijklmnopqrstuvwxyz0123456789';
function randChars(n) {
  const bytes = new Uint8Array(n);
  (globalThis.crypto || {}).getRandomValues ? globalThis.crypto.getRandomValues(bytes) : bytes.forEach((_, i) => { bytes[i] = Math.floor(Math.random() * 256); });
  let s = ''; for (let i = 0; i < n; i++) s += ID_CHARS[bytes[i] % ID_CHARS.length];
  return s;
}
function newId(prefix) { return prefix + randChars(12); }          // p_ i_ g_ c_  (ph_ photos use newPhotoId)
function newPhotoId() { return 'ph_' + randChars(12); }
function newTypeId() { return 't_' + randChars(8); }
function shortId() { return randChars(8); }                         // ids of items inside a document
function nowIso() { return new Date().toISOString(); }

// ── Fuzzy dates: { value, precision: time|day|month|year|unknown, text } ──
const PRECISIONS = ['time', 'day', 'month', 'year', 'unknown'];
function fuzzy(value, precision, text) {
  const d = { precision: PRECISIONS.includes(precision) ? precision : 'unknown' };
  if (d.precision !== 'unknown' && value) d.value = String(value);
  if (text) d.text = String(text);
  return d;
}
function todayFuzzy(now = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return { value: `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}`, precision: 'day' };
}
// What she types into a date box: "2024-03-15", "2024-03", "2024", or any words ("last summer") → a fuzzy date.
function parseFuzzyText(str) {
  const t = String(str || '').trim();
  if (!t) return undefined;
  if (/^\d{4}-\d{2}-\d{2}$/.test(t)) return { value: t, precision: 'day' };
  if (/^\d{4}-\d{2}$/.test(t)) return { value: t, precision: 'month' };
  if (/^\d{4}$/.test(t)) return { value: t, precision: 'year' };
  return { precision: 'unknown', text: t };
}
function fuzzyToText(d) { return !d ? '' : (d.value && d.precision !== 'unknown' ? d.value : (d.text || '')); }
// Start of the period, in ms (local time for day/month/year, exact for time). null when unknown.
function fuzzyStart(d) {
  if (!d || !d.value || d.precision === 'unknown') return null;
  const v = String(d.value);
  let m;
  if (d.precision === 'time') { const t = Date.parse(v); return isNaN(t) ? null : t; }
  if (d.precision === 'day' && (m = v.match(/^(\d{4})-(\d{2})-(\d{2})/))) return new Date(+m[1], +m[2] - 1, +m[3]).getTime();
  if (d.precision === 'month' && (m = v.match(/^(\d{4})-(\d{2})/))) return new Date(+m[1], +m[2] - 1, 1).getTime();
  if (d.precision === 'year' && (m = v.match(/^(\d{4})/))) return new Date(+m[1], 0, 1).getTime();
  return null;
}
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
function fmtFuzzy(d) {
  if (!d) return '';
  const v = d.value ? String(d.value) : '';
  let m, out = '';
  if ((d.precision === 'day' || d.precision === 'time') && (m = v.match(/^(\d{4})-(\d{2})-(\d{2})/))) out = `${MONTHS[+m[2] - 1]} ${+m[3]}, ${m[1]}`;
  else if (d.precision === 'month' && (m = v.match(/^(\d{4})-(\d{2})/))) out = `${MONTHS[+m[2] - 1]} ${m[1]}`;
  else if (d.precision === 'year' && (m = v.match(/^(\d{4})/))) out = m[1];
  return out || d.text || '';
}
// "3 weeks ago", "2 years ago". Uses the start of the period.
function agoText(ms, now = Date.now()) {
  if (ms == null) return '';
  const days = Math.floor((now - ms) / 86400000);
  if (days < 0) return 'upcoming';
  if (days === 0) return 'today';
  if (days === 1) return 'yesterday';
  if (days < 14) return days + ' days ago';
  if (days < 60) return Math.floor(days / 7) + ' weeks ago';
  if (days < 700) return Math.floor(days / 30.4) + ' months ago';
  return Math.floor(days / 365) + ' years ago';
}

// ── Names ──
function displayName(p) {
  if (!p) return '';
  const n = p.name || {};
  const full = n.full || [n.first, n.last].filter(Boolean).join(' ');
  return full || n.nickname || p.headline || (p.nameUnknown ? 'Name unknown' : 'Unnamed');
}
function hasName(p) { const n = (p && p.name) || {}; return !!(n.full || n.first || n.last || n.nickname); }
function fullName(p) { const n = (p && p.name) || {}; return n.full || [n.first, n.last].filter(Boolean).join(' ') || n.nickname || ''; }
function initials(p) {
  const s = fullName(p) || (p && p.headline) || '?';
  return s.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join('') || '?';
}
function normName(s) { return String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim(); }
function normHandle(s) { return String(s || '').toLowerCase().replace(/^@+/, '').replace(/^https?:\/\/(www\.)?[^/]+\//, '').replace(/\/+$/, '').trim(); }

// ── Search text (derived; excludes group names on purpose) ──
function personSearchText(p) {
  const out = [];
  const n = p.name || {};
  out.push(n.full, n.first, n.last, n.nickname, p.headline);
  const w = p.work || {}; out.push(w.profession, w.title, w.company);
  (p.projects || []).forEach((x) => out.push(x.title, x.role, x.note));
  const h = p.howMet || {}; out.push(h.where, h.how, h.when && fmtFuzzy(h.when), h.introducedBy && h.introducedBy.name);
  (p.connections || []).forEach((x) => out.push(x.name, x.relationship));
  (p.interests || []).forEach((x) => out.push(x));
  (p.workingOn || []).forEach((x) => out.push(x.text));
  (p.memorableConversations || []).forEach((x) => out.push(x.text));
  (p.memorableThings || []).forEach((x) => out.push(x.text));
  (p.memoryCues || []).forEach((x) => out.push(x.text));
  (p.tags || []).forEach((x) => out.push(x));
  ((p.contact || {}).handles || []).forEach((x) => out.push(x.handle));
  out.push(p.notes);
  return normName(out.filter(Boolean).join(' ')).slice(0, 12000);
}
// Rebuild derived fields. Call before every save of a person.
function finishPerson(p) {
  const q = { ...p, updatedAt: nowIso() };
  if (!q.createdAt) q.createdAt = q.updatedAt;
  q.search_text = personSearchText(q);
  return q;
}
function newPerson(init = {}) { return finishPerson({ id: newId('p_'), ...init }); }

// ── Search: every word must match (name hits rank first) ──
function searchPeople(people, groups, query) {
  const words = normName(query).split(' ').filter(Boolean);
  const list = Object.values(people || {}).filter((p) => !p.mergedInto);
  if (!words.length) return list;
  const gname = (p) => (p.groupIds || []).map((g) => groups && groups[g] ? normName(groups[g].name + ' ' + (groups[g].aliases || []).join(' ')) : '').join(' ');
  const scored = [];
  for (const p of list) {
    const text = (p.search_text || personSearchText(p)) + ' ' + gname(p);
    if (!words.every((w) => text.includes(w))) continue;
    const nm = normName(fullName(p) + ' ' + ((p.name || {}).nickname || ''));
    let score = 0;
    for (const w of words) score += nm.split(' ').some((t) => t.startsWith(w)) ? 3 : nm.includes(w) ? 2 : 1;
    scored.push({ p, score });
  }
  return scored.sort((a, b) => b.score - a.score || displayName(a.p).localeCompare(displayName(b.p))).map((x) => x.p);
}

// ── Interaction types (settings.interactionTypes; defaults used if settings haven't synced) ──
const DEFAULT_INTERACTION_TYPES = [
  { id: 'in_person', label: 'In-person conversation', defaultInitiator: 'mutual', defaultTwoWay: true, passive: false },
  { id: 'worked_together', label: 'Worked together', defaultInitiator: 'mutual', defaultTwoWay: true, passive: false },
  { id: 'phone_call', label: 'Phone call', defaultInitiator: 'me', defaultTwoWay: true, passive: false },
  { id: 'video_call', label: 'Video call', defaultInitiator: 'me', defaultTwoWay: true, passive: false },
  { id: 'text', label: 'Text', defaultInitiator: 'me', defaultTwoWay: false, passive: false },
  { id: 'instagram_dm', label: 'Instagram DM', defaultInitiator: 'me', defaultTwoWay: false, passive: false },
  { id: 'email', label: 'Email', defaultInitiator: 'me', defaultTwoWay: false, passive: false },
  { id: 'other', label: 'Other', defaultInitiator: 'me', defaultTwoWay: false, passive: false },
  { id: 'liked_post', label: 'Liked a post', defaultInitiator: 'me', defaultTwoWay: false, passive: true },
  { id: 'followed', label: 'Followed', defaultInitiator: 'me', defaultTwoWay: false, passive: true },
  { id: 'viewed_story', label: 'Viewed a story', defaultInitiator: 'me', defaultTwoWay: false, passive: true },
  { id: 'commented', label: 'Commented', defaultInitiator: 'me', defaultTwoWay: false, passive: true },
].map((t, i) => ({ ...t, builtIn: true, hidden: false, order: i + 1 }));

// Settings types first (they carry her edits), then any built-in the settings document lacks.
function allTypes(settings) {
  const mine = (settings && settings.interactionTypes) || [];
  const ids = new Set(mine.map((t) => t.id));
  return [...mine, ...DEFAULT_INTERACTION_TYPES.filter((t) => !ids.has(t.id))].sort((a, b) => (a.order || 999) - (b.order || 999));
}
function typeById(settings, id) {
  return allTypes(settings).find((t) => t.id === id) || { id: id || 'other', label: 'Other', passive: false, defaultInitiator: 'me', defaultTwoWay: false };
}
function typeLabel(settings, it) {
  const t = typeById(settings, it.typeId);
  return it.typeId === 'other' && it.otherLabel ? it.otherLabel : t.label;
}

// ── Last contact: computed, never stored ──
function interactionsOf(personId, interactions) {
  return Object.values(interactions || {}).filter((i) => i && i.personId === personId);
}
function lastContact(list, settings) {
  const best = { outreach: null, twoWay: null, passive: null };
  const better = (cur, it) => { const t = fuzzyStart(it.when); return t == null ? cur : (!cur || t > cur.ms ? { ms: t, when: it.when, id: it.id } : cur); };
  for (const it of list) {
    if (typeById(settings, it.typeId).passive) { best.passive = better(best.passive, it); continue; }
    if (it.initiator === 'me') best.outreach = better(best.outreach, it);
    if (it.twoWay === true) best.twoWay = better(best.twoWay, it);
  }
  return best;
}
// Latest of the two non-passive dates, used for "longest since contact" sorting.
function lastAnyContactMs(list, settings) {
  const c = lastContact(list, settings);
  return Math.max(c.outreach ? c.outreach.ms : -Infinity, c.twoWay ? c.twoWay.ms : -Infinity);
}
function sortInteractions(list) {
  return [...list].sort((a, b) => (fuzzyStart(b.when) ?? -Infinity) - (fuzzyStart(a.when) ?? -Infinity) || String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
}

// ── Photos on a person ──
function primaryPhoto(p) {
  const ph = (p && p.photos) || [];
  return ph.find((x) => x.isPrimary) || ph[0] || null;
}
function setPrimaryPhoto(photos, id) { return (photos || []).map((x) => ({ ...x, isPrimary: x.id === id })); }

// ── Flashcards: generated from profiles, never stored. Only review state is stored (collection `reviews`). ──
const CARD_LABELS = { briefing: 'Before you see them', face_to_name: 'Who is this?', face_to_work: 'What do they do?', face_to_how_met: 'How did you meet?', name_to_face: 'Picture this person', thing_to_person: 'Whose is this?' };
// extra=false: one face card per person (its back holds name, job, how you met) plus memorable things.
// extra=true: also separate cards for job, how you met, and name-to-face.
function cardsForPerson(p, extra = true, ctx = null) {
  if (!p || p.mergedInto) return [];
  const out = [];
  const photo = primaryPhoto(p);
  const w = p.work || {}, h = p.howMet || {};
  const add = (type, thing) => out.push({ id: thing ? `${p.id}:thing:${thing.id}` : `${p.id}:${type}`, personId: p.id, type, thingId: thing ? thing.id : undefined });
  if (photo && hasName(p)) { add('face_to_name'); if (extra) add('name_to_face'); }
  if (extra && photo && (w.profession || w.company || p.headline)) add('face_to_work');
  if (extra && photo && (h.how || h.where)) add('face_to_how_met');
  // "Before you see them": only when interactions were passed in and there is something to recall
  if (ctx && photo && hasName(p) && briefHasContent(personBrief(p, ctx.byPerson[p.id] || [], ctx.settings))) add('briefing');
  if (hasName(p)) (p.memorableThings || []).forEach((t) => { if (t && t.id && t.text) add('thing_to_person', t); });
  return out;
}
function allCards(people, extra = true, data = null) {
  let ctx = null;
  if (data && data.interactions) { const byPerson = {}; for (const it of Object.values(data.interactions)) if (it && it.personId) (byPerson[it.personId] || (byPerson[it.personId] = [])).push(it); ctx = { byPerson, settings: data.settings }; }
  return Object.values(people || {}).flatMap((p) => cardsForPerson(p, extra, ctx));
}

// What to know before seeing someone again, built from what is saved. Nothing is stored.
function personBrief(p, its, settings, now = Date.now()) {
  const real = sortInteractions((its || []).filter((i) => !typeById(settings, i.typeId).passive));
  const l = real[0] || null;
  const when = (x) => (x && x.when && fmtFuzzy(x.when)) || '';
  const h = p.howMet || {};
  return {
    last: l ? { typeLabel: typeLabel(settings, l), when: when(l), ms: fuzzyStart(l.when), note: l.note || '', private: !!l.private } : null,
    stay: !!p.stayConnected,
    workingOn: (p.workingOn || []).filter((x) => x && x.text).map((x) => ({ text: x.text, when: when(x), private: !!x.private })),
    ideas: (p.reconnectIdeas || []).filter((r) => r && r.text && (r.status || 'open') === 'open').map((r) => ({ text: r.text, around: r.relevantAround && fmtFuzzy(r.relevantAround) || '' })),
    conversations: (p.memorableConversations || []).filter((x) => x && x.text).slice(-2).reverse().map((x) => ({ text: x.text, when: when(x), private: !!x.private })),
    howMet: [h.how, h.where].filter(Boolean).join(' · ') + (h.when && fmtFuzzy(h.when) ? ' · ' + fmtFuzzy(h.when) : ''),
    cues: (p.memoryCues || []).filter((c) => c && c.text).slice(0, 3).map((c) => c.text),
  };
}
function briefHasContent(b) { return !!(b.last || b.workingOn.length || b.ideas.length || b.conversations.length); }

// Fixed ladder for phase 1 (real spaced repetition can replace this later; the stored fields leave room).
const REVIEW_LADDER = [1, 3, 7, 14, 30, 60, 120];
function nextReview(prev, result, now = Date.now()) {
  const cur = prev || { intervalDays: 0, reps: 0, lapses: 0, ease: 2.3 };
  let interval, lapses = cur.lapses || 0;
  if (result === 'forgot') { interval = 1; lapses++; }
  else if (result === 'struggled') { interval = Math.max(1, REVIEW_LADDER.filter((d) => d <= (cur.intervalDays || 1)).pop() || 1); }
  else { interval = REVIEW_LADDER.find((d) => d > (cur.intervalDays || 0)) || REVIEW_LADDER[REVIEW_LADDER.length - 1]; }
  return {
    ...(prev || {}), intervalDays: interval, ease: cur.ease || 2.3, reps: (cur.reps || 0) + 1, lapses,
    due: new Date(now + interval * 86400000).toISOString(), lastReviewed: new Date(now).toISOString(), lastResult: result,
  };
}
// Due cards first (most overdue first), then never-seen cards; capped at `limit`. `only` restricts to some people.
function dueCards(people, reviews, now = Date.now(), limit = 15, only = null) {
  const cards = allCards(people).filter((c) => !only || only.has(c.personId));
  const due = [], fresh = [];
  for (const c of cards) {
    const r = reviews && reviews[c.id];
    if (!r) fresh.push(c);
    else if (Date.parse(r.due) <= now) due.push({ c, t: Date.parse(r.due) });
  }
  due.sort((a, b) => a.t - b.t);
  const shuffled = fresh.map((c) => [Math.random(), c]).sort((a, b) => a[0] - b[0]).map((x) => x[1]);
  return { cards: [...due.map((x) => x.c), ...shuffled].slice(0, limit), dueCount: due.length, newCount: fresh.length, total: cards.length };
}
function reviewDoc(card, state) { return { personId: card.personId, cardType: card.type, thingId: card.thingId || '', ...state }; }

// ═══ IMPORT (Part B format → review plan → saved documents) ═══

// Copying from a rendered chat can add backslashes, HTML entities and code fences. Undo all of that.
function cleanImportText(text) {
  let s = String(text == null ? '' : text);
  s = s.replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16))).replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n))
    .replace(/&nbsp;/g, ' ').replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>');
  s = s.replace(/\\([\[\]_*#`~])/g, '$1');
  s = s.replace(/[“”]/g, '"').replace(/ /g, ' ');
  const fence = s.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) s = fence[1];
  const a = s.indexOf('{'), b = s.lastIndexOf('}');
  if (a >= 0 && b > a) s = s.slice(a, b + 1);
  return s.trim();
}
const PLACEHOLDER_RE = /^\s*(unknown|n\/?a|none|null|undefined|tbd|not (stated|known|specified|provided)|-+|\?+|new baby|unnamed)\s*$/i;
function isPlaceholder(v) { return typeof v === 'string' && (PLACEHOLDER_RE.test(v) || !v.trim()); }

// Remove empty values and placeholder strings, deeply. `keep` lists keys where "unknown" is a valid value.
function scrub(v, key, warn, path = '') {
  const KEEP = new Set(['initiator', 'precision']);
  if (typeof v === 'string') {
    const s = v.trim();
    if (!s) return undefined;
    if (!KEEP.has(key) && PLACEHOLDER_RE.test(s)) { warn && warn(`Ignored placeholder text "${s}" in ${path || key}`); return undefined; }
    return s.slice(0, 10000);
  }
  if (Array.isArray(v)) { const a = v.map((x, i) => scrub(x, key, warn, `${path}[${i}]`)).filter((x) => x !== undefined); return a.length ? a : undefined; }
  if (v && typeof v === 'object') {
    const o = {};
    for (const k of Object.keys(v)) { const r = scrub(v[k], k, warn, path ? `${path}.${k}` : k); if (r !== undefined) o[k] = r; }
    return Object.keys(o).length ? o : undefined;
  }
  if (typeof v === 'boolean' || typeof v === 'number') return v;
  return undefined;
}
function cleanFuzzy(d, warn, path) {
  if (!d || typeof d !== 'object') return undefined;
  let precision = PRECISIONS.includes(d.precision) ? d.precision : (d.value ? 'unknown' : 'unknown');
  let value = d.value != null ? String(d.value).trim() : '';
  if (isPlaceholder(value)) value = '';
  const ok = { time: /^\d{4}-\d{2}-\d{2}T/, day: /^\d{4}-\d{2}-\d{2}$/, month: /^\d{4}-\d{2}$/, year: /^\d{4}$/ };
  if (precision !== 'unknown' && !(ok[precision] && ok[precision].test(value))) {
    if (value) warn && warn(`Date "${value}" doesn't match precision "${precision}" (${path}); kept as text`);
    const text = d.text || value; value = ''; precision = 'unknown'; d = { ...d, text };
  }
  if (precision === 'unknown') value = '';
  const out = { precision };
  if (value) out.value = value;
  const text = typeof d.text === 'string' && !isPlaceholder(d.text) ? d.text.trim() : '';
  if (text) out.text = text;
  return out.value || out.text ? out : undefined;
}
const IMPORT_PERSON_FIELDS = ['name', 'address', 'headline', 'work', 'projects', 'howMet', 'connections', 'links', 'contact', 'interests', 'workingOn',
  'memorableConversations', 'memorableThings', 'memoryCues', 'tags', 'groups', 'stayConnected', 'reconnectIdeas', 'notes'];

// A photo that came with an import (from an assistant): { data: base64 JPEG/PNG, caption? }. Checked here, shrunk and stored only when approved.
const IMPORT_PHOTO_MAX_CHARS = 80000;
function cleanImportPhoto(v, warn = () => {}, path = 'photo') {
  if (!v || typeof v !== 'object') return undefined;
  const source = typeof v.source === 'string' && /^https:\/\//.test(v.source) ? v.source.slice(0, 2000) : '';
  if (typeof v.inbox === 'string' && /^in_[a-f0-9]{24}$/.test(v.inbox)) {   // a bigger photo waiting on the server
    const c = typeof v.caption === 'string' && !isPlaceholder(v.caption) ? v.caption.trim().slice(0, 200) : '';
    return { inbox: v.inbox, ...(c ? { caption: c } : {}), ...(source ? { source } : {}) };
  }
  if (typeof v.data !== 'string') return undefined;
  const data = v.data.replace(/^data:image\/[a-z+.-]+;base64,/i, '').replace(/\s+/g, '');
  if (!data) return undefined;
  if (data.length > IMPORT_PHOTO_MAX_CHARS) { warn(`${path}: photo is too large and was left out`); return undefined; }
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(data) || data.length % 4 === 1) { warn(`${path}: photo isn't valid base64 and was left out`); return undefined; }
  const mime = data.startsWith('/9j/') ? 'image/jpeg' : data.startsWith('iVBORw0KGgo') ? 'image/png' : '';
  if (!mime) { warn(`${path}: photo isn't a JPEG or PNG and was left out`); return undefined; }
  const caption = typeof v.caption === 'string' && !isPlaceholder(v.caption) ? v.caption.trim().slice(0, 200) : '';
  return { data, mime, ...(caption ? { caption } : {}), ...(source ? { source } : {}) };
}
// Will this entry's photo be saved? Not if she skipped the entry or unticked the photo; for an existing person only when they
// have no photo yet or she chose to replace the main one.
function photoWillApply(entry, dec, people) {
  if (!entry || !entry.photo || !dec || dec.mode === 'skip') return false;
  if (dec.dropItems && dec.dropItems['photo:0']) return false;
  if (dec.mode !== 'update') return true;
  const base = people && people[dec.personId];
  if (!base) return false;
  return !(base.photos || []).length || !!(dec.replace && dec.replace.photo);
}
// The square cut from a w×h picture: centred on (x, y) as fractions of the picture, zoom 1 = the largest square that fits.
function cropSquare(w, h, c = {}) {
  const size = Math.max(1, Math.round(Math.min(w, h) / Math.min(5, Math.max(1, c.zoom || 1))));
  const at = (frac, len) => Math.round(Math.min(len - size, Math.max(0, frac * len - size / 2)));
  return { sx: at(c.x === undefined ? 0.5 : c.x, w), sy: at(c.y === undefined ? 0.4 : c.y, h), size };
}
function importPhotoBlob(photo) {
  const bin = atob(photo.data); const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type: photo.mime || 'image/jpeg' });
}

function parseImport(text) {
  const cleaned = cleanImportText(text);
  if (!cleaned) return { ok: false, error: 'Nothing to import — paste the JSON from ChatGPT.' };
  let data;
  try { data = JSON.parse(cleaned); }
  catch (e) { return { ok: false, error: "This isn't valid JSON yet. In ChatGPT, use the code block's copy button and paste again. (" + e.message + ')' }; }
  if (!data || typeof data !== 'object' || data.schema !== 'relationship-app-import') return { ok: false, error: 'This JSON is not in the relationship-app-import format.' };
  if (!Array.isArray(data.people) && !Array.isArray(data.skipped)) return { ok: false, error: 'No "people" or "skipped" list found.' };
  return { ok: true, data };
}

// Turn the raw import into plain entries the review screen can show. Nothing is saved here.
function normalizeImport(data, warn = () => {}) {
  const entries = (data.people || []).slice(0, 200).map((raw, idx) => {
    const f = raw.fields || {};
    const fields = {};
    for (const k of IMPORT_PERSON_FIELDS) {
      if (f[k] === undefined) continue;
      const v = scrub(f[k], k, warn, `${(raw.ref || '#' + (idx + 1))}.${k}`);
      if (v !== undefined) fields[k] = v;
    }
    if (fields.stayConnected !== undefined && fields.stayConnected !== true) delete fields.stayConnected;
    // Dates inside fields
    if (fields.howMet && f.howMet && f.howMet.when) { const w = cleanFuzzy(f.howMet.when, warn, 'howMet.when'); if (w) fields.howMet.when = w; else delete fields.howMet.when; }
    for (const list of ['workingOn', 'memorableConversations']) {
      if (!fields[list]) continue;
      fields[list] = fields[list].map((it, i) => {
        const src = (f[list] || [])[i] || {};
        const out = { ...it }; const w = cleanFuzzy(src.when, warn, `${list}.when`);
        if (w) out.when = w; else delete out.when;
        if (src.private === true) out.private = true; else delete out.private;
        return out;
      }).filter((it) => it.text);
      if (!fields[list].length) delete fields[list];
    }
    if (fields.memorableThings) {
      const KINDS = ['joke', 'performance', 'work', 'other'];
      fields.memorableThings = fields.memorableThings.map((it, i) => {
        const src = (f.memorableThings || [])[i] || {};
        return { ...it, kind: KINDS.includes(it.kind) ? it.kind : 'other', ...(src.private === true ? { private: true } : {}) };
      }).filter((it) => it.text);
      if (!fields.memorableThings.length) delete fields.memorableThings;
    }
    if (fields.memoryCues) {
      fields.memoryCues = fields.memoryCues.map((it) => ({ text: it.text, kind: it.kind === 'visual' ? 'visual' : 'other' })).filter((it) => it.text);
      if (!fields.memoryCues.length) delete fields.memoryCues;
    }
    if (fields.reconnectIdeas) {
      fields.reconnectIdeas = fields.reconnectIdeas.map((it, i) => {
        const w = cleanFuzzy(((f.reconnectIdeas || [])[i] || {}).relevantAround, warn, 'reconnectIdeas.relevantAround');
        return { text: it.text, ...(w ? { relevantAround: w } : {}) };
      }).filter((it) => it.text);
      if (!fields.reconnectIdeas.length) delete fields.reconnectIdeas;
    }
    for (const l of ['interests', 'tags', 'groups']) if (fields[l]) fields[l] = [].concat(fields[l]).map(String).filter((x) => !isPlaceholder(x));
    // Interactions: only what actually happened. Dates cleaned; private flag kept.
    const interactions = (raw.interactions || []).map((it) => {
      const w = cleanFuzzy(it.when, warn, 'interaction.when');
      const note = typeof it.note === 'string' && !isPlaceholder(it.note) ? it.note.trim() : '';
      return {
        type: typeof it.type === 'string' ? it.type : 'other', otherLabel: typeof it.otherLabel === 'string' && !isPlaceholder(it.otherLabel) ? it.otherLabel.trim() : '',
        initiator: ['me', 'them', 'mutual', 'unknown'].includes(it.initiator) ? it.initiator : 'unknown', twoWay: it.twoWay === true,
        when: w || { precision: 'unknown' }, note, private: it.private === true,
        source: it.source && typeof it.source === 'object' ? scrub(it.source, 'source') : undefined,
      };
    }).filter((it) => it.note || it.when.value || it.when.text);
    const m = raw.match || {};
    return {
      ref: raw.ref || 'tmp-' + (idx + 1), action: ['create', 'update', 'unsure'].includes(raw.action) ? raw.action : 'create',
      match: {
        existingId: typeof m.existingId === 'string' && /^p_/.test(m.existingId) ? m.existingId : '', names: [].concat(m.names || []).map(String).filter((x) => !isPlaceholder(x)),
        handles: [].concat(m.handles || []).map(String).filter((x) => !isPlaceholder(x)), company: isPlaceholder(m.company) ? '' : (m.company || ''), hint: isPlaceholder(m.hint) ? '' : (m.hint || ''),
      },
      fields, interactions,
      ...(() => { const ph = cleanImportPhoto(f.photo, warn, `${raw.ref || '#' + (idx + 1)}.photo`); return ph ? { photo: ph } : {}; })(),
      uncertain: (raw.uncertain || []).filter((u) => u && u.note).map((u) => ({ field: String(u.field || ''), note: String(u.note) })),
      source: raw.source && typeof raw.source === 'object' ? scrub(raw.source, 'source') : undefined,
    };
  });
  const skipped = (data.skipped || []).filter((s) => s && s.name && !isPlaceholder(s.name)).map((s) => ({ name: String(s.name), reason: String(s.reason || '') }));
  const groups = (data.groups || []).filter((g) => g && g.name && !isPlaceholder(g.name)).map((g) => ({
    name: String(g.name).trim(), type: ['class', 'project', 'venue', 'event', 'company', 'other'].includes(g.type) ? g.type : undefined,
    aliases: [].concat(g.aliases || []).map(String), notes: g.notes && !isPlaceholder(g.notes) ? String(g.notes) : '', recurring: g.recurring && !isPlaceholder(g.recurring) ? String(g.recurring) : '',
  }));
  return { sourceLabel: typeof data.sourceLabel === 'string' ? data.sourceLabel : 'Import', entries, skipped, groups };
}

// Possible matches for an import entry among existing people: [{ person, score, why }], best first.
function matchCandidates(entry, people) {
  const list = Object.values(people || {}).filter((p) => !p.mergedInto);
  const out = [];
  const names = new Set(entry.match.names.map(normName).filter(Boolean));
  const fn = normName([(entry.fields.name || {}).first, (entry.fields.name || {}).last].filter(Boolean).join(' '));
  if (fn) names.add(fn);
  const handles = new Set(entry.match.handles.map(normHandle).filter(Boolean));
  for (const p of list) {
    let score = 0; const why = [];
    if (entry.match.existingId && entry.match.existingId === p.id) { score += 100; why.push('matched by id'); }
    const ph = new Set([...((p.contact || {}).handles || []).map((h) => normHandle(h.handle)), ...(p.links || []).map((l) => normHandle(l.url))].filter(Boolean));
    for (const h of handles) if (ph.has(h)) { score += 50; why.push('same handle @' + h); }
    const pn = normName(fullName(p)); const nick = normName((p.name || {}).nickname);
    for (const n of names) {
      if (n && (n === pn || n === nick)) { score += n.includes(' ') ? 30 : 8; why.push('same name'); break; }
      if (n && !n.includes(' ') && pn.split(' ')[0] === n) { score += 5; why.push('same first name'); break; }
    }
    if (score >= 5) out.push({ person: p, score, why: [...new Set(why)].join(', ') });
  }
  return out.sort((a, b) => b.score - a.score).slice(0, 5);
}
// A sensible default for each entry: update when sure, create when no candidate, ask when unsure.
function defaultDecision(entry, candidates) {
  const top = candidates[0];
  if (entry.action === 'update' && entry.match.existingId && top && top.person.id === entry.match.existingId) return { mode: 'update', personId: top.person.id };
  if (top && top.score >= 50) return { mode: 'update', personId: top.person.id };
  if (top && top.score >= 8) return { mode: 'ask', personId: top.person.id };   // same name: she decides
  return { mode: 'create' };
}

function normText(s) { return normName(s); }
function findGroup(groups, name) {
  const n = normName(name);
  return Object.values(groups || {}).find((g) => !g.mergedInto && (normName(g.name) === n || (g.aliases || []).some((a) => normName(a) === n))) || null;
}

// Apply the reviewed plan to the current data. Pure: returns new/changed documents plus the changeset.
//   decisions[ref] = { mode: 'create'|'update'|'skip', personId?, replace?: {path:true}, dropItems?: { 'list:index': true } }
//   addAnyway = names from `skipped` she chose to add
// Returns { people:{id:doc}, interactions:{...}, groups:{...}, settings|null, changeset, counts }
function applyImport(plan, decisions, ctx, opts = {}) {
  const now = nowIso();
  const csId = newId('c_');
  const src = (extra) => ({ kind: 'chatgpt_import', changesetId: csId, ...(extra || {}) });
  const out = { people: {}, interactions: {}, groups: {}, settings: null, changeset: null, counts: { created: 0, updated: 0, skipped: 0 } };
  const changes = [];
  const people = { ...ctx.people };
  const groups = { ...ctx.groups };
  let settings = ctx.settings || {};
  const typeIds = new Set(allTypes(settings).map((t) => t.id));

  function resolveGroup(name) {
    let g = findGroup(groups, name);
    if (g) return g.id;
    const meta = (plan.groups || []).find((x) => normName(x.name) === normName(name)) || {};
    g = { id: newId('g_'), createdAt: now, updatedAt: now, name: name.trim(), ...(meta.type ? { type: meta.type } : {}), aliases: meta.aliases || [], notes: meta.notes || '', recurring: meta.recurring || '', source: src() };
    groups[g.id] = g; out.groups[g.id] = g; changes.push({ collection: 'groups', id: g.id, action: 'create' });
    return g.id;
  }
  function itemWithId(it, extra) { return { id: shortId(), ...it, source: src(extra), ...(it.private ? { private: true } : {}) }; }
  function typeFor(it) {
    if (it.type === 'other') return { typeId: 'other', otherLabel: it.otherLabel || '' };
    if (typeIds.has(it.type)) return { typeId: it.type, otherLabel: '' };
    return { typeId: 'other', otherLabel: it.otherLabel || it.type || '' };   // a type this app doesn't know: keep the name, don't lose it
  }
  function makeInteraction(personId, it) {
    const t = typeFor(it);
    const d = { id: newId('i_'), personId, createdAt: now, updatedAt: now, typeId: t.typeId, initiator: it.initiator, twoWay: it.twoWay, when: it.when, note: it.note, source: src({ note: it.source && it.source.note }) };
    if (t.otherLabel) d.otherLabel = t.otherLabel;
    if (it.private) d.private = true;
    out.interactions[d.id] = d; changes.push({ collection: 'interactions', id: d.id, action: 'create' });
  }
  const sameText = (a, b) => normText(a.text || a.title || a.name || a) === normText(b.text || b.title || b.name || b);

  for (const entry of plan.entries) {
    const dec = decisions[entry.ref] || { mode: 'create' };
    if (dec.mode === 'skip') { out.counts.skipped++; continue; }
    const f = entry.fields;
    const dropped = (list, i) => dec.dropItems && dec.dropItems[`${list}:${i}`];
    const pick = (list) => (f[list] || []).filter((_, i) => !dropped(list, i));
    const groupIds = (f.groups || []).map(resolveGroup);
    const base = dec.mode === 'update' ? people[dec.personId] : null;
    if (dec.mode === 'update' && !base) { out.counts.skipped++; continue; }
    const flags = entry.uncertain.map((u) => ({ id: shortId(), field: u.field, note: u.note, raisedAt: now, resolved: false }));
    const prov = src({ note: entry.source && entry.source.note });
    // The screen has already stored the photo's bytes (opts.photoIds[ref] = { id, width, height }); here we only reference it.
    const phInfo = opts.photoIds && opts.photoIds[entry.ref];
    const phApplies = !!phInfo && photoWillApply(entry, dec, people);
    const phEntry = phApplies ? { id: phInfo.id, addedAt: now, ...(phInfo.width ? { width: phInfo.width, height: phInfo.height } : {}), ...(entry.photo.caption ? { caption: entry.photo.caption } : {}) } : null;

    if (!base) {
      const p = { id: newId('p_'), createdAt: now, source: prov };
      if (f.name) p.name = { ...f.name };
      if (!hasName(p)) { p.nameUnknown = true; }
      for (const k of ['headline', 'work', 'howMet', 'contact', 'notes', 'address']) if (f[k] !== undefined) p[k] = f[k];
      if (f.stayConnected) p.stayConnected = true;
      if (f.interests) p.interests = f.interests;
      if (f.tags) p.tags = f.tags;
      if (f.projects) p.projects = pick('projects').map((x) => ({ id: shortId(), ...x }));
      if (f.connections) p.connections = pick('connections').map((x) => ({ id: shortId(), ...x }));
      if (f.links) p.links = pick('links').map((x) => ({ id: shortId(), ...x }));
      if (f.workingOn) p.workingOn = pick('workingOn').map((x) => itemWithId(x));
      if (f.memorableConversations) p.memorableConversations = pick('memorableConversations').map((x) => itemWithId(x));
      if (f.memorableThings) p.memorableThings = pick('memorableThings').map((x) => itemWithId(x));
      if (f.memoryCues) p.memoryCues = pick('memoryCues').map((x) => ({ id: shortId(), ...x }));
      if (f.reconnectIdeas) p.reconnectIdeas = pick('reconnectIdeas').map((x) => ({ id: shortId(), ...x, status: 'open', createdAt: now, source: prov }));
      if (groupIds.length) p.groupIds = [...new Set(groupIds)];
      if (flags.length) p.flags = flags;
      if (phEntry) p.photos = [{ ...phEntry, isPrimary: true }];
      for (const k of Object.keys(p)) if (Array.isArray(p[k]) && !p[k].length) delete p[k];
      const doc = finishPerson(p);
      people[doc.id] = doc; out.people[doc.id] = doc; out.counts.created++;
      changes.push({ collection: 'people', id: doc.id, action: 'create', ...(phEntry ? { photos: [phEntry.id] } : {}) });
      for (const it of entry.interactions) makeInteraction(doc.id, it);
    } else {
      // Update: a non-empty scalar is never silently overwritten (dec.replace[path] opts in); lists are appended without duplicates.
      const fieldChanges = [];
      const next = { ...base };
      const setPath = (path, value) => {
        const parts = path.split('.'); const before = parts.reduce((o, k) => (o ? o[k] : undefined), base);
        if (JSON.stringify(before) === JSON.stringify(value)) return;
        fieldChanges.push({ path, before: before === undefined ? null : before, after: value });
        if (parts.length === 1) next[parts[0]] = value;
        else { next[parts[0]] = { ...(next[parts[0]] || {}) }; next[parts[0]][parts[1]] = value; }
      };
      const scalar = (path, value) => {
        if (value === undefined) return;
        const parts = path.split('.'); const cur = parts.reduce((o, k) => (o ? o[k] : undefined), base);
        const empty = cur === undefined || cur === null || cur === '' || (typeof cur === 'object' && !Object.keys(cur).length);
        if (empty || (dec.replace && dec.replace[path])) setPath(path, value);
      };
      if (f.name) for (const k of ['first', 'last', 'nickname', 'pronunciation']) scalar('name.' + k, f.name[k]);
      scalar('headline', f.headline);
      scalar('address', f.address);
      if (f.work) for (const k of ['profession', 'title', 'company']) scalar('work.' + k, f.work[k]);
      if (f.howMet) for (const k of ['where', 'how', 'when']) scalar('howMet.' + k, f.howMet[k]);
      scalar('notes', f.notes);
      if (f.stayConnected && !base.stayConnected) setPath('stayConnected', true);
      const append = (list, items, same, mk) => {
        if (!items || !items.length) return;
        const cur = base[list] || [];
        const add = items.filter((x) => !cur.some((c) => same(c, x))).map(mk);
        if (add.length) setPath(list, [...cur, ...add]);
      };
      append('interests', pick('interests'), (a, b) => normText(a) === normText(b), (x) => x);
      append('tags', pick('tags'), (a, b) => normText(a) === normText(b), (x) => x);
      append('projects', pick('projects'), sameText, (x) => ({ id: shortId(), ...x }));
      append('connections', pick('connections'), sameText, (x) => ({ id: shortId(), ...x }));
      append('links', pick('links'), (a, b) => normHandle(a.url) === normHandle(b.url), (x) => ({ id: shortId(), ...x }));
      append('workingOn', pick('workingOn'), sameText, (x) => itemWithId(x));
      append('memorableConversations', pick('memorableConversations'), sameText, (x) => itemWithId(x));
      append('memorableThings', pick('memorableThings'), sameText, (x) => itemWithId(x));
      append('memoryCues', pick('memoryCues'), sameText, (x) => ({ id: shortId(), ...x }));
      append('reconnectIdeas', pick('reconnectIdeas'), sameText, (x) => ({ id: shortId(), ...x, status: 'open', createdAt: now, source: prov }));
      if (f.contact) {
        const cur = base.contact || {};
        const nc = { ...cur }; let cchanged = false;
        for (const k of ['phones', 'emails']) {
          const add = (f.contact[k] || []).filter((x) => !(cur[k] || []).some((c) => normText(c.value || c) === normText(x.value || x)));
          if (add.length) { nc[k] = [...(cur[k] || []), ...add]; cchanged = true; }
        }
        const addH = (f.contact.handles || []).filter((x) => !(cur.handles || []).some((c) => normHandle(c.handle) === normHandle(x.handle)));
        if (addH.length) { nc.handles = [...(cur.handles || []), ...addH]; cchanged = true; }
        if (cchanged) setPath('contact', nc);
      }
      if (groupIds.length) { const merged = [...new Set([...(base.groupIds || []), ...groupIds])]; if (merged.length !== (base.groupIds || []).length) setPath('groupIds', merged); }
      if (flags.length) setPath('flags', [...(base.flags || []), ...flags]);
      if (phEntry) setPath('photos', setPrimaryPhoto([...(base.photos || []), phEntry], phEntry.id));   // the new photo becomes the main one; older ones stay
      const doc = fieldChanges.length ? finishPerson(next) : base;
      if (fieldChanges.length) { people[doc.id] = doc; out.people[doc.id] = doc; changes.push({ collection: 'people', id: doc.id, action: 'update', fields: fieldChanges, ...(phEntry ? { photos: [phEntry.id] } : {}) }); }
      if (fieldChanges.length || entry.interactions.length) out.counts.updated++;
      for (const it of entry.interactions) makeInteraction(base.id, it);
    }
  }
  // "Mentioned, not added" names she chose to add anyway: a minimal person carrying the reason as provenance.
  for (const name of (opts.addAnyway || [])) {
    const s = (plan.skipped || []).find((x) => x.name === name);
    const parts = name.trim().split(/\s+/);
    const doc = finishPerson({ id: newId('p_'), createdAt: now, name: { first: parts[0], ...(parts.length > 1 ? { last: parts.slice(1).join(' ') } : {}) }, source: src({ note: s && s.reason ? 'Added anyway. ' + s.reason : 'Added anyway' }) });
    people[doc.id] = doc; out.people[doc.id] = doc; out.counts.created++; changes.push({ collection: 'people', id: doc.id, action: 'create' });
  }
  out.counts.skipped += (plan.skipped || []).length - (opts.addAnyway || []).length;

  // Settings: types she chose to create from `otherLabel`s.
  if (opts.newTypes && opts.newTypes.length) {
    const types = [...((settings.interactionTypes || []).length ? settings.interactionTypes : DEFAULT_INTERACTION_TYPES)];
    for (const label of opts.newTypes) {
      if (types.some((t) => normName(t.label) === normName(label))) continue;
      const t = { id: newTypeId(), label, defaultInitiator: 'me', defaultTwoWay: false, passive: false, builtIn: false, hidden: false, order: types.length + 1 };
      types.push(t);
      for (const d of Object.values(out.interactions)) if (d.typeId === 'other' && normName(d.otherLabel) === normName(label)) { d.typeId = t.id; delete d.otherLabel; }
    }
    settings = { ...settings, id: 'main', interactionTypes: types }; out.settings = settings;
  }
  out.changeset = { id: csId, createdAt: now, kind: 'chatgpt_import', sourceLabel: plan.sourceLabel, counts: out.counts, changes };
  return out;
}

// Undo an import. Created records are removed; updated fields are restored only if still equal to `after`.
// Returns { remove: {collection: [ids]}, people: {id: doc}, restored: n, kept: [{id, path}] }
function undoChangeset(cs, ctx) {
  const res = { remove: { people: [], interactions: [], groups: [] }, people: {}, restored: 0, kept: [], photos: [] };   // photos: ids whose bytes can be deleted
  if (!cs || !cs.changes) return res;
  for (const ch of cs.changes) {
    if (ch.action === 'create') {
      const has = ctx[ch.collection] && ctx[ch.collection][ch.id];
      if (has && res.remove[ch.collection]) { res.remove[ch.collection].push(ch.id); if (ch.photos) res.photos.push(...ch.photos); }
    }
  }
  const removing = new Set(res.remove.people);
  for (const ch of cs.changes) {
    if (ch.collection !== 'people' || ch.action !== 'update' || removing.has(ch.id)) continue;
    let doc = res.people[ch.id] || ctx.people[ch.id];
    if (!doc) continue;
    for (const f of [...(ch.fields || [])].reverse()) {
      const parts = f.path.split('.');
      const cur = parts.reduce((o, k) => (o ? o[k] : undefined), doc);
      if (JSON.stringify(cur === undefined ? null : cur) !== JSON.stringify(f.after)) { res.kept.push({ id: ch.id, path: f.path }); continue; }
      if (f.path === 'photos' && ch.photos) res.photos.push(...ch.photos);
      const nd = { ...doc };
      const restore = f.before === null ? undefined : f.before;
      if (parts.length === 1) { if (restore === undefined) delete nd[parts[0]]; else nd[parts[0]] = restore; }
      else { nd[parts[0]] = { ...(nd[parts[0]] || {}) }; if (restore === undefined) delete nd[parts[0]][parts[1]]; else nd[parts[0]][parts[1]] = restore; }
      doc = nd; res.restored++;
    }
    res.people[ch.id] = finishPerson(doc);
  }
  return res;
}
const CHANGESET_DAYS = 30;
function pruneChangesets(changesets, now = Date.now()) {
  const old = {};
  for (const cs of Object.values(changesets || {})) {
    if (cs && cs.changes && cs.changes.some((c) => c.action === 'update' ? c.fields : true) && now - Date.parse(cs.createdAt) > CHANGESET_DAYS * 86400000) {
      old[cs.id] = { ...cs, changes: cs.changes.map((c) => ({ collection: c.collection, id: c.id, action: c.action })), pruned: true };
    }
  }
  return old;
}

// Short roster for ChatGPT (Part B3): names, ids, headlines, handles, group names, interaction types. Never private items or notes.
function buildRoster(people, groups, settings) {
  return {
    roster: Object.values(people || {}).filter((p) => !p.mergedInto).map((p) => ({
      id: p.id, name: fullName(p) || undefined, headline: p.headline || undefined,
      handles: ((p.contact || {}).handles || []).map((h) => h.handle).filter(Boolean),
      groups: (p.groupIds || []).map((g) => groups && groups[g] && groups[g].name).filter(Boolean),
    })),
    groups: Object.values(groups || {}).filter((g) => !g.mergedInto).map((g) => ({ id: g.id, name: g.name, aliases: g.aliases || [] })),
    interactionTypes: allTypes(settings).filter((t) => !t.hidden).map((t) => ({ id: t.id, label: t.label, passive: !!t.passive })),
  };
}


// ── Map: addresses, distances, filters. An address is private: it is never in search text or the assistant roster. ──
// Addresses may have several lines (street / city, state ZIP). Each line is tidied; empty lines are dropped.
function cleanAddress(a) { return String(a || '').split(/\r?\n/).map((l) => l.replace(/[ \t]+/g, ' ').trim()).filter(Boolean).join('\n').slice(0, 300); }
// What the geocoder gets: one line, lines joined with commas.
function addressOneLine(a) { return cleanAddress(a).split('\n').map((l) => l.replace(/,+$/, '')).join(', '); }
// person.geo = { lat, lng, status: 'ok' | 'notfound', for: <address text it was made from>, at }
function needsGeocode(p) {
  if (!p || p.mergedInto) return false;
  const a = cleanAddress(p.address);
  return a.length >= 5 && !(p.geo && p.geo.for === a);
}
function geoStatus(p) {
  if (!p || !cleanAddress(p.address)) return 'none';
  if (!p.geo || p.geo.for !== cleanAddress(p.address)) return 'pending';
  return p.geo.status === 'ok' ? 'ok' : 'notfound';
}
function haversineMiles(a, b) {
  const R = 3958.8, rad = (d) => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat), dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}
function fmtMiles(m) { return m < 0.1 ? 'under 0.1 mi' : m < 10 ? m.toFixed(1) + ' mi' : Math.round(m) + ' mi'; }
// Web Mercator. World is 256 * 2^z pixels wide.
function lngLatToWorld(lat, lng, z) {
  const size = 256 * Math.pow(2, z), s = Math.sin((Math.max(-85.0511, Math.min(85.0511, lat)) * Math.PI) / 180);
  return { x: ((lng + 180) / 360) * size, y: (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * size };
}
function worldToLngLat(x, y, z) {
  const size = 256 * Math.pow(2, z), n = Math.PI - (2 * Math.PI * y) / size;
  return { lat: (180 / Math.PI) * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n))), lng: (x / size) * 360 - 180 };
}
function mappedPeople(people) {
  return Object.values(people || {}).filter((p) => p && !p.mergedInto && p.geo && p.geo.status === 'ok' && geoStatus(p) === 'ok');
}
// Best zoom so all points fit a w×h box; single point → 13.
function fitView(points, w, h, pad = 40) {
  if (!points.length) return { lat: 34.05, lng: -118.25, z: 9 };
  if (points.length === 1) return { lat: points[0].lat, lng: points[0].lng, z: 13 };
  const lats = points.map((q) => q.lat), lngs = points.map((q) => q.lng);
  const c = { lat: (Math.min(...lats) + Math.max(...lats)) / 2, lng: (Math.min(...lngs) + Math.max(...lngs)) / 2 };
  for (let z = 16; z >= 2; z -= 0.25) {
    const a = lngLatToWorld(Math.max(...lats), Math.min(...lngs), z), b = lngLatToWorld(Math.min(...lats), Math.max(...lngs), z);
    if (b.x - a.x <= w - pad * 2 && b.y - a.y <= h - pad * 2) return { ...c, z };
  }
  return { ...c, z: 2 };
}
function nearestPeople(list, origin, limit = 50) {
  return list.filter((p) => p.geo && p.geo.status === 'ok')
    .map((p) => ({ p, miles: haversineMiles(origin, p.geo) })).sort((x, y) => x.miles - y.miles).slice(0, limit);
}
// Filters for the map: 'all' | 'stay' | 'overdue' | 'group:<id>'. Overdue = no non-passive contact in `days` (or never).
function mapFilter(list, filter, ctx) {
  const { interactions, settings, now = Date.now(), days = 60 } = ctx || {};
  return list.filter((p) => {
    if (filter === 'stay') return !!p.stayConnected;
    if (filter === 'overdue') {
      const ms = lastAnyContactMs(interactionsOf(p.id, interactions), settings);
      return !(ms > -Infinity) || now - ms > days * 86400000;
    }
    if (typeof filter === 'string' && filter.startsWith('group:')) return (p.groupIds || []).includes(filter.slice(6));
    return true;
  });
}


// ── Study sets: which people, which cards, how many ──
const STUDY_RECENT_N = 20, STUDY_CONTACT_N = 20;
// selection: array of 'everyone' | 'recent' | 'contact' | 'group:<id>'. Returns the Set of person ids (union).
function studyPeople(selection, people, interactions, settings) {
  const all = Object.values(people || {}).filter((p) => p && !p.mergedInto);
  const out = new Set();
  for (const key of selection && selection.length ? selection : ['everyone']) {
    if (key === 'everyone') all.forEach((p) => out.add(p.id));
    else if (key === 'recent') [...all].sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt))).slice(0, STUDY_RECENT_N).forEach((p) => out.add(p.id));
    else if (key === 'contact') {
      const by = {}; for (const it of Object.values(interactions || {})) (by[it.personId] || (by[it.personId] = [])).push(it);
      all.map((p) => ({ p, ms: lastAnyContactMs(by[p.id] || [], settings) })).sort((a, b) => (a.ms === b.ms ? 0 : a.ms < b.ms ? -1 : 1))
        .slice(0, STUDY_CONTACT_N).forEach((x) => out.add(x.p.id));
    } else if (typeof key === 'string' && key.startsWith('person:')) { const q = people && people[key.slice(7)]; if (q && !q.mergedInto) out.add(q.id); }
    else if (typeof key === 'string' && key.startsWith('group:')) all.filter((p) => (p.groupIds || []).includes(key.slice(6))).forEach((p) => out.add(p.id));
  }
  return out;
}
// mode 'due': due cards (most overdue first), then never-seen cards shuffled. mode 'all': every card, shuffled. limit null = no cap.
function buildDeck(people, reviews, { only = null, mode = 'due', limit = null, now = Date.now(), extra = true, interactions = null, settings = null } = {}) {
  const cards = allCards(people, extra, interactions ? { interactions, settings } : null).filter((c) => !only || only.has(c.personId));
  const shuffle = (a) => a.map((c) => [Math.random(), c]).sort((x, y) => x[0] - y[0]).map((x) => x[1]);
  const due = [], fresh = [], rest = [];
  for (const c of cards) {
    const r = reviews && reviews[c.id];
    if (!r) fresh.push(c); else if (Date.parse(r.due) <= now) due.push({ c, t: Date.parse(r.due) }); else rest.push(c);
  }
  due.sort((a, b) => a.t - b.t);
  const dueCards_ = due.map((x) => x.c);
  const ordered = mode === 'all' ? shuffle(cards) : [...dueCards_, ...shuffle(fresh)];
  return { cards: limit == null ? ordered : ordered.slice(0, Math.max(0, limit)), dueCount: dueCards_.length, newCount: fresh.length, total: cards.length };
}
