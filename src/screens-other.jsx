// Review (flashcards), groups, import from ChatGPT, and More (settings, backup, account).

// ───────────── Review ─────────────
// Study: a setup screen (who, which cards, how many), then one card at a time, then a summary.
// The running session is kept here so switching tabs and coming back does not lose it.
const studyMemo = { session: null };
const STUDY_DEFAULT = { who: ['everyone'], mode: 'due', count: 15, all: false, extra: true };

function ReviewScreen({ only, mode: onlyMode, title }) {
  const D = useData();
  const [setup, setSetup] = useStorage(lsKey('study_setup'), STUDY_DEFAULT);
  const [session, setSessionState] = useState(only ? null : studyMemo.session);
  const setSession = (v) => setSessionState((prev) => { const next = typeof v === 'function' ? v(prev) : v; if (!only) studyMemo.session = next; return next; });
  const before = useRef({});   // review state from before this session, so re-rating a card never counts twice
  const defaultSize = (D.settings && D.settings.reviewSessionSize) || 15;
  const back = only ? D.back : null;

  const start = (sel, limit, mode, extra = setup.extra !== false) => {
    const people = studyPeople(sel, D.people, D.interactions, D.settings);
    const deck = buildDeck(D.people, D.reviews, { only: only ? new Set(only) : people, mode, limit, extra, interactions: D.interactions, settings: D.settings });
    before.current = {};
    setSession({ cards: deck.cards, idx: 0, shown: false, results: {}, setup: { sel, limit, mode, extra } });
  };
  useEffect(() => { if (only && !session) start(['everyone'], onlyMode === 'all' ? null : defaultSize, onlyMode || 'due', true); }, []);

  if (!session) return <StudySetup setup={setup} setSetup={setSetup} start={start} />;
  const { cards, idx, shown, results } = session;
  const end = () => { if (only) D.back(); else setSession(null); };
  const stats = Object.values(results).reduce((t, r) => ({ ...t, [r]: t[r] + 1 }), { easy: 0, struggled: 0, forgot: 0 });
  const rated = Object.keys(results).length;

  if (!cards.length || idx >= cards.length) {
    const empty = !cards.length;
    return (
      <div className="screen study"><Header title={title || 'Study'} onBack={back} />
        <div className="study-done">
          {empty ? <><h2>Nothing to study here yet</h2><p className="muted">Cards need a photo and a name. Add photos, or pick a different set.</p></>
            : <><div className="study-big">✓</div><h2>Session complete</h2>
              <p className="muted">{rated} of {cards.length} cards rated</p>
              <div className="tally"><span className="t-easy">{stats.easy}<small>Easy</small></span><span className="t-struggled">{stats.struggled}<small>Struggled</small></span><span className="t-forgot">{stats.forgot}<small>Forgot</small></span></div></>}
          <div className="study-actions">
            {!empty && <button className="btn" onClick={() => start(session.setup.sel, session.setup.limit, session.setup.mode, session.setup.extra)}>Study again</button>}
            <button className="btn ghost" onClick={end}>{only ? 'Done' : 'Back to setup'}</button>
          </div>
        </div>
      </div>
    );
  }
  const card = cards[idx];
  const p = D.people[card.personId];
  if (!p) return <div className="screen study"><Header title={title || 'Study'} onBack={back} /><div className="study-done"><p className="muted">This person was deleted.</p><button className="btn" onClick={() => setSession((x) => ({ ...x, idx: x.idx + 1 }))}>Next card</button></div></div>;
  const thing = card.thingId && (p.memorableThings || []).find((t) => t.id === card.thingId);
  const photo = primaryPhoto(p);
  const h = p.howMet || {}, w = p.work || {};
  const gnames = (p.groupIds || []).map((g) => D.groups[g] && D.groups[g].name).filter(Boolean);
  const go = (n) => setSession((x) => ({ ...x, idx: n, shown: false }));
  const flip = () => setSession((x) => ({ ...x, shown: !x.shown }));
  const rate = (result) => {
    if (!(card.id in before.current)) before.current[card.id] = D.reviews[card.id] || null;
    D.recordReview(card, nextReview(before.current[card.id], result));
    setSession((x) => ({ ...x, results: { ...x.results, [card.id]: result }, idx: x.idx + 1, shown: false }));
  };
  const face = <Photo id={photo && photo.id} variant="full" className="fc-photo" />;
  let front, backSide;
  if (card.type === 'face_to_name') {
    const richBack = session.setup.extra === false;
    const job = [w.title || w.profession, w.company].filter(Boolean).join(' at '), met = [h.how, h.where].filter(Boolean).join(' · ');
    front = face;
    backSide = <><h2>{fullName(p) || displayName(p)}</h2>{p.name && p.name.pronunciation && <div className="muted">say: {p.name.pronunciation}</div>}{p.headline && <div>{p.headline}</div>}{richBack && job && job !== p.headline && <div>{job}</div>}{richBack && met && met !== p.headline && <div className="muted">Met: {met}{h.when && fmtFuzzy(h.when) ? ' · ' + fmtFuzzy(h.when) : ''}</div>}{richBack && (p.memoryCues || []).slice(0, 3).map((c) => <div key={c.id} className="muted">{c.text}</div>)}</>;
  }
  else if (card.type === 'briefing') { front = <>{face}<h2>{displayName(p)}</h2></>; backSide = <BriefBody brief={personBrief(p, interactionsOf(p.id, D.interactions), D.settings)} />; }
  else if (card.type === 'face_to_work') { front = face; backSide = <><h2>{[w.title || w.profession, w.company].filter(Boolean).join(' at ') || p.headline}</h2>{p.headline && (w.title || w.profession || w.company) && <div className="muted">{p.headline}</div>}<div className="muted">{displayName(p)}</div></>; }
  else if (card.type === 'face_to_how_met') { front = face; backSide = <><h2>{[h.how, h.where].filter(Boolean).join(' · ')}</h2>{h.when && fmtFuzzy(h.when) && <div className="muted">{fmtFuzzy(h.when)}</div>}<div className="muted">{displayName(p)}</div></>; }
  else if (card.type === 'name_to_face') { front = <h2 className="bigname">{fullName(p)}</h2>; backSide = <>{face}{(p.memoryCues || []).map((c) => <div key={c.id} className="muted">{c.text}</div>)}</>; }
  else { front = <PrivateBlur on={!!(thing && thing.private)}><h2 className="bigname">“{thing && thing.text}”</h2></PrivateBlur>; backSide = <>{face}<h2>{displayName(p)}</h2></>; }
  const prior = results[card.id];
  return (
    <div className="screen study">
      <Header title={title || 'Study'} onBack={back} right={<button className="btn small ghost" onClick={end}>End</button>} sub={`Card ${idx + 1} of ${cards.length}`} />
      <div className="study-progress" role="progressbar" aria-valuemin={0} aria-valuemax={cards.length} aria-valuenow={idx}><div style={{ width: (idx / cards.length) * 100 + '%' }} /></div>
      <div className="fc-nav"><button className="btn small ghost" disabled={idx === 0} onClick={() => go(idx - 1)}>‹ Back</button><span className="muted small">{rated} rated</span><button className="btn small ghost" onClick={() => go(idx + 1)}>Skip ›</button></div>
      <div className="fc-stage">
        <div className={'fc-card' + (shown ? ' flipped' : '')} onClick={flip} role="button" aria-label={shown ? 'Card back. Tap to flip.' : 'Card front. Tap to flip.'} data-testid="flashcard">
          <div className="fc-face fc-front"><div className="fc-tag">{CARD_LABELS[card.type]}</div><div className="fc-body">{front}</div><div className="fc-hint">Tap to reveal</div></div>
          <div className="fc-face fc-back"><div className="fc-tag">{gnames[0] || 'Answer'}</div><div className="fc-body">{backSide}</div><div className="fc-hint">Tap to flip back</div></div>
        </div>
      </div>
      {prior && <div className="muted small center-text">You marked this “{prior}” earlier. Rate again, or use Back and Skip to move on.</div>}
      <div className="answers">
        <button className={'btn rate forgot' + (prior === 'forgot' ? ' ring' : '')} disabled={!shown} onClick={() => rate('forgot')}>Forgot</button>
        <button className={'btn rate struggled' + (prior === 'struggled' ? ' ring' : '')} disabled={!shown} onClick={() => rate('struggled')}>Struggled</button>
        <button className={'btn rate easy' + (prior === 'easy' ? ' ring' : '')} disabled={!shown} onClick={() => rate('easy')}>Easy</button>
      </div>
      <div className="center-text"><button className="link" onClick={() => D.go({ name: 'person', id: p.id })}>Open {displayName(p)}’s profile</button></div>
    </div>
  );
}

function StudySetup({ setup, setSetup, start }) {
  const D = useData();
  const groups = Object.values(D.groups).filter((g) => g && !g.mergedInto).sort((a, b) => a.name.localeCompare(b.name));
  const tiles = [['everyone', 'Everyone'], ['recent', 'Recently added'], ['contact', 'Longest since contact'], ...groups.map((g) => ['group:' + g.id, g.name])];
  const valid = new Set(tiles.map((t) => t[0]));
  const [choosing, setChoosing] = useState(false);
  const who = (setup.who || []).filter((k) => valid.has(k) || (k.startsWith('person:') && D.people[k.slice(7)] && !D.people[k.slice(7)].mergedInto)); const sel = who.length ? who : ['everyone'];
  const chosen = sel.filter((k) => k.startsWith('person:'));
  const mode = setup.mode === 'all' ? 'all' : 'due';
  const extra = setup.extra !== false;
  const deckOpts = { interactions: D.interactions, settings: D.settings };
  const countFor = (keys) => buildDeck(D.people, D.reviews, { only: studyPeople(keys, D.people, D.interactions, D.settings), mode, extra, ...deckOpts }).cards.length;
  const total = countFor(sel);
  const n = setup.all ? total : Math.max(1, Math.min(setup.count || 15, total || 1));
  const toggle = (k) => { const on = sel.includes(k); let next = on ? sel.filter((x) => x !== k) : [...sel, k]; if (!next.length) next = ['everyone']; setSetup({ ...setup, who: next }); };
  const anyCards = buildDeck(D.people, D.reviews, { mode: 'all', extra, ...deckOpts }).total;
  return (
    <div className="screen study"><Header title="Study" sub="Choose who to practice" />
      {anyCards === 0 ? <div className="empty"><h2>No cards yet</h2><p>Cards appear for people who have a photo and a name. Add photos to the people you want to remember.</p></div> : <>
        <Section title="1. Who">
          <div className="tiles">{tiles.map(([k, label]) => { const c = countFor([k]); const on = sel.includes(k);
            const why = c > 0 ? '' : (buildDeck(D.people, D.reviews, { only: studyPeople([k], D.people, D.interactions, D.settings), mode: 'all', extra, ...deckOpts }).total > 0 ? 'Nothing due. Try All cards.' : 'No cards: people need a photo and a name.');
            return (
            <button key={k} className={'set-tile' + (on ? ' on' : '')} aria-pressed={on} disabled={c === 0 && !on} onClick={() => toggle(k)}><span className="st-name">{label}</span><span className="st-count">{c} {c === 1 ? 'card' : 'cards'}</span>{why && <span className="st-why">{why}</span>}</button>); })}</div>
          <div className="tiles" style={{ marginTop: 8 }}><button className={'set-tile' + (chosen.length ? ' on' : '')} aria-pressed={chosen.length > 0} onClick={() => setChoosing(true)}><span className="st-name">Choose people…</span><span className="st-count">{chosen.length ? chosen.length + ' chosen · ' + countFor(chosen) + ' cards' : 'Pick by name'}</span></button></div>
          <div className="hint">Pick one or more. Recently added and Longest since contact each use 20 people.</div>
          {choosing && <ChoosePeople chosen={chosen} onClose={() => setChoosing(false)} onDone={(ids) => { const rest = sel.filter((k) => !k.startsWith('person:') && !(ids.length && k === 'everyone')); const next = [...rest, ...ids.map((i) => 'person:' + i)]; setSetup({ ...setup, who: next.length ? next : ['everyone'] }); setChoosing(false); }} cardCount={(id) => buildDeck(D.people, D.reviews, { only: new Set([id]), mode, extra, ...deckOpts }).cards.length} />}
        </Section>
        <Section title="2. Which cards">
          <div className="seg"><button className={mode === 'due' ? 'on' : ''} onClick={() => setSetup({ ...setup, mode: 'due' })}>Due and new</button><button className={mode === 'all' ? 'on' : ''} onClick={() => setSetup({ ...setup, mode: 'all' })}>All cards</button></div>
          <div className="hint">“Due and new” skips cards you remembered recently.</div>
        </Section>
        <Section title="Card style">
          <div className="seg"><button className={extra ? 'on' : ''} onClick={() => setSetup({ ...setup, extra: true })}>All question types</button><button className={!extra ? 'on' : ''} onClick={() => setSetup({ ...setup, extra: false })}>One per person</button></div>
          <div className="hint">All question types: who is this, what do they do, how did you meet, and name-to-photo. One per person: a single photo card whose back shows everything.</div>
        </Section>
        <Section title="3. How many">
          <div className="count-row">
            <input type="number" min="1" max={Math.max(1, total)} value={setup.all ? total : n} disabled={setup.all || total === 0} aria-label="Number of cards" onChange={(e) => setSetup({ ...setup, count: Math.max(1, Math.min(total || 1, parseInt(e.target.value, 10) || 1)) })} />
            <button className={'btn ghost' + (setup.all ? ' on' : '')} onClick={() => setSetup({ ...setup, all: !setup.all })}>All ({total})</button>
          </div>
        </Section>
        {total === 0 ? <div className="banner">Nothing to study in this set right now. Try “All cards”, or pick more people.</div>
          : <button className="btn big full" onClick={() => start(sel, setup.all ? null : n, mode, extra)}>Begin study session — {n} {n === 1 ? 'card' : 'cards'}</button>}
      </>}
    </div>
  );
}
// Private items are shown blurred until tapped, because cards may be reviewed in public.
function PrivateBlur({ on, children }) {
  const [open, setOpen] = useState(false);
  if (!on || open) return children;
  return <div className="blur-wrap" onClick={(e) => { e.stopPropagation(); setOpen(true); }}><div className="blurred">{children}</div><div className="blur-hint">Private · tap to show</div></div>;
}

// ───────────── Groups ─────────────
function GroupsScreen() {
  const D = useData();
  const [name, setName] = useState('');
  const groups = Object.values(D.groups).filter((g) => !g.mergedInto).sort((a, b) => a.name.localeCompare(b.name));
  const counts = useMemo(() => { const c = {}; Object.values(D.people).forEach((p) => (p.groupIds || []).forEach((g) => { c[g] = (c[g] || 0) + 1; })); return c; }, [D.people]);
  const add = () => { const n = name.trim(); if (!n) return; const g = findGroup(D.groups, n) || D.saveGroup({ name: n }); setName(''); D.go({ name: 'group', id: g.id }); };
  return (
    <div className="screen"><Header title="Groups" sub="Classes, projects, venues, events, companies" />
      <div className="row pad"><input value={name} onChange={(e) => setName(e.target.value)} placeholder="New group, e.g. Yoga people" onKeyDown={(e) => e.key === 'Enter' && add()} /><button className="btn small" onClick={add}>Add</button></div>
      {groups.length === 0 ? <div className="empty"><p>Groups help you review everyone connected to a place or event before you go.</p></div> :
        <ul className="rows">{groups.map((g) => <li key={g.id} onClick={() => D.go({ name: 'group', id: g.id })}><div className="rowtext"><div className="rn">{g.name}</div><div className="rs">{g.type || ''}{g.recurring ? ` · ${g.recurring}` : ''}</div></div><span className="count">{counts[g.id] || 0}</span></li>)}</ul>}
    </div>
  );
}
function GroupScreen({ id }) {
  const D = useData();
  const g = D.groups[id];
  const [hideNames, setHideNames] = useState(false);
  const [reveal, setReveal] = useState({});
  const [editing, setEditing] = useState(false);
  const [adding, setAdding] = useState(false);
  if (!g) return <div className="screen"><Header title="Not found" onBack={D.back} /></div>;
  const members = Object.values(D.people).filter((p) => !p.mergedInto && (p.groupIds || []).includes(id)).sort((a, b) => displayName(a).localeCompare(displayName(b)));
  return (
    <div className="screen"><Header title={g.name} onBack={D.back} right={<button className="btn small ghost" onClick={() => setEditing(true)}>Edit</button>} sub={[g.type, g.recurring, g.location].filter(Boolean).join(' · ')} />
      {g.notes && <div className="pad muted prewrap">{g.notes}</div>}
      <div className="row pad">
        <button className="btn" onClick={() => D.go({ name: 'review', only: members.map((m) => m.id), title: g.name })} disabled={!members.length}>Quiz these faces</button>
        <label className="inline"><input type="checkbox" checked={hideNames} onChange={(e) => { setHideNames(e.target.checked); setReveal({}); }} /> Hide names</label>
        <button className="btn small ghost" onClick={() => setAdding(true)}>Add people</button>
      </div>
      {members.length === 0 ? <div className="empty"><p>No one in this group yet.</p></div> :
        <div className="grid">{members.map((p) => (
          <button key={p.id} className="tile" onClick={() => (hideNames && !reveal[p.id] ? setReveal((r) => ({ ...r, [p.id]: true })) : D.go({ name: 'person', id: p.id }))}>
            <Avatar person={p} size="tile" />
            <div className="tn">{hideNames && !reveal[p.id] ? 'Tap to reveal' : displayName(p)}</div>
            {(!hideNames || reveal[p.id]) && p.headline && <div className="ts">{p.headline}</div>}
          </button>))}</div>}
      {editing && <GroupEditSheet g={g} onClose={() => setEditing(false)} />}
      {adding && <AddMembersSheet g={g} onClose={() => setAdding(false)} />}
    </div>
  );
}
function GroupEditSheet({ g, onClose }) {
  const D = useData();
  const [d, setD] = useState({ name: g.name, type: g.type || '', aliases: (g.aliases || []).join(', '), notes: g.notes || '', location: g.location || '', recurring: g.recurring || '' });
  const save = () => {
    if (!d.name.trim()) return;
    const doc = { ...g, name: d.name.trim(), aliases: d.aliases.split(',').map((s) => s.trim()).filter(Boolean), notes: d.notes, location: d.location, recurring: d.recurring };
    if (d.type) doc.type = d.type; else delete doc.type;
    D.saveGroup(doc); onClose();
  };
  const del = () => { if (!Confirm(`Delete the group “${g.name}”? The people stay; they just aren't in it any more.`)) return; D.deleteGroup(g.id); onClose(); D.back(); };
  return (
    <Sheet title="Edit group" onClose={onClose} footer={<><button className="btn danger ghost" onClick={del}>Delete</button><button className="btn" onClick={save}>Save</button></>}>
      <Field label="Name"><input value={d.name} onChange={(e) => setD({ ...d, name: e.target.value })} /></Field>
      <Field label="Kind (optional)"><select value={d.type} onChange={(e) => setD({ ...d, type: e.target.value })}><option value="">—</option>{['class', 'project', 'venue', 'event', 'company', 'other'].map((t) => <option key={t}>{t}</option>)}</select></Field>
      <Field label="Other names (comma separated)" hint="Helps imports match “Comedy Dynamics Inc” to “Comedy Dynamics”."><input value={d.aliases} onChange={(e) => setD({ ...d, aliases: e.target.value })} /></Field>
      <Field label="Where"><input value={d.location} onChange={(e) => setD({ ...d, location: e.target.value })} /></Field>
      <Field label="How often"><input value={d.recurring} onChange={(e) => setD({ ...d, recurring: e.target.value })} placeholder="weekly, monthly…" /></Field>
      <Field label="Notes"><textarea rows="3" value={d.notes} onChange={(e) => setD({ ...d, notes: e.target.value })} /></Field>
    </Sheet>
  );
}
function AddMembersSheet({ g, onClose }) {
  const D = useData();
  const [q, setQ] = useState('');
  const list = searchPeople(D.people, D.groups, q).sort((a, b) => displayName(a).localeCompare(displayName(b)));
  const toggle = (p) => { const has = (p.groupIds || []).includes(g.id); D.savePerson({ ...p, groupIds: has ? p.groupIds.filter((x) => x !== g.id) : [...(p.groupIds || []), g.id] }); };
  return (
    <Sheet title={`People in ${g.name}`} onClose={onClose} footer={<button className="btn" onClick={onClose}>Done</button>}>
      <input type="search" placeholder="Search people" value={q} onChange={(e) => setQ(e.target.value)} />
      <ul className="rows">{list.map((p) => <li key={p.id} onClick={() => toggle(p)}><Avatar person={p} size="sm" /><div className="rowtext"><div className="rn">{displayName(p)}</div></div><span className={'check' + ((p.groupIds || []).includes(g.id) ? ' on' : '')}>{(p.groupIds || []).includes(g.id) ? '✓' : ''}</span></li>)}</ul>
    </Sheet>
  );
}

// ───────────── Import from ChatGPT ─────────────
function ImportScreen() {
  const D = useData();
  const [text, setText] = useState('');
  const [err, setErr] = useState('');
  const [plan, setPlan] = useState(null);
  const [warns, setWarns] = useState([]);
  const [dec, setDec] = useState({});
  const [cands, setCands] = useState({});
  const [dropped, setDropped] = useState({});   // ref → { 'list:index': true }
  const [replace, setReplace] = useState({});   // ref → { path: true }
  const [addAnyway, setAddAnyway] = useState({});
  const [newTypes, setNewTypes] = useState({});
  const [propId, setPropId] = useState(null);   // the assistant proposal being reviewed, if any
  const check = (override, fromProposal) => {
    const src = typeof override === 'string' ? override : text;
    if (typeof override === 'string') setText(override);
    setPropId(fromProposal || null);
    const r = parseImport(src);
    if (!r.ok) { setErr(r.error); setPlan(null); return; }
    const w = [];
    const pl = normalizeImport(r.data, (m) => w.push(m));
    const c = {}, d = {};
    pl.entries.forEach((e) => { c[e.ref] = matchCandidates(e, D.people); d[e.ref] = defaultDecision(e, c[e.ref]); if (d[e.ref].mode === 'ask') d[e.ref] = { mode: 'create', suggest: d[e.ref].personId }; });
    setErr(''); setPlan(pl); setWarns(w.slice(0, 20)); setCands(c); setDec(d); setDropped({}); setReplace({}); setAddAnyway({}); setNewTypes({});
  };
  // Small fixes before saving: change an entry's fields in the review plan (item indexes stay the same, so unticked items stay unticked).
  const editEntry = (ref, fn) => setPlan((pl) => ({ ...pl, entries: pl.entries.map((e) => (e.ref === ref ? fn(JSON.parse(JSON.stringify(e))) : e)) }));
  const setMode = (ref, mode, personId) => setDec((d) => ({ ...d, [ref]: { ...d[ref], mode, personId: personId || d[ref].personId || d[ref].suggest } }));
  const unknownTypes = useMemo(() => {
    if (!plan) return [];
    const known = new Set(allTypes(D.settings).map((t) => t.id));
    const labels = new Set();
    plan.entries.forEach((e) => e.interactions.forEach((it) => { if (it.type === 'other' && it.otherLabel) labels.add(it.otherLabel); else if (!known.has(it.type) && it.type !== 'other') labels.add(it.otherLabel || it.type); }));
    return [...labels];
  }, [plan, D.settings]);
  const decisionsFor = () => {
    const out = {};
    plan.entries.forEach((e) => { out[e.ref] = { ...dec[e.ref], dropItems: dropped[e.ref] || {}, replace: replace[e.ref] || {} }; });
    return out;
  };
  const [saving, setSaving] = useState(false);
  const [pics, setPics] = useState({});   // ref → { blob } once the photo is loaded, or { error }
  const [crops, setCrops] = useState({});   // ref → { x, y, zoom }
  useEffect(() => {
    let live = true;
    setPics({}); setCrops({});
    ((plan && plan.entries) || []).filter((e) => e.photo).forEach(async (e) => {
      let got;
      try {
        const blob = e.photo.inbox ? await rawGet(`/api/inbox-photos/${e.photo.inbox}`) : importPhotoBlob(e.photo);
        got = blob ? { blob } : { error: 'This photo has expired.' };
      } catch { got = { error: "Couldn't load this photo. Check your connection and reopen the review." }; }
      if (live) setPics((m) => ({ ...m, [e.ref]: got }));
    });
    return () => { live = false; };
  }, [plan && plan.entries.map((e) => (e.photo ? e.ref + (e.photo.inbox || e.photo.data.length) : '')).join('|'), propId]);
  const save = async () => {
    if (saving) return;
    setSaving(true);
    try {
      const names = Object.keys(addAnyway).filter((k) => addAnyway[k]);
      const decisions = decisionsFor();
      if (plan.entries.some((e) => photoWillApply(e, decisions[e.ref], D.people) && !(pics[e.ref] && pics[e.ref].blob))) {
        toast('A photo hasn’t loaded. Wait a moment, or untick “Add this photo” to save without it.');
        return;
      }
      // Photos first: store the bytes on this device (it shrinks them and queues the upload), then the people just point at them.
      const photoIds = {}; let photoFailed = 0;
      for (const e of plan.entries) {
        if (!photoWillApply(e, decisions[e.ref], D.people)) continue;
        try { photoIds[e.ref] = await Photos.add(await cropToSquare(pics[e.ref].blob, crops[e.ref])); } catch { photoFailed++; }
      }
      const res = applyImport(plan, decisions, { people: D.people, groups: D.groups, interactions: D.interactions, settings: D.settings }, { addAnyway: names, newTypes: unknownTypes.filter((l) => newTypes[l]), photoIds });
      D.applyImportResult(res);
      toast(`Imported: ${res.counts.created} new, ${res.counts.updated} updated.` + (photoFailed ? ` ${photoFailed} photo(s) couldn’t be added.` : ''), () => D.undoImport(res.changeset.id));
      if (propId) D.deleteProposal(propId);
      setPlan(null); setText(''); setPropId(null);
    } finally { setSaving(false); }
  };
  const discardProposal = () => {
    if (!propId || !Confirm('Throw this proposal away without saving anything?')) return;
    D.deleteProposal(propId); toast('Proposal discarded.');
    setPlan(null); setText(''); setPropId(null);
  };
  const doneCount = plan ? plan.entries.filter((e) => dec[e.ref] && dec[e.ref].mode !== 'skip').length + Object.values(addAnyway).filter(Boolean).length : 0;
  return (
    <div className="screen"><Header title="Import people" onBack={D.back} />
      {!plan ? (
        <div className="pad">
          {D.waiting.length > 0 && (
            <Section title="Waiting for your approval">
              <ul className="plain">{D.waiting.slice().sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt))).map((p) => (
                <li key={p.id}><b>{(p.data && p.data.sourceLabel) || 'Proposal'}</b> <span className="muted">from {p.from || 'an assistant'} · {p.counts ? p.counts.people : '?'} {p.counts && p.counts.people === 1 ? 'person' : 'people'} · {String(p.createdAt).slice(0, 10)}</span>
                  {p.note && <div className="muted">{p.note}</div>}
                  <div className="row"><button className="btn" onClick={() => check(JSON.stringify(p.data), p.id)}>Review</button>
                    <button className="btn ghost" onClick={() => { if (Confirm('Throw this proposal away?')) D.deleteProposal(p.id); }}>Dismiss</button></div></li>))}</ul>
            </Section>
          )}
          <p className="muted">Paste the JSON ChatGPT gave you (use the code block’s copy button). Nothing is saved until you review it.</p>
          <textarea rows="10" value={text} onChange={(e) => setText(e.target.value)} placeholder='{ "schema": "relationship-app-import", … }' />
          {err && <div className="error">{err}</div>}
          <div className="row"><button className="btn" onClick={() => check()} disabled={!text.trim()}>Review</button></div>
          <RosterBox />
        </div>
      ) : (
        <div className="pad">
          <h2>{plan.sourceLabel}</h2>
          <p className="muted">{plan.entries.length} {plan.entries.length === 1 ? 'person' : 'people'}{plan.skipped.length ? `, ${plan.skipped.length} mentioned but not added` : ''}. Check each one, then save.</p>
          {warns.length > 0 && <details className="warn"><summary>{warns.length} thing(s) were cleaned up</summary><ul>{warns.map((w, i) => <li key={i}>{w}</li>)}</ul></details>}
          {plan.entries.map((e) => <ImportEntry key={e.ref} e={e} edit={(fn) => editEntry(e.ref, fn)} cands={cands[e.ref] || []} dec={dec[e.ref] || { mode: 'create' }} setMode={(m, pid) => setMode(e.ref, m, pid)}
            dropped={dropped[e.ref] || {}} setDropped={(f) => setDropped((d) => ({ ...d, [e.ref]: f(d[e.ref] || {}) }))}
            replace={replace[e.ref] || {}} setReplace={(f) => setReplace((d) => ({ ...d, [e.ref]: f(d[e.ref] || {}) }))} people={D.people} pic={pics[e.ref]} crop={crops[e.ref]} setCrop={(c) => setCrops((m) => ({ ...m, [e.ref]: c }))} />)}
          {plan.skipped.length > 0 && (
            <Section title="Mentioned, not added"><ul className="plain">{plan.skipped.map((s) => <li key={s.name}><b>{s.name}</b> <span className="muted">{s.reason}</span>
              <label className="inline"><input type="checkbox" checked={!!addAnyway[s.name]} onChange={(e) => setAddAnyway((a) => ({ ...a, [s.name]: e.target.checked }))} /> Add anyway</label></li>)}</ul></Section>
          )}
          {unknownTypes.length > 0 && <Section title="New kinds of interaction"><div className="muted">These didn’t match any type you have. Tick to create a type; otherwise they’re saved as “Other” with the name kept.</div>{unknownTypes.map((l) => <label key={l} className="inline"><input type="checkbox" checked={!!newTypes[l]} onChange={(e) => setNewTypes((n) => ({ ...n, [l]: e.target.checked }))} /> Create “{l}”</label>)}</Section>}
          <div className="row center sticky">
            {doneCount > 0 || !propId
              ? <button className="btn" onClick={save} disabled={!doneCount || saving}>{saving ? 'Saving…' : doneCount === 0 ? 'Nothing selected' : `Save ${doneCount} of ${plan.entries.length} to my people`}</button>
              : <button className="btn danger" onClick={discardProposal}>Discard this proposal</button>}
            {propId && doneCount > 0 && <button className="btn ghost danger" onClick={discardProposal}>Discard all</button>}
            <button className="btn ghost" onClick={() => setPlan(null)}>Back</button></div>
        </div>
      )}
    </div>
  );
}
const CARD_LIST_LABELS = { projects: 'Project', memoryCues: 'Memory cue', memorableThings: 'Memorable thing', workingOn: 'Working on', memorableConversations: 'Conversation', reconnectIdeas: 'Reconnect idea' };
// The whole picture with the square that will be kept: tap to move it, slide to zoom.
function CropPreview({ pic, crop, setCrop }) {
  const [url, setUrl] = useState('');
  const [dim, setDim] = useState(null);
  useEffect(() => {
    if (!pic || !pic.blob) return undefined;
    const u = URL.createObjectURL(pic.blob);
    setUrl(u); setDim(null);
    return () => URL.revokeObjectURL(u);
  }, [pic && pic.blob]);
  if (pic && pic.error) return <div className="import-photo-msg">{pic.error}</div>;
  if (!url) return <div className="import-photo-msg">Loading photo…</div>;
  const c = crop || {};
  const r = dim && cropSquare(dim.w, dim.h, c);
  const tap = (ev) => {
    const b = ev.currentTarget.getBoundingClientRect();
    setCrop({ ...c, x: (ev.clientX - b.left) / b.width, y: (ev.clientY - b.top) / b.height });
  };
  return (
    <div className="crop">
      <div className="crop-box" onClick={tap}>
        <img alt="Photo to add" src={url} onLoad={(ev) => setDim({ w: ev.target.naturalWidth, h: ev.target.naturalHeight })} />
        {r && <span className="crop-frame" style={{ left: `${(r.sx / dim.w) * 100}%`, top: `${(r.sy / dim.h) * 100}%`, width: `${(r.size / dim.w) * 100}%`, height: `${(r.size / dim.h) * 100}%` }} />}
      </div>
      <input type="range" aria-label="Zoom" min="1" max="4" step="0.1" value={c.zoom || 1} onChange={(ev) => setCrop({ ...c, zoom: Number(ev.target.value) })} />
    </div>
  );
}
function ImportEntry({ e, edit, cands, dec, setMode, dropped, setDropped, replace, setReplace, people, pic, crop, setCrop }) {
  const f = e.fields;
  const nm = [(f.name || {}).first, (f.name || {}).last].filter(Boolean).join(' ') || e.match.names[0] || 'Unnamed';
  const target = dec.mode === 'update' ? people[dec.personId] : null;
  const [editing, setEditing] = useState(false);
  const setF = (k, v) => edit((x) => { if (v === '' || v === undefined) delete x.fields[k]; else x.fields[k] = v; return x; });
  const setName = (k, v) => edit((x) => { x.fields.name = { ...(x.fields.name || {}), [k]: v }; if (!v) delete x.fields.name[k]; return x; });
  const setItem = (list, i, key, v) => edit((x) => { x.fields[list][i][key] = v; return x; });
  const setIx = (i, v) => edit((x) => { x.interactions[i].note = v; return x; });
  const ITEM_KEY = { projects: 'title', memoryCues: 'text', memorableThings: 'text', workingOn: 'text', memorableConversations: 'text', reconnectIdeas: 'text' };
  const editor = (
    <div className="editbox">
      <div className="two"><Field label="First name"><input value={(f.name || {}).first || ''} onChange={(ev) => setName('first', ev.target.value)} /></Field><Field label="Last name"><input value={(f.name || {}).last || ''} onChange={(ev) => setName('last', ev.target.value)} /></Field></div>
      <Field label="Nickname"><input value={(f.name || {}).nickname || ''} onChange={(ev) => setName('nickname', ev.target.value)} /></Field>
      <Field label="Headline"><input value={f.headline || ''} onChange={(ev) => setF('headline', ev.target.value)} /></Field>
      {Object.keys(ITEM_KEY).map((list) => (f[list] || []).map((x, i) => <Field key={list + i} label={CARD_LIST_LABELS[list]}><input value={x[ITEM_KEY[list]] || ''} onChange={(ev) => setItem(list, i, ITEM_KEY[list], ev.target.value)} /></Field>))}
      {(f.connections || []).map((x, i) => <div className="two" key={'c' + i}><Field label="Knows"><input value={x.name || ''} onChange={(ev) => setItem('connections', i, 'name', ev.target.value)} /></Field><Field label="Relationship"><input value={x.relationship || ''} onChange={(ev) => setItem('connections', i, 'relationship', ev.target.value)} /></Field></div>)}
      <Field label="Notes"><textarea rows="2" value={f.notes || ''} onChange={(ev) => setF('notes', ev.target.value)} /></Field>
      {e.interactions.map((it, i) => <Field key={'i' + i} label={`Interaction ${i + 1}: ${it.type}`}><input value={it.note || ''} onChange={(ev) => setIx(i, ev.target.value)} /></Field>)}
      <button className="btn ghost" onClick={() => setEditing(false)}>Done editing</button>
    </div>
  );
  const itemRows = (list, render) => (f[list] || []).map((x, i) => {
    const off = dropped[`${list}:${i}`];
    return <li key={list + i} className={(x.private ? 'priv ' : '') + (off ? 'off' : '')}><label className="inline"><input type="checkbox" checked={!off} onChange={(ev) => setDropped((d) => ({ ...d, [`${list}:${i}`]: !ev.target.checked }))} /> {render(x)}{x.private && <span className="badge">private — review</span>}</label></li>;
  });
  const clash = (path, label, newVal) => {
    if (!target) return null;
    const cur = path.split('.').reduce((o, k) => (o ? o[k] : undefined), target);
    if (!cur || newVal === undefined || JSON.stringify(cur) === JSON.stringify(newVal)) return null;
    const txt = (v) => (typeof v === 'object' ? fuzzyToText(v) || JSON.stringify(v) : v);
    return <div className="clash">{label}: you have “{txt(cur)}”, import says “{txt(newVal)}”. <label className="inline"><input type="checkbox" checked={!!replace[path]} onChange={(ev) => setReplace((r) => ({ ...r, [path]: ev.target.checked }))} /> Replace</label></div>;
  };
  return (
    <section className={'card import-entry' + (dec.mode === 'skip' ? ' off' : '')}>
      <div className="card-head"><h3>{nm}</h3>
        {dec.mode !== 'skip' && <button className="link" onClick={() => setEditing(!editing)}>{editing ? 'Close' : 'Edit'}</button>}
        {dec.mode !== 'skip' ? <button className="link danger" onClick={() => setMode('skip')}>Skip</button> : <button className="link" onClick={() => setMode(dec.personId ? 'update' : 'create')}>Include again</button>}
        <select value={dec.mode} onChange={(ev) => setMode(ev.target.value)}><option value="create">Add as new</option>{(target || cands.length > 0) && <option value="update">Update existing</option>}<option value="skip">Skip</option></select></div>
      {dec.mode !== 'skip' && cands.length > 0 && (
        <div className="matchbox">{dec.mode === 'update' ? 'Updating:' : 'Possible match:'} <select value={dec.personId || dec.suggest || cands[0].person.id} onChange={(ev) => setMode('update', ev.target.value)}>{cands.map((c) => <option key={c.person.id} value={c.person.id}>{displayName(c.person)} — {c.why}</option>)}</select></div>
      )}
      {editing && editor}
      {!editing && f.headline && <div><b>{f.headline}</b></div>}
      {clash('headline', 'Headline', f.headline)}
      {e.photo && (
        <div className={'import-photo-row' + (dropped['photo:0'] ? ' off' : '')}>
          <CropPreview pic={pic} crop={crop} setCrop={setCrop} />
          <div>
            <label className="inline"><input type="checkbox" checked={!dropped['photo:0']} onChange={(ev) => setDropped((d) => ({ ...d, 'photo:0': !ev.target.checked }))} /> Add this photo</label>
            {e.photo.caption && <div className="muted">{e.photo.caption}</div>}
            {e.photo.source && <div className="small"><a href={e.photo.source} target="_blank" rel="noopener noreferrer">From {new URL(e.photo.source).hostname}</a></div>}
            {pic && pic.blob && <div className="muted small">Tap the face to centre it.</div>}
            {target && (target.photos || []).length > 0 && !dropped['photo:0'] && (
              <div className="clash">They already have a photo. <label className="inline"><input type="checkbox" checked={!!replace.photo} onChange={(ev) => setReplace((r) => ({ ...r, photo: ev.target.checked }))} /> Make this the main photo</label> (the old one stays in their photos). Otherwise it isn’t added.</div>
            )}
          </div>
        </div>
      )}
      {f.work && <div>{[f.work.title || f.work.profession, f.work.company].filter(Boolean).join(' at ')}</div>}
      {f.work && clash('work.profession', 'Profession', f.work.profession)}
      {f.work && clash('work.company', 'Company', f.work.company)}
      {f.howMet && <div className="muted">Met: {[f.howMet.how, f.howMet.where].filter(Boolean).join(' · ')}{f.howMet.when && fmtFuzzy(f.howMet.when) ? ' · ' + fmtFuzzy(f.howMet.when) : ''}</div>}
      <ul className="plain">
        {itemRows('projects', (x) => <>{x.title}{x.role ? ` — ${x.role}` : ''}</>)}
        {itemRows('memoryCues', (x) => <>👁 {x.text}</>)}
        {itemRows('memorableThings', (x) => <>{x.kind}: {x.text}</>)}
        {itemRows('workingOn', (x) => <>Working on: {x.text}</>)}
        {itemRows('memorableConversations', (x) => <>Talked: {x.text}</>)}
        {itemRows('connections', (x) => <>Knows {x.name}{x.relationship ? ` (${x.relationship})` : ''}</>)}
        {itemRows('reconnectIdeas', (x) => <>Reconnect: {x.text}</>)}
      </ul>
      {(f.interests || f.tags || f.groups) && <div className="chips">{[...(f.interests || []), ...(f.tags || []), ...(f.groups || []).map((g) => '◎ ' + g)].map((t) => <Chip key={t}>{t}</Chip>)}</div>}
      {f.stayConnected && <div className="badge ok">Stay connected</div>}
      {f.notes && <div className="muted prewrap">{f.notes}</div>}
      {e.interactions.length > 0 && <div className="muted"><b>Interactions:</b>{e.interactions.map((it, i) => <div key={i}>{it.type}{it.otherLabel ? ` (${it.otherLabel})` : ''} · {fmtFuzzy(it.when) || 'date unknown'}{it.private ? ' · private' : ''} — {it.note}</div>)}</div>}
      {e.uncertain.length > 0 && <div className="uncertain">Not sure about: {e.uncertain.map((u) => `${u.field} (${u.note})`).join('; ')}</div>}
    </section>
  );
}
function RosterBox() {
  const D = useData();
  const copy = async () => {
    try { await navigator.clipboard.writeText(JSON.stringify(buildRoster(D.people, D.groups, D.settings))); toast('Roster copied. Paste it into ChatGPT before the import request.'); }
    catch { toast("Couldn't copy. Try again."); }
  };
  return <div className="card"><h3>Updating people you already have?</h3><p className="muted">Copy a short roster (names, headlines, handles, groups — never private items or notes) and paste it into ChatGPT first, so it updates people instead of making duplicates.</p><button className="btn ghost" onClick={copy}>Copy roster</button></div>;
}
function ImportHistory() {
  const D = useData();
  const list = Object.values(D.changesets).sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  if (!list.length) return null;
  return (
    <Section title="Past imports"><ul className="plain">{list.map((c) => (
      <li key={c.id}><b>{c.sourceLabel || 'Import'}</b> <span className="muted">{c.createdAt.slice(0, 10)} · {c.counts ? `${c.counts.created} new, ${c.counts.updated} updated` : ''}{c.undone ? ' · undone' : ''}{c.pruned ? ' · too old to undo' : ''}</span>
        {!c.undone && !c.pruned && <button className="link" onClick={() => { if (Confirm('Undo this import? New people from it are removed; fields you changed since then are left alone.')) D.undoImport(c.id); }}>Undo</button>}</li>))}</ul></Section>
  );
}

// ───────────── Assistant access ─────────────
// A key lets an assistant (e.g. Claude, through a custom connector) SEND proposals. It can't save anything; you approve on the Import screen.
function AssistantAccess() {
  const [keys, setKeys] = useState(null);
  const [label, setLabel] = useState('Claude');
  const [made, setMade] = useState(null);
  const [err, setErr] = useState('');
  const load = () => api('/api/assistant-keys').then((r) => setKeys(r.keys)).catch(() => setKeys([]));
  useEffect(() => { load(); }, []);
  const make = async () => {
    setErr('');
    try { setMade(await api('/api/assistant-keys', { method: 'POST', body: { label } })); load(); }
    catch (e) { setErr(e.code === 'too_many_keys' ? 'Too many keys. Remove one first.' : (e.message || 'Could not make a key')); }
  };
  const revoke = async (k) => { if (!Confirm(`Remove access for “${k.label}”? It stops working right away.`)) return; try { await api('/api/assistant-keys/' + k.id, { method: 'DELETE' }); load(); } catch (e) { toast(e.message || 'Could not remove'); } };
  const copy = async () => { try { await navigator.clipboard.writeText(made.url); toast('Connector address copied.'); } catch { toast('Could not copy. Select the address and copy it.'); } };
  return (
    <Section title="Assistant access">
      <p className="muted">Lets an assistant like Claude send you people to add or update. It can read names and headlines, but it cannot save anything. You review and approve every change on the Import screen.</p>
      {(keys || []).map((k) => <div className="row" key={k.id}><div className="rowtext"><b>{k.label}</b><div className="muted">Made {new Date(k.created_at).toISOString().slice(0, 10)}{k.last_used_at ? ' · last used ' + new Date(k.last_used_at).toISOString().slice(0, 10) : ' · never used'}</div></div><button className="link danger" onClick={() => revoke(k)}>Remove</button></div>)}
      <div className="row"><input value={label} onChange={(e) => setLabel(e.target.value)} placeholder="Name, e.g. Claude" /><button className="btn" onClick={make} disabled={!label.trim()}>Make a key</button></div>
      {err && <div className="error">{err}</div>}
      {made && (
        <Sheet title="Your connector address" onClose={() => setMade(null)} footer={<button className="btn" onClick={() => setMade(null)}>Done</button>}>
          <p>Copy this address now. It is shown only once. Anyone who has it can send proposals, so keep it private.</p>
          <textarea readOnly rows="4" value={made.url} onFocus={(e) => e.target.select()} />
          <div className="row"><button className="btn" onClick={copy}>Copy address</button></div>
          <p className="muted">In Claude: Settings → Connectors → Add custom connector. Paste this address as the URL. Leave the sign-in fields empty.</p>
        </Sheet>
      )}
    </Section>
  );
}

// ───────────── More ─────────────
function MoreScreen() {
  const D = useData();
  const [busy, setBusy] = useState(false);
  const [report, setReport] = useState(null);
  useEffect(() => { Sync.localReport().then(setReport).catch(() => {}); }, [D.people]);
  const backup = async () => {
    setBusy(true);
    try { const r = await api('/api/backup', { method: 'POST' }); toast(r.status === 'ok' ? 'Backed up to your Google Drive.' : r.status === 'skipped_empty' ? 'Nothing to back up yet.' : (r.error || 'Backup problem')); D.refreshMe(); }
    catch (e) { toast(e.code === 'too_soon' ? 'Just backed up — try again in a moment.' : (e.message || 'Backup failed')); }
    setBusy(false);
  };
  const me = D.me, b = me && me.backup;
  return (
    <div className="screen"><Header title="More" />
      <Section title="Bring people in"><button className="btn" onClick={() => D.go({ name: 'import' })}>Import people{D.waiting.length ? ` (${D.waiting.length} waiting)` : ''}</button></Section>
      <AssistantAccess />
      <ImportHistory />
      <Section title="Interaction types" right={<button className="link" onClick={() => D.go({ name: 'types' })}>Edit</button>}><div className="chips">{allTypes(D.settings).filter((t) => !t.hidden).map((t) => <Chip key={t.id}>{t.label}{t.passive ? ' (passive)' : ''}</Chip>)}</div></Section>
      <Section title="Reviewing"><Field label="Cards per session"><select value={(D.settings && D.settings.reviewSessionSize) || 15} onChange={(e) => D.saveSettings({ ...D.settings, id: 'main', reviewSessionSize: +e.target.value })}>{[5, 10, 15, 25, 40].map((n) => <option key={n}>{n}</option>)}</select></Field></Section>
      <Section title="Sync & backup">
        <div>{Sync.pendingCount() ? `${Sync.pendingCount()} change(s) waiting to upload.` : 'Everything is saved.'}{Photos.pending() ? ` ${Photos.pending()} photo(s) waiting to upload.` : ''}</div>
        <div className="muted">{b ? `Last Drive backup: ${new Date(b.at).toLocaleString()} — ${b.status}${b.error ? ' (' + b.error + ')' : ''}` : 'No Drive backup yet. It runs nightly.'}</div>
        {me && me.drive_ok === false && <div className="error">Google Drive access wasn’t granted. Sign out and in again and allow Drive to enable backups.</div>}
        <div className="muted small">Backups contain people and notes, not photos.</div>
        <div className="row"><button className="btn ghost" onClick={backup} disabled={busy}>Back up to Drive now</button><button className="btn ghost" onClick={() => { Sync.pull(); Sync.flush({ manual: true }); Photos.upload(); }}>Sync now</button></div>
        {report && <div className="muted small">This device: {(report.total / 1048576).toFixed(1)} MB in browser storage · {report.persisted === true ? 'kept safe from automatic cleanup' : report.persisted === false ? 'the browser may clear this data if it runs low on space' : ''}</div>}
      </Section>
      <Section title="Account"><div>{me ? me.email : getSavedEmail()}</div><button className="btn ghost" onClick={D.signOut}>Sign out</button><div className="muted small">App {APP_VERSION}{me ? ` · server ${me.worker_version}` : ''}</div></Section>
    </div>
  );
}
function TypesScreen() {
  const D = useData();
  const types = allTypes(D.settings);
  const [label, setLabel] = useState('');
  const update = (id, patch) => D.saveSettings({ ...D.settings, id: 'main', interactionTypes: allTypes(D.settings).map((t) => (t.id === id ? { ...t, ...patch } : t)) });
  const add = () => { const l = label.trim(); if (!l) return; D.saveSettings({ ...D.settings, id: 'main', interactionTypes: [...allTypes(D.settings), { id: newTypeId(), label: l, defaultInitiator: 'me', defaultTwoWay: false, passive: false, builtIn: false, hidden: false, order: types.length + 1 }] }); setLabel(''); };
  return (
    <div className="screen"><Header title="Interaction types" onBack={D.back} />
      <p className="pad muted">Types are never deleted (so history keeps its meaning); hide the ones you don’t use. “Passive” types (likes, follows) never count as reaching out.</p>
      <div className="row pad"><input value={label} onChange={(e) => setLabel(e.target.value)} placeholder="New type, e.g. WhatsApp DM" onKeyDown={(e) => e.key === 'Enter' && add()} /><button className="btn small" onClick={add}>Add</button></div>
      <ul className="rows static">{types.map((t) => (
        <li key={t.id} className={t.hidden ? 'off' : ''}>
          <input className="grow" value={t.label} onChange={(e) => update(t.id, { label: e.target.value })} />
          <select value={t.defaultInitiator || 'me'} onChange={(e) => update(t.id, { defaultInitiator: e.target.value })}><option value="me">I reach out</option><option value="them">They do</option><option value="mutual">Together</option></select>
          <label className="inline"><input type="checkbox" checked={!!t.defaultTwoWay} onChange={(e) => update(t.id, { defaultTwoWay: e.target.checked })} /> two-way</label>
          <label className="inline"><input type="checkbox" checked={!!t.passive} onChange={(e) => update(t.id, { passive: e.target.checked })} /> passive</label>
          <button className="link" onClick={() => update(t.id, { hidden: !t.hidden })}>{t.hidden ? 'Show' : 'Hide'}</button>
        </li>))}</ul>
    </div>
  );
}

// A searchable list with checkboxes, for studying specific people.
function ChoosePeople({ chosen, onClose, onDone, cardCount }) {
  const D = useData();
  const [q, setQ] = useState('');
  const [ids, setIds] = useState(() => chosen.map((k) => k.slice(7)));
  const list = (q.trim() ? searchPeople(D.people, D.groups, q) : Object.values(D.people).filter((p) => !p.mergedInto).sort((a, b) => displayName(a).localeCompare(displayName(b))));
  const toggle = (id) => setIds((a) => (a.includes(id) ? a.filter((x) => x !== id) : [...a, id]));
  return (
    <Sheet title="Choose people" onClose={onClose} footer={<div className="row"><button className="btn ghost" onClick={() => setIds([])}>Clear</button><button className="btn" onClick={() => onDone(ids)}>Done{ids.length ? ` (${ids.length})` : ''}</button></div>}>
      <input type="search" placeholder="Search people" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search people" />
      <ul className="rows pick-list">{list.map((p) => { const n = cardCount(p.id), on = ids.includes(p.id); return (
        <li key={p.id} className={n === 0 && !on ? 'dim' : ''} onClick={() => (n > 0 || on) && toggle(p.id)}>
          <input type="checkbox" checked={on} readOnly disabled={n === 0 && !on} aria-label={displayName(p)} /><Avatar person={p} size="sm" />
          <div className="rowtext"><div className="rn">{displayName(p)}</div><div className="rs">{n > 0 ? n + (n === 1 ? ' card' : ' cards') : 'No cards (needs a photo and name, or nothing due)'}</div></div>
        </li>); })}</ul>
    </Sheet>
  );
}
