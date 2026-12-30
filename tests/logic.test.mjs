import { test } from 'node:test';
import assert from 'node:assert/strict';
import { L } from './load.mjs';

const T = (iso) => Date.parse(iso);

test('ids have the documented prefixes and are unlikely to collide', () => {
  assert.match(L.newId('p_'), /^p_[a-z0-9]{12}$/);
  assert.match(L.newPhotoId(), /^ph_[a-z0-9]{12}$/);
  assert.match(L.newTypeId(), /^t_[a-z0-9]{8}$/);
  assert.equal(new Set(Array.from({ length: 2000 }, () => L.newId('p_'))).size, 2000);
});

test('fuzzy dates: start of period, formatting, unknown never counts', () => {
  assert.equal(L.fuzzyStart({ value: '2024-03', precision: 'month' }), new Date(2024, 2, 1).getTime());
  assert.equal(L.fuzzyStart({ value: '2024', precision: 'year' }), new Date(2024, 0, 1).getTime());
  assert.equal(L.fuzzyStart({ value: '2024-03-15', precision: 'day' }), new Date(2024, 2, 15).getTime());
  assert.equal(L.fuzzyStart({ precision: 'unknown', text: 'summer' }), null);
  assert.equal(L.fuzzyStart({ value: '2024-03', precision: 'day' }), null);   // value doesn't match precision
  assert.equal(L.fmtFuzzy({ value: '2024-03', precision: 'month' }), 'Mar 2024');
  assert.equal(L.fmtFuzzy({ value: '2024-03-15', precision: 'day' }), 'Mar 15, 2024');
  assert.equal(L.fmtFuzzy({ precision: 'unknown', text: 'last summer' }), 'last summer');
  assert.equal(L.agoText(T('2026-12-09'), T('2026-12-10')), 'yesterday');
  assert.equal(L.agoText(T('2026-11-01'), T('2026-12-10')), '5 weeks ago');
});

test('display names fall back sensibly; unknown names never show "undefined"', () => {
  assert.equal(L.displayName({ name: { first: 'Anna', last: 'Reyes' } }), 'Anna Reyes');
  assert.equal(L.displayName({ name: { nickname: 'Annie' } }), 'Annie');
  assert.equal(L.displayName({ headline: 'Photographer at Comics Unleashed' }), 'Photographer at Comics Unleashed');
  assert.equal(L.displayName({ nameUnknown: true }), 'Name unknown');
  assert.equal(L.initials({ name: { first: 'Anna', last: 'Reyes' } }), 'AR');
});

test('search: every word must match, names rank first, group names are joined at query time', () => {
  const g = { g_1: { id: 'g_1', name: 'Yoga people' } };
  const a = L.newPerson({ name: { first: 'Anna', last: 'Reyes' }, headline: 'Comedian', groupIds: ['g_1'] });
  const b = L.newPerson({ name: { first: 'Ben', last: 'Cole' }, notes: 'Anna introduced us', headline: 'Photographer' });
  const people = { [a.id]: a, [b.id]: b };
  assert.deepEqual(L.searchPeople(people, g, 'anna').map((p) => p.id), [a.id, b.id]);   // name hit before notes hit
  assert.deepEqual(L.searchPeople(people, g, 'anna photographer').map((p) => p.id), [b.id]);
  assert.deepEqual(L.searchPeople(people, g, 'yoga').map((p) => p.id), [a.id]);
  assert.ok(!a.search_text.includes('yoga'), 'group names are not baked into search_text');
  assert.equal(L.searchPeople(people, g, '').length, 2);
  assert.equal(L.searchPeople(people, g, 'zzz').length, 0);
});

test('last contact: computed from the log; passive and unknown-date interactions never count; initiator and two-way tracked separately', () => {
  const mk = (typeId, initiator, twoWay, when) => ({ id: L.newId('i_'), personId: 'p_1', typeId, initiator, twoWay, when });
  const list = [
    mk('instagram_dm', 'me', false, { value: '2026-10-01', precision: 'day' }),
    mk('in_person', 'mutual', true, { value: '2026-11', precision: 'month' }),
    mk('liked_post', 'me', false, { value: '2026-12-01', precision: 'day' }),
    mk('text', 'them', true, { value: '2026-09-15', precision: 'day' }),
    mk('phone_call', 'me', true, { precision: 'unknown', text: 'sometime' }),
  ];
  const c = L.lastContact(list, {});
  assert.equal(c.outreach.when.value, '2026-10-01');   // the passive like on 12-01 and the undated call don't count
  assert.equal(c.twoWay.when.value, '2026-11');
  assert.equal(c.passive.when.value, '2026-12-01');
  // Changing a type's passive flag changes how past interactions count
  const settings = { interactionTypes: [{ id: 'liked_post', label: 'Liked', passive: false, order: 1 }] };
  assert.equal(L.lastContact(list, settings).outreach.when.value, '2026-12-01');
  // A type missing from settings falls back to the built-in default, and an unknown id is treated as Other
  assert.equal(L.typeById({}, 'viewed_story').passive, true);
  assert.equal(L.typeById({}, 'zzz').label, 'Other');
  assert.equal(L.typeLabel({}, { typeId: 'other', otherLabel: 'WhatsApp' }), 'WhatsApp');
  assert.deepEqual(L.lastContact([], {}), { outreach: null, twoWay: null, passive: null });
});

test('flashcards exist only when their inputs do; private things are included', () => {
  const noPhoto = L.newPerson({ name: { first: 'Zed' }, headline: 'Poet', memorableThings: [{ id: 'm1', kind: 'joke', text: 'Voicemail bit', private: true }] });
  assert.deepEqual(L.cardsForPerson(noPhoto).map((c) => c.type), ['thing_to_person']);
  const full = L.newPerson({
    name: { first: 'Anna' }, headline: 'Comedian', photos: [{ id: 'ph_aaaaaa', isPrimary: true }],
    howMet: { where: 'Comics Unleashed' }, memorableThings: [{ id: 'm1', kind: 'joke', text: 'x' }],
  });
  assert.deepEqual(L.cardsForPerson(full).map((c) => c.type).sort(), ['face_to_how_met', 'face_to_name', 'face_to_work', 'name_to_face', 'thing_to_person']);
  assert.equal(L.cardsForPerson({ ...full, mergedInto: 'p_x' }).length, 0);
  const photoOnly = L.newPerson({ photos: [{ id: 'ph_bbbbbb' }], headline: 'Someone' });
  assert.equal(L.cardsForPerson(photoOnly).length, 1);   // placeholder person: no name → just "what do they do?"
  assert.equal(L.cardsForPerson(photoOnly)[0].type, 'face_to_work');
});

test('review schedule: easy climbs the ladder, struggled repeats, forgot restarts; due cards come before new ones', () => {
  const t0 = T('2026-12-10T00:00:00Z');
  let s = L.nextReview(null, 'easy', t0);
  assert.equal(s.intervalDays, 1);
  s = L.nextReview(s, 'easy', t0); assert.equal(s.intervalDays, 3);
  s = L.nextReview(s, 'easy', t0); assert.equal(s.intervalDays, 7);
  s = L.nextReview(s, 'struggled', t0); assert.equal(s.intervalDays, 7);
  s = L.nextReview(s, 'forgot', t0); assert.equal(s.intervalDays, 1); assert.equal(s.lapses, 1);
  for (let i = 0; i < 12; i++) s = L.nextReview(s, 'easy', t0);
  assert.equal(s.intervalDays, 120);   // capped
  assert.equal(Date.parse(s.due), t0 + 120 * 86400000);
  const a = L.newPerson({ name: { first: 'A' }, photos: [{ id: 'ph_aaaaaa' }] });
  const b = L.newPerson({ name: { first: 'B' }, photos: [{ id: 'ph_bbbbbb' }] });
  const people = { [a.id]: a, [b.id]: b };
  const reviews = { [`${a.id}:face_to_name`]: { due: new Date(t0 - 86400000).toISOString() }, [`${a.id}:name_to_face`]: { due: new Date(t0 + 86400000).toISOString() } };
  const d = L.dueCards(people, reviews, t0, 10);
  assert.equal(d.cards[0].id, `${a.id}:face_to_name`);          // due first
  assert.equal(d.cards.length, 3); assert.equal(d.dueCount, 1);  // + B's two new cards; A's name_to_face isn't due yet
  assert.equal(L.dueCards(people, reviews, t0, 1).cards.length, 1);
  assert.equal(L.dueCards(people, reviews, t0, 10, new Set([b.id])).cards.every((c) => c.personId === b.id), true);
});

// ───────── Import ─────────
const ZACH_RUN = `{
  "schema": "relationship-app-import", "version": 1, "sourceLabel": "Journal 2026-12-09",
  "people": [ { "ref": "tmp-2", "action": "create", "match": { "names": ["Pippa"], "hint": "Dance" },
    "fields": { "name": { "first": "Pippa" }, "source": { "note": "Mentioned in the writer's schedule" } }, "source": { "note": "Journal" } } ],
  "skipped": [ { "name": "Mom", "reason": "Only mentioned as someone to call" } ] }`;

test('import text cleanup: code fences, backslash escapes and HTML entities from copying a rendered chat', () => {
  const messy = '```json\n{ "schema": "relationship-app-import", "version": 1, "people": \\[ { "ref": "t1", "interactions": \\[ { "type": "in\\_person",&#x20;"initiator": "me" } \\] } \\] }\n```';
  const r = L.parseImport(messy);
  assert.equal(r.ok, true, r.error);
  assert.equal(r.data.people[0].interactions[0].type, 'in_person');
  assert.equal(L.parseImport('hello').ok, false);
  assert.equal(L.parseImport('').ok, false);
  assert.equal(L.parseImport('{"schema":"other"}').ok, false);
  assert.match(L.parseImport('{ "schema": "relationship-app-import", "people": [ ').error, /valid JSON/);
});

test('normalize: placeholders, "unknown" dates, bad precision, non-true stayConnected and empty values are scrubbed', () => {
  const warns = [];
  const raw = {
    schema: 'relationship-app-import', sourceLabel: 'x', people: [{
      ref: 'tmp-1', action: 'create', match: { names: ['Anna Reyes', 'Unknown'], handles: ['@annareyes'] },
      fields: {
        name: { first: 'Anna', last: 'N/A', nickname: '' }, headline: 'unknown', work: { profession: 'Comedian', company: 'none' },
        howMet: { where: 'Comics Unleashed', when: { value: 'unknown', precision: 'unknown', text: 'last summer' } },
        stayConnected: false, interests: ['horror', 'unknown'], workingOn: [{ text: 'January showcase', when: { value: '2027-01-15', precision: 'month' }, private: true }],
        memorableThings: [{ kind: 'weird', text: 'her mom joke' }], memoryCues: [{ text: 'red hair', kind: 'visual' }, { text: 'n/a' }],
      },
      interactions: [
        { type: 'in_person', initiator: 'me', twoWay: true, when: { value: '2026-12-08', precision: 'day' }, note: 'Ran into her', private: true },
        { type: 'text', initiator: 'unknown', twoWay: false, when: { value: 'unknown', precision: 'unknown' }, note: '' },
      ],
    }],
    skipped: [{ name: 'Mom', reason: 'only a plan' }, { name: 'Unknown', reason: 'x' }],
  };
  const plan = L.normalizeImport(raw, (w) => warns.push(w));
  const e = plan.entries[0];
  assert.deepEqual(e.match.names, ['Anna Reyes']);
  assert.deepEqual(e.fields.name, { first: 'Anna' });
  assert.equal(e.fields.headline, undefined);
  assert.deepEqual(e.fields.work, { profession: 'Comedian' });
  assert.deepEqual(e.fields.howMet.when, { precision: 'unknown', text: 'last summer' });   // no `value` when unknown
  assert.equal(e.fields.stayConnected, undefined);
  assert.deepEqual(e.fields.interests, ['horror']);
  assert.equal(e.fields.workingOn[0].when.text, '2027-01-15');   // 2027-01-15 doesn't fit "month": demoted to text
  assert.equal(e.fields.workingOn[0].when.precision, 'unknown');
  assert.equal(e.fields.workingOn[0].private, true);
  assert.equal(e.fields.memorableThings[0].kind, 'other');
  assert.deepEqual(e.fields.memoryCues, [{ text: 'red hair', kind: 'visual' }]);
  assert.equal(e.interactions.length, 1);                   // the empty text with unknown date is dropped
  assert.equal(e.interactions[0].private, true);
  assert.deepEqual(plan.skipped, [{ name: 'Mom', reason: 'only a plan' }]);
  assert.ok(warns.length > 0);
});

test('matching: id, handle and full name are strong; same first name only asks; unrelated people are not suggested', () => {
  const anna = L.newPerson({ name: { first: 'Anna', last: 'Reyes' }, contact: { handles: [{ platform: 'instagram', handle: '@annareyes' }] } });
  const annB = L.newPerson({ name: { first: 'Anna', last: 'Bell' } });
  const ben = L.newPerson({ name: { first: 'Ben' } });
  const people = { [anna.id]: anna, [annB.id]: annB, [ben.id]: ben };
  const entry = (m, f = {}) => ({ ref: 't', action: 'create', match: { existingId: '', names: [], handles: [], company: '', hint: '', ...m }, fields: f, interactions: [], uncertain: [] });
  const byHandle = L.matchCandidates(entry({ handles: ['https://instagram.com/annareyes/'] }), people);
  assert.equal(byHandle[0].person.id, anna.id);
  assert.equal(L.defaultDecision(entry({ handles: ['@annareyes'] }), L.matchCandidates(entry({ handles: ['@annareyes'] }), people)).mode, 'update');
  const full = L.matchCandidates(entry({ names: ['Anna Reyes'] }), people);
  assert.equal(full[0].person.id, anna.id);
  const first = L.matchCandidates(entry({ names: ['Anna'] }), people);
  assert.equal(first.length, 2);                                            // both Annas are suggested…
  assert.equal(L.defaultDecision(entry({ names: ['Anna'] }), first).mode, 'create');   // …but a bare first name is never auto-matched
  assert.equal(L.matchCandidates(entry({ names: ['Zed'] }), people).length, 0);
  const byId = L.matchCandidates(entry({ existingId: ben.id, names: ['Someone Else'] }), people);
  assert.equal(L.defaultDecision(entry({ existingId: ben.id }), byId).mode, 'update');
});

function planFrom(obj) { return L.normalizeImport({ schema: 'relationship-app-import', sourceLabel: 'Journal', ...obj }); }
const ctx0 = () => ({ people: {}, groups: {}, interactions: {}, settings: {} });

test('apply: create person with groups, interactions and provenance; changeset records everything created', () => {
  const plan = planFrom({
    people: [{
      ref: 'tmp-1', action: 'create', match: { names: ['Anna Reyes'] },
      fields: { name: { first: 'Anna', last: 'Reyes' }, headline: 'Comedian', groups: ['Comics Unleashed'], workingOn: [{ text: 'Her sister is ill', private: true }], memoryCues: [{ text: 'red hair', kind: 'visual' }] },
      interactions: [{ type: 'whatsapp', otherLabel: 'WhatsApp', initiator: 'me', twoWay: true, when: { value: '2026-12-08', precision: 'day' }, note: 'Chatted', private: true }],
      uncertain: [{ field: 'howMet.when', note: 'vague' }], source: { note: 'Journal' },
    }],
    groups: [{ name: 'Comics Unleashed', type: 'event', recurring: 'monthly' }],
  });
  const r = L.applyImport(plan, {}, ctx0());
  const p = Object.values(r.people)[0];
  assert.equal(p.name.full, undefined); assert.equal(L.displayName(p), 'Anna Reyes');
  assert.equal(p.workingOn[0].private, true); assert.ok(p.workingOn[0].id);
  assert.equal(p.source.kind, 'chatgpt_import'); assert.equal(p.source.changesetId, r.changeset.id);
  assert.equal(p.flags[0].field, 'howMet.when'); assert.equal(p.flags[0].resolved, false);
  assert.ok(p.search_text.includes('anna'));
  const g = Object.values(r.groups)[0];
  assert.equal(g.name, 'Comics Unleashed'); assert.equal(g.type, 'event'); assert.deepEqual(p.groupIds, [g.id]);
  const i = Object.values(r.interactions)[0];
  assert.equal(i.personId, p.id); assert.equal(i.typeId, 'other'); assert.equal(i.otherLabel, 'WhatsApp'); assert.equal(i.private, true);
  assert.equal(r.changeset.changes.length, 3);
  assert.deepEqual(r.counts, { created: 1, updated: 0, skipped: 0 });
});

test('apply: "create WhatsApp type" moves those interactions to the new type, and settings get it', () => {
  const plan = planFrom({ people: [{ ref: 't', fields: { name: { first: 'A' }, headline: 'x' }, interactions: [{ type: 'other', otherLabel: 'WhatsApp', initiator: 'me', twoWay: false, when: { value: '2026-12-01', precision: 'day' }, note: 'hi' }] }] });
  const r = L.applyImport(plan, {}, ctx0(), { newTypes: ['WhatsApp'] });
  const t = r.settings.interactionTypes.find((x) => x.label === 'WhatsApp');
  assert.match(t.id, /^t_/); assert.equal(Object.values(r.interactions)[0].typeId, t.id);
  assert.equal(r.settings.interactionTypes.length, DEFAULT_COUNT());
  function DEFAULT_COUNT() { return L.DEFAULT_INTERACTION_TYPES.length + 1; }
});

test('apply: updating never overwrites a non-empty field unless chosen; lists append without duplicates; undo restores only untouched fields', () => {
  const existing = L.newPerson({ name: { first: 'Anna', last: 'Reyes' }, headline: 'Comedian', work: { profession: 'Comedian' }, interests: ['horror'], memoryCues: [{ id: 'c1', text: 'Red hair', kind: 'visual' }] });
  const ctx = { ...ctx0(), people: { [existing.id]: existing } };
  const plan = planFrom({ people: [{ ref: 't', action: 'update', match: { existingId: existing.id }, fields: {
    headline: 'Producer', work: { profession: 'Producer', company: 'Westbridge' }, interests: ['Horror', 'baking'], memoryCues: [{ text: 'red hair', kind: 'visual' }, { text: 'denim jacket', kind: 'visual' }] } }] });
  let r = L.applyImport(plan, { t: { mode: 'update', personId: existing.id } }, ctx);
  let p = r.people[existing.id];
  assert.equal(p.headline, 'Comedian');                     // kept
  assert.equal(p.work.profession, 'Comedian'); assert.equal(p.work.company, 'Westbridge');   // empty field filled
  assert.deepEqual(p.interests, ['horror', 'baking']);       // "Horror" is a duplicate
  assert.deepEqual(p.memoryCues.map((c) => c.text), ['Red hair', 'denim jacket']);
  // choosing "replace" for one field
  r = L.applyImport(plan, { t: { mode: 'update', personId: existing.id, replace: { headline: true } } }, ctx);
  assert.equal(r.people[existing.id].headline, 'Producer');
  // undo, with a later edit to one of the changed fields
  const csDoc = r.changeset;
  const edited = { ...r.people[existing.id], work: { ...r.people[existing.id].work, company: 'Edited later' } };
  const u = L.undoChangeset(csDoc, { people: { [existing.id]: edited }, interactions: {}, groups: {} });
  const back = u.people[existing.id];
  assert.equal(back.headline, 'Comedian');                  // restored
  assert.equal(back.work.company, 'Edited later');          // her later edit is left alone
  assert.ok(u.kept.some((k) => k.path === 'work.company'));
  assert.deepEqual(back.interests, ['horror']);
});

test('apply: a plain-create undo removes exactly what the import created, and the skipped/add-anyway counts are right', () => {
  const plan = planFrom({
    people: [{ ref: 't1', fields: { name: { first: 'Anna' }, headline: 'x', groups: ['Yoga'] }, interactions: [{ type: 'text', initiator: 'me', twoWay: false, when: { value: '2026-12-01', precision: 'day' }, note: 'hi' }] }],
    skipped: [{ name: 'Mom', reason: 'plan' }, { name: 'Dave Cole', reason: 'gym' }],
  });
  const r = L.applyImport(plan, {}, ctx0(), { addAnyway: ['Dave Cole'] });
  assert.equal(r.counts.created, 2); assert.equal(r.counts.skipped, 1);
  const dave = Object.values(r.people).find((p) => p.name.first === 'Dave');
  assert.equal(dave.name.last, 'Cole'); assert.match(dave.source.note, /Added anyway/);
  const ctx = { people: r.people, interactions: r.interactions, groups: r.groups };
  const u = L.undoChangeset(r.changeset, ctx);
  assert.equal(u.remove.people.length, 2); assert.equal(u.remove.interactions.length, 1); assert.equal(u.remove.groups.length, 1);
  assert.equal(L.undoChangeset(r.changeset, { people: {}, interactions: {}, groups: {} }).remove.people.length, 0);   // already gone: nothing to do
});

test('Zachary\'s c3 test run imports cleanly: Pippa is only a thin entry the review screen can skip', () => {
  const parsed = L.parseImport(ZACH_RUN);
  assert.equal(parsed.ok, true);
  const plan = L.normalizeImport(parsed.data);
  assert.equal(plan.skipped[0].name, 'Mom');
  const r = L.applyImport(plan, { 'tmp-2': { mode: 'skip' } }, ctx0());
  assert.equal(Object.keys(r.people).length, 0); assert.equal(r.counts.skipped, 2);
});

test('roster never includes private items or notes; hidden types are left out', () => {
  const p = L.newPerson({ name: { first: 'Anna', last: 'R' }, notes: 'SECRET NOTE', workingOn: [{ id: 'w', text: 'SECRET', private: true }], contact: { handles: [{ platform: 'ig', handle: '@a' }] }, groupIds: ['g_1'] });
  const r = L.buildRoster({ [p.id]: p }, { g_1: { id: 'g_1', name: 'Yoga', aliases: [] } }, { interactionTypes: [{ id: 'text', label: 'Text', hidden: true, order: 1 }] });
  const text = JSON.stringify(r);
  assert.ok(!text.includes('SECRET'));
  assert.deepEqual(r.roster[0].groups, ['Yoga']);
  assert.ok(!r.interactionTypes.some((t) => t.id === 'text'));
});

test('changesets older than 30 days are pruned to a summary', () => {
  const old = { id: 'c_1', createdAt: '2026-01-01T00:00:00Z', changes: [{ collection: 'people', id: 'p_1', action: 'update', fields: [{ path: 'x', before: 1, after: 2 }] }] };
  const fresh = { id: 'c_2', createdAt: '2026-12-01T00:00:00Z', changes: [{ collection: 'people', id: 'p_1', action: 'update', fields: [{ path: 'x', before: 1, after: 2 }] }] };
  const pr = L.pruneChangesets({ c_1: old, c_2: fresh }, T('2026-12-10'));
  assert.deepEqual(Object.keys(pr), ['c_1']);
  assert.equal(pr.c_1.changes[0].fields, undefined); assert.equal(pr.c_1.pruned, true);
});

test('typed dates become fuzzy dates and back', () => {
  assert.deepEqual(L.parseFuzzyText('2024-03-15'), { value: '2024-03-15', precision: 'day' });
  assert.deepEqual(L.parseFuzzyText('2024-03'), { value: '2024-03', precision: 'month' });
  assert.deepEqual(L.parseFuzzyText(' 2024 '), { value: '2024', precision: 'year' });
  assert.deepEqual(L.parseFuzzyText('last summer'), { precision: 'unknown', text: 'last summer' });
  assert.equal(L.parseFuzzyText('  '), undefined);
  assert.equal(L.fuzzyToText({ value: '2024-03', precision: 'month' }), '2024-03');
  assert.equal(L.fuzzyToText({ precision: 'unknown', text: 'last summer' }), 'last summer');
});

import { readFileSync as _rf } from 'node:fs';
test('version: package.json is MAJOR.MINOR.PATCH and the changelog names it', () => {
  const root = new URL('..', import.meta.url);
  const v = JSON.parse(_rf(new URL('package.json', root), 'utf8')).version;
  assert.match(v, /^\d+\.\d+\.\d+$/);
  assert.ok(_rf(new URL('CHANGELOG.md', root), 'utf8').includes('## App ' + v));
  const w = _rf(new URL('worker/src/index.js', root), 'utf8').match(/WORKER_VERSION = '(\d+\.\d+\.\d+)'/);
  assert.ok(w, 'worker version is MAJOR.MINOR.PATCH');
});

test('map: distances, mercator round trip, nearest, filters, fit', () => {
  const van = { lat: 34.1867, lng: -118.4488 }, dtla = { lat: 34.0522, lng: -118.2437 };
  const d = L.haversineMiles(van, dtla);
  assert.ok(d > 14 && d < 16, String(d));
  assert.equal(L.haversineMiles(van, van), 0);
  for (const z of [3, 9, 14.5]) {
    const w = L.lngLatToWorld(van.lat, van.lng, z), back = L.worldToLngLat(w.x, w.y, z);
    assert.ok(Math.abs(back.lat - van.lat) < 1e-6 && Math.abs(back.lng - van.lng) < 1e-6);
  }
  assert.equal(L.fmtMiles(0.04), 'under 0.1 mi'); assert.equal(L.fmtMiles(2.34), '2.3 mi'); assert.equal(L.fmtMiles(15.6), '16 mi');
  const geo = (ll, a) => ({ ...ll, status: 'ok', for: a });
  const p = {
    a: { id: 'a', address: ' 1 Main St,  Van Nuys ', geo: geo(van, '1 Main St, Van Nuys') },
    b: { id: 'b', address: '2 Spring St, LA', geo: geo(dtla, '2 Spring St, LA'), stayConnected: true },
    c: { id: 'c', address: '3 Old Rd, X', geo: geo(van, 'a different old address') },   // stale
    d: { id: 'd', address: '4 Bad Rd, X', geo: { status: 'notfound', for: '4 Bad Rd, X' } },
    e: { id: 'e' },
  };
  assert.deepEqual(['a', 'b', 'c', 'd', 'e'].map((k) => L.geoStatus(p[k])), ['ok', 'ok', 'pending', 'notfound', 'none']);
  assert.deepEqual(['a', 'b', 'c', 'd', 'e'].map((k) => L.needsGeocode(p[k])), [false, false, true, false, false]);
  assert.deepEqual(L.mappedPeople(p).map((x) => x.id).sort(), ['a', 'b']);
  const near = L.nearestPeople(L.mappedPeople(p), dtla);
  assert.deepEqual(near.map((x) => x.p.id), ['b', 'a']);
  assert.deepEqual(L.mapFilter(Object.values(p), 'stay', {}).map((x) => x.id), ['b']);
  const settings = {}; const now = T('2026-12-09');
  const ints = { i1: { id: 'i1', personId: 'a', typeId: 'text', initiator: 'me', twoWay: false, when: { value: '2026-12-01', precision: 'day' } } };
  const over = L.mapFilter([p.a, p.b], 'overdue', { interactions: ints, settings, now }).map((x) => x.id);
  assert.deepEqual(over, ['b']);   // a was contacted 8 days ago; b never
  const v = L.fitView([van, dtla], 320, 320);
  assert.ok(v.z > 8 && v.z < 13);
  assert.equal(L.fitView([van], 320, 320).z, 13);
});

test('map: addresses are imported, but never in search text or the assistant roster', () => {
  const plan = planFrom({ people: [{ ref: 't1', action: 'create', fields: { name: { first: 'Dana', last: 'Test' }, headline: 'Baker', address: '12 Test Ln, Burbank, CA 91505' } }] });
  assert.equal(plan.entries[0].fields.address, '12 Test Ln, Burbank, CA 91505');
  const res = L.applyImport(plan, {}, ctx0());
  const person = Object.values(res.people)[0];
  assert.equal(person.address, '12 Test Ln, Burbank, CA 91505');
  assert.equal(L.geoStatus(person), 'pending');
  assert.ok(!L.personSearchText(person).toLowerCase().includes('burbank'));
  assert.ok(!JSON.stringify(L.buildRoster(res.people, {}, {})).includes('Burbank'));
  // an update fills a missing address but never overwrites an existing one
  const bare = L.newPerson({ name: { first: 'Dana', last: 'Test' } });
  let r = L.applyImport(plan, { t1: { mode: 'update', personId: bare.id } }, { ...ctx0(), people: { [bare.id]: bare } });
  assert.equal(r.people[bare.id].address, '12 Test Ln, Burbank, CA 91505');
  const has = { ...bare, address: '1 Old St, Reseda, CA' };
  r = L.applyImport(plan, { t1: { mode: 'update', personId: bare.id } }, { ...ctx0(), people: { [bare.id]: has } });
  assert.equal((r.people[bare.id] || has).address, '1 Old St, Reseda, CA');
});

test('addresses: lines are tidied; the geocoder gets one line', () => {
  assert.equal(L.cleanAddress('  123  Main St \n\n Van Nuys,  CA 91401  '), '123 Main St\nVan Nuys, CA 91401');
  assert.equal(L.addressOneLine('123 Main St,\nVan Nuys, CA 91401'), '123 Main St, Van Nuys, CA 91401');
  const p = { address: '1 A St\nX, CA 90000', geo: { status: 'ok', lat: 1, lng: 2, for: '1 A St\nX, CA 90000' } };
  assert.equal(L.geoStatus(p), 'ok');
  assert.equal(L.geoStatus({ ...p, address: '1 A St\nY, CA 90000' }), 'pending');
});

test('study: sets are unions of people; due-and-new skips recent cards; limit and all work', () => {
  const mk = (first, createdAt, gid) => ({ ...L.newPerson({ name: { first, last: 'T' }, photos: [{ id: 'ph_' + first, isPrimary: true }], headline: 'h ' + first, groupIds: gid ? [gid] : [] }), createdAt });
  const a = mk('A', '2026-01-01T00:00:00Z', 'g1'), b = mk('B', '2026-02-01T00:00:00Z'), c = mk('C', '2026-03-01T00:00:00Z', 'g1');
  const people = { [a.id]: a, [b.id]: b, [c.id]: c };
  assert.deepEqual([...L.studyPeople(['everyone'], people, {}, {})].sort(), [a.id, b.id, c.id].sort());
  assert.deepEqual([...L.studyPeople(['group:g1'], people, {}, {})].sort(), [a.id, c.id].sort());
  assert.deepEqual([...L.studyPeople([], people, {}, {})].length, 3);
  const ints = { i1: { id: 'i1', personId: a.id, typeId: 'text', initiator: 'me', when: { value: '2026-12-01', precision: 'day' } }, i2: { id: 'i2', personId: c.id, typeId: 'text', initiator: 'me', when: { value: '2026-11-01', precision: 'day' } } };
  const sel = L.studyPeople(['contact'], people, ints, {});
  assert.equal(sel.size, 3);   // only 3 people exist, all fit in the 20
  const all = L.buildDeck(people, {}, { mode: 'all' });
  assert.equal(all.cards.length, all.total); assert.ok(all.total >= 6);
  const now = Date.parse('2026-12-09');
  const first = all.cards[0];
  const reviews = { [first.id]: { due: new Date(now + 5 * 86400000).toISOString() } };   // remembered, due in 5 days
  const due = L.buildDeck(people, reviews, { mode: 'due', now });
  assert.equal(due.cards.length, all.total - 1); assert.ok(!due.cards.some((x) => x.id === first.id));
  assert.equal(L.buildDeck(people, reviews, { mode: 'due', now, limit: 2 }).cards.length, 2);
  assert.equal(L.buildDeck(people, {}, { mode: 'all', only: new Set([b.id]) }).cards.every((x) => x.personId === b.id), true);
  const overdue = { [first.id]: { due: new Date(now - 86400000).toISOString() } };
  assert.equal(L.buildDeck(people, overdue, { mode: 'due', now }).cards[0].id, first.id);   // overdue cards come first
});

test('study: one card per person by default; extra questions are optional', () => {
  const p = L.newPerson({ name: { first: 'Q', last: 'T' }, photos: [{ id: 'ph_q', isPrimary: true }], headline: 'Baker', howMet: { how: 'College friend' }, memorableThings: [{ id: 't1', text: 'a joke', kind: 'joke' }] });
  const kinds = (extra) => L.cardsForPerson(p, extra).map((c) => c.type).sort();
  assert.deepEqual(kinds(false), ['face_to_name', 'thing_to_person']);
  assert.deepEqual(kinds(true), ['face_to_how_met', 'face_to_name', 'face_to_work', 'name_to_face', 'thing_to_person']);
  assert.equal(L.buildDeck({ [p.id]: p }, {}, { mode: 'all' }).total, 5);   // default keeps every question type
  assert.equal(L.buildDeck({ [p.id]: p }, {}, { mode: 'all', extra: false }).total, 2);
});

test('briefing: built from saved data; the card exists only when there is something to recall', () => {
  const p = L.newPerson({ name: { first: 'B', last: 'T' }, photos: [{ id: 'ph_b', isPrimary: true }], howMet: { how: 'Class', where: 'UCLA' }, memoryCues: [{ id: 'c', text: 'Red hat', kind: 'visual' }],
    workingOn: [{ id: 'w1', text: 'A new show' }, { id: 'w2', text: 'Something private', private: true }], reconnectIdeas: [{ id: 'r1', text: 'Ask about the show', status: 'open' }, { id: 'r2', text: 'Old idea', status: 'done' }] });
  const its = [
    { id: 'i1', personId: p.id, typeId: 'in_person', initiator: 'mutual', twoWay: true, when: { value: '2026-11-01', precision: 'day' }, note: 'Coffee' },
    { id: 'i2', personId: p.id, typeId: 'text', initiator: 'me', when: { value: '2026-12-01', precision: 'day' }, note: 'Secret chat', private: true },
    { id: 'i3', personId: p.id, typeId: 'liked_post', initiator: 'me', when: { value: '2026-12-08', precision: 'day' } },
  ];
  const b = L.personBrief(p, its, {});
  assert.equal(b.last.note, 'Secret chat'); assert.equal(b.last.private, true);   // newest real contact; the like (passive) is ignored
  assert.deepEqual(b.workingOn.map((x) => x.private), [false, true]);
  assert.deepEqual(b.ideas.map((x) => x.text), ['Ask about the show']);   // done ideas are left out
  assert.equal(b.howMet, 'Class · UCLA'); assert.deepEqual(b.cues, ['Red hat']);
  const people = { [p.id]: p };
  assert.ok(!L.buildDeck(people, {}, { mode: 'all' }).cards.some((c) => c.type === 'briefing'));          // no interactions passed: no briefing card
  const withData = L.buildDeck(people, {}, { mode: 'all', interactions: Object.fromEntries(its.map((i) => [i.id, i])), settings: {} });
  assert.equal(withData.cards.filter((c) => c.type === 'briefing').length, 1);
  const bare = L.newPerson({ name: { first: 'N', last: 'T' }, photos: [{ id: 'ph_n', isPrimary: true }] });
  assert.ok(!L.buildDeck({ [bare.id]: bare }, {}, { mode: 'all', interactions: {}, settings: {} }).cards.some((c) => c.type === 'briefing'));   // nothing to recall
});

test('study: chosen people are part of the set; deleted or merged people are ignored', () => {
  const a = L.newPerson({ name: { first: 'A', last: 'T' } }), b = L.newPerson({ name: { first: 'B', last: 'T' } }), m = { ...L.newPerson({ name: { first: 'M' } }), mergedInto: a.id };
  const people = { [a.id]: a, [b.id]: b, [m.id]: m };
  assert.deepEqual([...L.studyPeople(['person:' + b.id], people, {}, {})], [b.id]);
  assert.deepEqual([...L.studyPeople(['person:' + a.id, 'person:' + b.id, 'person:' + m.id, 'person:p_gone'], people, {}, {})].sort(), [a.id, b.id].sort());
});

test('themes: template applies theme before paint; CSS defines every preset and dark', () => {
  const t = _rf(new URL('../src/index.template.html', import.meta.url), 'utf8');
  const c = _rf(new URL('../src/styles.css', import.meta.url), 'utf8');
  assert.ok(t.includes('applyTheme') && t.includes('id="theme-color"'));
  for (const k of ['espresso', 'paper', 'terra']) assert.ok(c.includes(`data-preset=${k}]`), k);
  assert.ok(c.includes(':root[data-theme=dark]') && c.includes('data-theme=auto'));
});

// ── photos that arrive with an import (from an assistant) ──
const b64 = (bytes) => Buffer.from(bytes).toString('base64');
const JPG = b64([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 5, 6, 7, 8]), PNG = b64([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const photoPlan = (photo, extra = {}) => planFrom({ people: [{ ref: 't', fields: { name: { first: 'Jorge' }, headline: 'Friend', photo }, ...extra }] });

test('import photos: JPEG/PNG kept (prefix and whitespace tidied); too big, not base64, or not an image are dropped with a warning', () => {
  let w = [];
  let e = L.normalizeImport({ schema: 'relationship-app-import', people: [{ ref: 'a', fields: { name: { first: 'A' }, headline: 'x', photo: { data: 'data:image/jpeg;base64,' + JPG.slice(0, 8) + '\n' + JPG.slice(8), caption: '  Profile  ' } } }] }, (m) => w.push(m)).entries[0];
  assert.equal(e.photo.data, JPG); assert.equal(e.photo.mime, 'image/jpeg'); assert.equal(e.photo.caption, 'Profile'); assert.equal(w.length, 0);
  assert.equal(photoPlan({ data: PNG }).entries[0].photo.mime, 'image/png');
  w = [];
  for (const bad of [{ data: 'x'.repeat(80_001) }, { data: 'not base64!!' }, { data: b64([1, 2, 3, 4, 5, 6]) }, { data: 5 }, 'nope', { data: '' }]) {
    const en = L.normalizeImport({ schema: 'relationship-app-import', people: [{ ref: 'a', fields: { name: { first: 'A' }, headline: 'x', photo: bad } }] }, (m) => w.push(m)).entries[0];
    assert.equal(en.photo, undefined, JSON.stringify(bad).slice(0, 40));
  }
  assert.equal(w.length, 3);   // too big, not base64, not an image get a note on the review screen; junk that isn't even {data} is ignored quietly
  assert.equal(photoPlan({ data: JPG }).entries[0].fields.photo, undefined);   // photo is never copied into the person's fields
});

test('import photos: a new person gets the photo as their main photo; the changeset records it and undo hands back the id to delete', () => {
  const plan = photoPlan({ data: JPG, caption: 'Profile photo' });
  assert.equal(L.photoWillApply(plan.entries[0], { mode: 'create' }, {}), true);
  const r = L.applyImport(plan, { t: { mode: 'create' } }, ctx0(), { photoIds: { t: { id: 'ph_abc123def456', width: 300, height: 400 } } });
  const p = Object.values(r.people)[0];
  assert.deepEqual(p.photos.map((x) => [x.id, x.isPrimary, x.width, x.height, x.caption]), [['ph_abc123def456', true, 300, 400, 'Profile photo']]);
  assert.deepEqual(L.primaryPhoto(p).id, 'ph_abc123def456');
  assert.deepEqual(r.changeset.changes[0].photos, ['ph_abc123def456']);
  const u = L.undoChangeset(r.changeset, { people: r.people, interactions: r.interactions, groups: r.groups });
  assert.equal(u.remove.people.length, 1); assert.deepEqual(u.photos, ['ph_abc123def456']);
  // without an uploaded photo (the device couldn't store it), the person is still created, just with no photo
  const r2 = L.applyImport(plan, {}, ctx0());
  assert.equal(Object.values(r2.people)[0].photos, undefined); assert.equal(r2.changeset.changes[0].photos, undefined);
});

test('import photos: for an existing person, the photo is added only if they have none or she chooses to replace; the old one stays; undo restores it', () => {
  const none = L.newPerson({ name: { first: 'Jorge' } });
  const has = L.newPerson({ name: { first: 'Jorge' }, photos: [{ id: 'ph_old000000001', isPrimary: true, addedAt: 'x' }] });
  const plan = photoPlan({ data: JPG });
  const e = plan.entries[0], ids = { t: { id: 'ph_new000000002', width: 200, height: 225 } };
  // no photo yet → added as main
  assert.equal(L.photoWillApply(e, { mode: 'update', personId: none.id }, { [none.id]: none }), true);
  let r = L.applyImport(plan, { t: { mode: 'update', personId: none.id } }, { ...ctx0(), people: { [none.id]: none } }, { photoIds: ids });
  assert.deepEqual(r.people[none.id].photos.map((x) => [x.id, x.isPrimary]), [['ph_new000000002', true]]);
  // already has one → not applied unless replace.photo
  const ctx = { ...ctx0(), people: { [has.id]: has } };
  assert.equal(L.photoWillApply(e, { mode: 'update', personId: has.id }, ctx.people), false);
  r = L.applyImport(plan, { t: { mode: 'update', personId: has.id } }, ctx, { photoIds: ids });
  assert.deepEqual(r.people[has.id].photos.map((x) => x.id), ['ph_old000000001']);   // the photo list is untouched (only the empty headline was filled in)
  assert.ok(!r.changeset.changes[0].photos);
  assert.equal(L.photoWillApply(e, { mode: 'update', personId: has.id, replace: { photo: true } }, ctx.people), true);
  r = L.applyImport(plan, { t: { mode: 'update', personId: has.id, replace: { photo: true } } }, ctx, { photoIds: ids });
  assert.deepEqual(r.people[has.id].photos.map((x) => [x.id, x.isPrimary]), [['ph_old000000001', false], ['ph_new000000002', true]]);
  const u = L.undoChangeset(r.changeset, { people: r.people, interactions: {}, groups: {} });
  assert.deepEqual(u.people[has.id].photos.map((x) => [x.id, x.isPrimary]), [['ph_old000000001', true]]);
  assert.deepEqual(u.photos, ['ph_new000000002']);
  // if she changed the photos since, undo leaves them alone and does not delete the new bytes
  const later = { ...r.people[has.id], photos: [...r.people[has.id].photos, { id: 'ph_later0000003', addedAt: 'y' }] };
  const u2 = L.undoChangeset(r.changeset, { people: { [has.id]: later }, interactions: {}, groups: {} });
  assert.deepEqual(u2.photos, []); assert.ok(u2.kept.some((k) => k.path === 'photos'));
});

test('import photos: skipped entries, an unticked photo, or a missing upload never save a photo', () => {
  const plan = photoPlan({ data: JPG }), e = plan.entries[0];
  assert.equal(L.photoWillApply(e, { mode: 'skip' }, {}), false);
  assert.equal(L.photoWillApply(e, { mode: 'create', dropItems: { 'photo:0': true } }, {}), false);
  assert.equal(L.photoWillApply({ ...e, photo: undefined }, { mode: 'create' }, {}), false);
  const r = L.applyImport(plan, { t: { mode: 'create', dropItems: { 'photo:0': true } } }, ctx0(), { photoIds: { t: { id: 'ph_x00000000004' } } });
  assert.equal(Object.values(r.people)[0].photos, undefined);
  assert.equal(L.photoWillApply(e, { mode: 'update', personId: 'p_missing' }, {}), false);
});

test('import photos: the bytes round-trip to a Blob of the right type', async () => {
  const bl = L.importPhotoBlob({ data: JPG, mime: 'image/jpeg' });
  assert.equal(bl.type, 'image/jpeg'); assert.deepEqual([...new Uint8Array(await bl.arrayBuffer())], [0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 5, 6, 7, 8]);
});

test('import photos: a waiting (inbox) photo and its source survive cleaning; junk is dropped; the crop square stays inside the picture', () => {
  const id = 'in_' + 'b'.repeat(24);
  assert.deepEqual(L.cleanImportPhoto({ inbox: id, source: 'https://a.example/x.jpg', caption: 'IMDb' }), { inbox: id, caption: 'IMDb', source: 'https://a.example/x.jpg' });
  assert.equal(L.cleanImportPhoto({ inbox: '../x' }), undefined);
  assert.equal(L.cleanImportPhoto({ inbox: id, source: 'javascript:alert(1)' }).source, undefined);
  assert.deepEqual(L.cropSquare(400, 600), { sx: 0, sy: 40, size: 400 });
  assert.deepEqual(L.cropSquare(600, 400, { x: 1, y: 1, zoom: 2 }), { sx: 400, sy: 200, size: 200 });
  assert.deepEqual(L.cropSquare(100, 100, { x: 0, y: 0, zoom: 99 }), { sx: 0, sy: 0, size: 20 });
});
