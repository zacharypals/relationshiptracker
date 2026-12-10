// People: gallery + search, person profile, person editor, log-an-interaction sheet.

const SORTS = { recent: 'Recently added', name: 'Name', contact: 'Longest since contact' };

function PeopleScreen() {
  const D = useData();
  const [q, setQ] = useState('');
  const [sort, setSort] = useState('recent');
  const [group, setGroup] = useState('');
  const all = useMemo(() => Object.values(D.people).filter((p) => !p.mergedInto), [D.people]);
  const lastMs = useMemo(() => {
    const by = {};
    for (const it of Object.values(D.interactions)) (by[it.personId] || (by[it.personId] = [])).push(it);
    const out = {}; for (const p of all) out[p.id] = lastAnyContactMs(by[p.id] || [], D.settings);
    return out;
  }, [all, D.interactions, D.settings]);
  let list = q.trim() ? searchPeople(D.people, D.groups, q) : all;
  if (group) list = list.filter((p) => (p.groupIds || []).includes(group));
  if (!q.trim()) {
    list = [...list];
    if (sort === 'name') list.sort((a, b) => displayName(a).localeCompare(displayName(b)));
    else if (sort === 'contact') list.sort((a, b) => (lastMs[a.id] === -Infinity ? -1 : 0) - (lastMs[b.id] === -Infinity ? -1 : 0) || lastMs[a.id] - lastMs[b.id]);
    else list.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  }
  const groups = Object.values(D.groups).filter((g) => !g.mergedInto).sort((a, b) => a.name.localeCompare(b.name));
  return (
    <div className="screen">
      <Header title="People" sub={(all.length ? all.length + (all.length === 1 ? ' person' : ' people') + ' · ' : '') + 'v' + APP_VERSION} right={<button className="btn small" onClick={() => D.go({ name: 'edit', id: null })}>+ Add</button>} />
      <div className="searchbar">
        <input type="search" placeholder="Search names, jobs, where you met, jokes…" value={q} onChange={(e) => setQ(e.target.value)} />
      </div>
      <div className="filters">
        {!q.trim() && <select value={sort} onChange={(e) => setSort(e.target.value)} aria-label="Sort">{Object.entries(SORTS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>}
        {groups.length > 0 && <select value={group} onChange={(e) => setGroup(e.target.value)} aria-label="Group"><option value="">All groups</option>{groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}</select>}
      </div>
      {all.length === 0 ? (
        <div className="empty">
          <h2>No one here yet</h2>
          <p>Add someone with a photo, or bring in people from your ChatGPT history.</p>
          <div className="row"><button className="btn" onClick={() => D.go({ name: 'edit', id: null })}>Add a person</button><button className="btn ghost" onClick={() => D.setTab('more')}>Import from ChatGPT</button></div>
        </div>
      ) : list.length === 0 ? <div className="empty"><p>No one matches “{q}”.</p></div>
        : q.trim() ? (
          <ul className="rows">{list.map((p) => (
            <li key={p.id} onClick={() => D.go({ name: 'person', id: p.id })}><Avatar person={p} size="sm" /><div className="rowtext"><div className="rn">{displayName(p)}</div><div className="rs">{p.headline || ((p.work || {}).company) || ''}</div></div></li>
          ))}</ul>
        ) : (
          <div className="grid">{list.map((p) => (
            <button key={p.id} className="tile" onClick={() => D.go({ name: 'person', id: p.id })}>
              <Avatar person={p} size="tile" />
              <div className="tn">{displayName(p)}</div>
              {p.headline && <div className="ts">{p.headline}</div>}
            </button>
          ))}</div>
        )}
    </div>
  );
}

function PersonScreen({ id }) {
  const D = useData();
  const p = D.people[id];
  const [showPriv, setShowPriv] = useState(false);
  const [logging, setLogging] = useState(null);   // null | {} new | interaction
  const [zoom, setZoom] = useState(false);
  useEffect(() => { setShowPriv(false); }, [id]);
  if (!p) return <div className="screen"><Header title="Not found" onBack={D.back} /><div className="empty"><p>This person isn't here (they may have been deleted on another device).</p></div></div>;
  const its = sortInteractions(interactionsOf(id, D.interactions));
  const lc = lastContact(its, D.settings);
  const photo = primaryPhoto(p);
  const gs = (p.groupIds || []).map((g) => D.groups[g]).filter(Boolean);
  const priv = (arr) => (arr || []).filter((x) => x.private);
  const pub = (arr) => (arr || []).filter((x) => !x.private);
  const privCount = priv(p.workingOn).length + priv(p.memorableConversations).length + priv(p.memorableThings).length + its.filter((i) => i.private).length;
  const w = p.work || {}, h = p.howMet || {}, c = p.contact || {};
  const flags = (p.flags || []).filter((f) => !f.resolved);
  const ideas = (p.reconnectIdeas || []).filter((r) => (r.status || 'open') === 'open');
  const setIdea = (rid, status) => D.savePerson({ ...p, reconnectIdeas: p.reconnectIdeas.map((r) => (r.id === rid ? { ...r, status } : r)) });
  const del = () => {
    if (!Confirm(`Delete ${displayName(p)}? Their logged interactions go too. (You can undo for a few seconds.)`)) return;
    D.deletePerson(id); D.back();
  };
  const ItemList = ({ items, render }) => <ul className="plain">{items.map((x) => <li key={x.id || x.text}>{render(x)}{x.private && <span className="badge">private</span>}</li>)}</ul>;
  const when = (x) => x.when && fmtFuzzy(x.when) ? <span className="muted"> · {fmtFuzzy(x.when)}</span> : null;
  const lcLine = (label, v) => v && <div className="lc"><span>{label}</span><b>{agoText(v.ms)}</b><span className="muted"> {fmtFuzzy(v.when)}</span></div>;
  return (
    <div className="screen person">
      <Header title={displayName(p)} onBack={D.back} right={<button className="btn small ghost" onClick={() => D.go({ name: 'edit', id })}>Edit</button>} />
      <div className="hero">
        {photo ? <Photo id={photo.id} variant="full" className="hero-photo" alt={displayName(p)} onClick={() => setZoom(true)} /> : <div className="photo hero-photo initials">{initials(p)}</div>}
        {(p.photos || []).length > 1 && <div className="thumbs">{p.photos.map((x) => <Photo key={x.id} id={x.id} className="thumb-sm" onClick={() => D.savePerson({ ...p, photos: setPrimaryPhoto(p.photos, x.id) })} />)}</div>}
        <h2>{displayName(p)}</h2>
        {p.name && p.name.nickname && p.name.nickname !== displayName(p) && <div className="muted">“{p.name.nickname}”{p.name.pronunciation ? ` · say: ${p.name.pronunciation}` : ''}</div>}
        {p.headline && <div className="headline">{p.headline}</div>}
        <div className="row center"><button className="btn" onClick={() => setLogging({})}>Log interaction</button><button className="btn ghost" onClick={() => D.go({ name: 'review', only: [id], mode: 'all', title: 'Study ' + displayName(p) })}>Study</button>{p.stayConnected && <span className="badge ok">Stay connected</span>}</div>
      </div>
      {zoom && photo && <div className="zoom" onClick={() => setZoom(false)}><Photo id={photo.id} variant="full" className="zoom-photo" /></div>}

      {flags.length > 0 && (
        <Section title="Double-check">
          <ul className="plain">{flags.map((f) => <li key={f.id}><b>{f.field || 'Detail'}:</b> {f.note} <button className="link" onClick={() => D.savePerson({ ...p, flags: p.flags.map((x) => (x.id === f.id ? { ...x, resolved: true } : x)) })}>Looks right</button></li>)}</ul>
        </Section>
      )}

      <Section title="Contact">
        {(lc.outreach || lc.twoWay || lc.passive) ? <>{lcLine('You last reached out', lc.outreach)}{lcLine('Last real back-and-forth', lc.twoWay)}{lcLine('Last passive (likes, follows)', lc.passive)}</> : <div className="muted">No contact logged yet.</div>}
      </Section>

      {(() => { const b = personBrief(p, its, D.settings); return (briefHasContent(b) || b.howMet || b.cues.length) ? <Section title="Before you see them"><BriefBody brief={b} /></Section> : null; })()}
      {cleanAddress(p.address) && (
        <Section title="Home">
          <div className="prewrap">{cleanAddress(p.address)}</div>
          {geoStatus(p) === 'ok' && <button className="link" onClick={() => D.showOnMap(id)}>Show on map</button>}
          {geoStatus(p) === 'pending' && <div className="muted">Finding this on the map…</div>}
          {geoStatus(p) === 'notfound' && <div className="warn small">Could not find this address. Add the city and state.</div>}
        </Section>
      )}
      {(h.where || h.how || h.when || (h.introducedBy && h.introducedBy.name)) && (
        <Section title="How we met"><div>{[h.how, h.where].filter(Boolean).join(' · ')}{h.when && fmtFuzzy(h.when) ? <span className="muted"> · {fmtFuzzy(h.when)}</span> : null}</div>{h.introducedBy && h.introducedBy.name && <div className="muted">Introduced by {h.introducedBy.name}</div>}</Section>
      )}
      {(w.profession || w.title || w.company || (p.projects || []).length > 0) && (
        <Section title="Work">
          <div>{[w.title || w.profession, w.company].filter(Boolean).join(' at ')}</div>
          {(p.projects || []).length > 0 && <ul className="plain">{p.projects.map((x) => <li key={x.id}>{x.title}{x.role ? ` — ${x.role}` : ''}{x.year ? ` (${x.year})` : ''}{x.note ? <span className="muted"> · {x.note}</span> : null}</li>)}</ul>}
        </Section>
      )}
      {(p.memoryCues || []).length > 0 && <Section title="Remember them by"><ItemList items={p.memoryCues} render={(x) => <>{x.kind === 'visual' ? '👁 ' : ''}{x.text}</>} /></Section>}
      {pub(p.memorableThings).length > 0 && <Section title="Memorable"><ItemList items={pub(p.memorableThings)} render={(x) => <><span className="muted">{x.kind}:</span> {x.text}</>} /></Section>}
      {pub(p.workingOn).length > 0 && <Section title="Working on"><ItemList items={pub(p.workingOn)} render={(x) => <>{x.text}{when(x)}</>} /></Section>}
      {pub(p.memorableConversations).length > 0 && <Section title="Conversations worth remembering"><ItemList items={pub(p.memorableConversations)} render={(x) => <>{x.text}{when(x)}</>} /></Section>}
      {privCount > 0 && (
        <Section title={`Private details (${privCount})`} right={<button className="link" onClick={() => setShowPriv((v) => !v)}>{showPriv ? 'Hide' : 'Show'}</button>}>
          {showPriv ? <>
            <div className="mindful">Handle with care: acknowledge kindly, never pry.</div>
            <ItemList items={[...priv(p.workingOn), ...priv(p.memorableConversations), ...priv(p.memorableThings)]} render={(x) => <>{x.text}{when(x)}</>} />
            {its.filter((i) => i.private).map((i) => <div key={i.id} className="muted">Interaction ({fmtFuzzy(i.when)}): {i.note}</div>)}
          </> : <div className="muted">Hidden so it isn't visible to onlookers. Tap Show.</div>}
        </Section>
      )}
      {ideas.length > 0 && (
        <Section title="Reconnect ideas"><ul className="plain">{ideas.map((r) => <li key={r.id}>{r.text}{r.relevantAround && fmtFuzzy(r.relevantAround) ? <span className="muted"> · around {fmtFuzzy(r.relevantAround)}</span> : null}
          <span className="row tight"><button className="link" onClick={() => setIdea(r.id, 'done')}>Done</button><button className="link" onClick={() => setIdea(r.id, 'dismissed')}>Dismiss</button></span></li>)}</ul></Section>
      )}
      {(gs.length > 0 || (p.tags || []).length > 0) && <Section title="Groups & tags"><div className="chips">{gs.map((g) => <Chip key={g.id} onClick={() => D.go({ name: 'group', id: g.id })}>{g.name}</Chip>)}{(p.tags || []).map((t) => <Chip key={t}>{t}</Chip>)}</div></Section>}
      {(p.connections || []).length > 0 && <Section title="Connections"><ul className="plain">{p.connections.map((x) => <li key={x.id}>{x.personId && D.people[x.personId] ? <button className="link" onClick={() => D.go({ name: 'person', id: x.personId })}>{x.name || displayName(D.people[x.personId])}</button> : x.name}{x.relationship ? ` — ${x.relationship}` : ''}{x.note ? <span className="muted"> · {x.note}</span> : null}</li>)}</ul></Section>}
      {((p.interests || []).length > 0) && <Section title="Interests"><div className="chips">{p.interests.map((t) => <Chip key={t}>{t}</Chip>)}</div></Section>}
      {((p.links || []).length > 0 || (c.handles || []).length > 0 || (c.phones || []).length > 0 || (c.emails || []).length > 0) && (
        <Section title="Find them"><ul className="plain">
          {(p.links || []).map((l) => <li key={l.id}><a href={l.url} target="_blank" rel="noopener noreferrer">{l.label || l.type || l.url}</a></li>)}
          {(c.handles || []).map((x, i) => <li key={'h' + i}>{x.platform} {x.handle}</li>)}
          {(c.phones || []).map((x, i) => <li key={'p' + i}><a href={'tel:' + (x.value || x)}>{x.value || x}</a></li>)}
          {(c.emails || []).map((x, i) => <li key={'e' + i}><a href={'mailto:' + (x.value || x)}>{x.value || x}</a></li>)}
        </ul></Section>
      )}
      {p.notes && <Section title="Notes"><div className="prewrap">{p.notes}</div></Section>}
      <Section title={`History (${its.length})`} right={<button className="link" onClick={() => setLogging({})}>+ Log</button>} empty="Nothing logged yet.">
        {its.length > 0 && <ul className="timeline">{its.map((i) => (
          <li key={i.id} onClick={() => setLogging(i)}>
            <div className="tl-top"><b>{typeLabel(D.settings, i)}</b><span className="muted"> · {fmtFuzzy(i.when) || 'date unknown'}</span>{typeById(D.settings, i.typeId).passive && <span className="badge">passive</span>}{i.private && <span className="badge">private</span>}</div>
            <div className="muted">{i.initiator === 'me' ? 'You reached out' : i.initiator === 'them' ? 'They reached out' : i.initiator === 'mutual' ? 'Together' : ''}{i.twoWay ? ' · two-way' : ''}</div>
            {i.note && !i.private && <div>{i.note}</div>}
            {i.note && i.private && <div className="muted">Private note (see Private details)</div>}
          </li>))}</ul>}
      </Section>
      {p.source && p.source.note && <div className="muted small center">Source: {p.source.note}</div>}
      <div className="row center"><button className="btn danger ghost" onClick={del}>Delete this person</button></div>
      {logging && <LogSheet personId={id} existing={logging.id ? logging : null} onClose={() => setLogging(null)} />}
    </div>
  );
}

function LogSheet({ personId, existing, onClose }) {
  const D = useData();
  const types = allTypes(D.settings).filter((t) => !t.hidden || (existing && existing.typeId === t.id));
  const first = existing ? existing.typeId : (types.find((t) => t.id === 'in_person') || types[0]).id;
  const [typeId, setTypeId] = useState(first);
  const t = typeById(D.settings, typeId);
  const [initiator, setInitiator] = useState(existing ? existing.initiator : t.defaultInitiator || 'me');
  const [twoWay, setTwoWay] = useState(existing ? !!existing.twoWay : !!t.defaultTwoWay);
  const [when, setWhen] = useState(existing ? fuzzyToText(existing.when) : todayFuzzy().value);
  const [note, setNote] = useState(existing ? existing.note || '' : '');
  const [priv, setPriv] = useState(existing ? !!existing.private : false);
  const [otherLabel, setOtherLabel] = useState(existing ? existing.otherLabel || '' : '');
  const pick = (id) => { setTypeId(id); const nt = typeById(D.settings, id); setInitiator(nt.defaultInitiator || 'me'); setTwoWay(!!nt.defaultTwoWay); };
  const save = () => {
    const base = existing || { id: newId('i_'), personId, createdAt: nowIso() };
    const doc = { ...base, typeId, initiator, twoWay, when: parseFuzzyText(when) || { precision: 'unknown' }, note: note.trim(), updatedAt: nowIso() };
    if (typeId === 'other' && otherLabel.trim()) doc.otherLabel = otherLabel.trim(); else delete doc.otherLabel;
    if (priv) doc.private = true; else delete doc.private;
    if (!doc.note) delete doc.note;
    D.saveInteraction(doc); onClose();
  };
  return (
    <Sheet title={existing ? 'Edit interaction' : 'Log interaction'} onClose={onClose} footer={<>
      {existing && <button className="btn danger ghost" onClick={() => { if (Confirm('Delete this interaction?')) { D.deleteInteraction(existing.id); onClose(); } }}>Delete</button>}
      <button className="btn" onClick={save}>Save</button></>}>
      <Field label="What happened"><select value={typeId} onChange={(e) => pick(e.target.value)}>{types.map((x) => <option key={x.id} value={x.id}>{x.label}</option>)}</select></Field>
      {typeId === 'other' && <Field label="Which channel? (optional)"><input value={otherLabel} onChange={(e) => setOtherLabel(e.target.value)} placeholder="e.g. WhatsApp" /></Field>}
      <Field label="Who reached out"><div className="seg">{[['me', 'I did'], ['them', 'They did'], ['mutual', 'Both / together']].map(([v, l]) => <button key={v} className={initiator === v ? 'on' : ''} onClick={() => setInitiator(v)}>{l}</button>)}</div></Field>
      <label className="inline"><input type="checkbox" checked={twoWay} onChange={(e) => setTwoWay(e.target.checked)} /> A real back-and-forth (they replied / we talked)</label>
      <Field label="When" hint="A date like 2026-12-08, or 2026-12, 2026, or words like “last summer”."><input value={when} onChange={(e) => setWhen(e.target.value)} placeholder="2026-12-08" /></Field>
      <Field label="Note"><textarea rows="3" value={note} onChange={(e) => setNote(e.target.value)} placeholder="What did you talk about?" /></Field>
      <label className="inline"><input type="checkbox" checked={priv} onChange={(e) => setPriv(e.target.checked)} /> Private (about their health, money, family or legal matters)</label>
    </Sheet>
  );
}

function EditScreen({ id }) {
  const D = useData();
  const existing = id ? D.people[id] : null;
  const [p, setP] = useState(() => existing ? JSON.parse(JSON.stringify(existing)) : { id: newId('p_'), name: {}, photos: [] });
  const [added, setAdded] = useState([]);       // photo ids added during this edit (removed again on cancel)
  const [busy, setBusy] = useState(false);
  const [newGroup, setNewGroup] = useState('');
  const fileRef = useRef();
  const set = (patch) => setP((q) => ({ ...q, ...patch }));
  const setIn = (k, patch) => setP((q) => ({ ...q, [k]: { ...(q[k] || {}), ...patch } }));
  const groups = Object.values(D.groups).filter((g) => !g.mergedInto).sort((a, b) => a.name.localeCompare(b.name));
  async function onFiles(files) {
    setBusy(true);
    try {
      for (const f of files) {
        const r = await Photos.add(f);
        setAdded((a) => [...a, r.id]);
        setP((q) => { const photos = [...(q.photos || []), { id: r.id, addedAt: nowIso(), width: r.width, height: r.height, isPrimary: !(q.photos || []).length }]; return { ...q, photos }; });
      }
    } catch (e) { toast(e.message || 'Could not add that photo'); }
    setBusy(false); if (fileRef.current) fileRef.current.value = '';
  }
  const removePhoto = (phId) => setP((q) => { let photos = (q.photos || []).filter((x) => x.id !== phId); if (photos.length && !photos.some((x) => x.isPrimary)) photos = setPrimaryPhoto(photos, photos[0].id); return { ...q, photos }; });
  const cancel = () => { added.forEach((a) => Photos.remove(a)); D.back(); };
  const save = () => {
    let doc = { ...p };
    const name = { ...(doc.name || {}) };
    for (const k of Object.keys(name)) { name[k] = String(name[k] || '').trim(); if (!name[k]) delete name[k]; }
    name.full = [name.first, name.last].filter(Boolean).join(' ') || undefined; if (!name.full) delete name.full;
    doc.name = name;
    if (Object.keys(name).length) delete doc.nameUnknown;
    if (!Object.keys(name).length && !doc.nameUnknown && !(doc.headline || '').trim() && !(doc.photos || []).length) { toast('Add a name, a photo, or tick “I don’t remember their name”.'); return; }
    doc.address = cleanAddress(doc.address); if (!doc.address) { delete doc.address; delete doc.geo; }
    for (const k of ['headline', 'notes']) if (!(doc[k] || '').trim()) delete doc[k]; else doc[k] = doc[k].trim();
    for (const k of ['work', 'howMet']) { const o = { ...(doc[k] || {}) }; for (const x of Object.keys(o)) if (o[x] === '' || o[x] === undefined) delete o[x]; if (Object.keys(o).length) doc[k] = o; else delete doc[k]; }
    for (const k of ['projects', 'connections', 'links', 'workingOn', 'memorableConversations', 'memorableThings', 'memoryCues', 'interests', 'tags', 'groupIds']) {
      if (Array.isArray(doc[k])) { doc[k] = doc[k].filter((x) => (typeof x === 'string' ? x.trim() : (x.text || x.title || x.name || x.url || '').trim())); if (!doc[k].length) delete doc[k]; }
    }
    if (!doc.stayConnected) delete doc.stayConnected;
    // photos removed during this edit are forgotten on the device and deleted on the server
    ((existing && existing.photos) || []).filter((x) => !(doc.photos || []).some((y) => y.id === x.id)).forEach((x) => Photos.remove(x.id));
    if (!(doc.photos || []).length) delete doc.photos;
    D.savePerson(doc);
    if (existing) D.back(); else D.replaceTop({ name: 'person', id: doc.id });
  };
  const toggleGroup = (gid) => set({ groupIds: (p.groupIds || []).includes(gid) ? p.groupIds.filter((x) => x !== gid) : [...(p.groupIds || []), gid] });
  const addGroup = () => { const n = newGroup.trim(); if (!n) return; const ex = findGroup(D.groups, n); const gid = ex ? ex.id : D.saveGroup({ name: n }).id; if (!(p.groupIds || []).includes(gid)) set({ groupIds: [...(p.groupIds || []), gid] }); setNewGroup(''); };
  const n = p.name || {};
  return (
    <div className="screen edit">
      <Header title={existing ? 'Edit person' : 'New person'} onBack={cancel} right={<button className="btn small" onClick={save}>Save</button>} />
      <Section title="Photos">
        <div className="photo-row">
          {(p.photos || []).map((x) => (
            <div key={x.id} className={'ph-item' + (x.isPrimary ? ' primary' : '')}>
              <Photo id={x.id} className="thumb-md" />
              <div className="ph-actions">{!x.isPrimary && <button className="link" onClick={() => set({ photos: setPrimaryPhoto(p.photos, x.id) })}>Main</button>}<button className="link danger" onClick={() => removePhoto(x.id)}>Remove</button></div>
            </div>))}
          <button className="add-photo" onClick={() => fileRef.current && fileRef.current.click()} disabled={busy}>{busy ? '…' : '+ Photo'}</button>
          <input ref={fileRef} type="file" accept="image/*" multiple hidden onChange={(e) => onFiles([...e.target.files])} />
        </div>
      </Section>
      <Section title="Who">
        <div className="two"><Field label="First name"><input value={n.first || ''} onChange={(e) => setIn('name', { first: e.target.value })} /></Field><Field label="Last name"><input value={n.last || ''} onChange={(e) => setIn('name', { last: e.target.value })} /></Field></div>
        <div className="two"><Field label="Nickname"><input value={n.nickname || ''} onChange={(e) => setIn('name', { nickname: e.target.value })} /></Field><Field label="How to say it"><input value={n.pronunciation || ''} onChange={(e) => setIn('name', { pronunciation: e.target.value })} /></Field></div>
        <label className="inline"><input type="checkbox" checked={!!p.nameUnknown} onChange={(e) => set({ nameUnknown: e.target.checked || undefined })} /> I don’t remember their name yet</label>
        <Field label="One line to place them" hint="Something that would help if you’d forgotten who they are."><input value={p.headline || ''} onChange={(e) => set({ headline: e.target.value })} placeholder="Photographer at Comics Unleashed" /></Field>
      </Section>
      <Section title="Work">
        <div className="two"><Field label="What they do"><input value={(p.work || {}).profession || ''} onChange={(e) => setIn('work', { profession: e.target.value })} /></Field><Field label="Title"><input value={(p.work || {}).title || ''} onChange={(e) => setIn('work', { title: e.target.value })} /></Field></div>
        <Field label="Company"><input value={(p.work || {}).company || ''} onChange={(e) => setIn('work', { company: e.target.value })} /></Field>
        <h4>Projects & credits</h4>
        <ListEditor items={p.projects} onChange={(projects) => set({ projects })} addLabel="Add project" fields={[{ key: 'title', placeholder: 'Title' }, { key: 'role', placeholder: 'Role' }, { key: 'year', placeholder: 'Year' }]} />
      </Section>
      <Section title="Home address">
        <Field label="Address" hint="One row per line, like an envelope. Include city and state. Sent to the US Census geocoder to find the spot on the map."><textarea rows={3} value={p.address || ''} onChange={(e) => set({ address: e.target.value })} placeholder={'123 Main St, Apt 4\nVan Nuys, CA 91401'} autoComplete="off" /></Field>
      </Section>
      <Section title="How we met">
        <Field label="Where"><input value={(p.howMet || {}).where || ''} onChange={(e) => setIn('howMet', { where: e.target.value })} /></Field>
        <Field label="How"><input value={(p.howMet || {}).how || ''} onChange={(e) => setIn('howMet', { how: e.target.value })} placeholder="Introduced by Gerry" /></Field>
        <Field label="When" hint="2024-03-15, 2024-03, 2024, or words."><input value={fuzzyToText((p.howMet || {}).when)} onChange={(e) => setIn('howMet', { when: parseFuzzyText(e.target.value) })} /></Field>
      </Section>
      <Section title="Remember them by">
        <ListEditor items={p.memoryCues} onChange={(memoryCues) => set({ memoryCues })} addLabel="Add a memory cue" fields={[{ key: 'text', placeholder: 'Curly red hair, always in a denim jacket' }, { key: 'kind', type: 'select', options: ['visual', 'other'] }]} makeItem={() => ({ id: shortId(), kind: 'visual' })} />
      </Section>
      <Section title="Memorable things they said, made or did">
        <ListEditor items={p.memorableThings} onChange={(memorableThings) => set({ memorableThings })} addLabel="Add a memorable thing" fields={[{ key: 'text', placeholder: 'Her joke about her mom’s voicemails' }, { key: 'kind', type: 'select', options: ['joke', 'performance', 'work', 'other'] }, { key: 'private', type: 'private' }]} makeItem={() => ({ id: shortId(), kind: 'joke' })} />
      </Section>
      <Section title="Working on, and conversations">
        <h4>Working on</h4>
        <ListEditor items={p.workingOn} onChange={(workingOn) => set({ workingOn })} addLabel="Add" fields={[{ key: 'text', placeholder: 'New showcase in January' }, { key: 'when', type: 'date' }, { key: 'private', type: 'private' }]} />
        <h4>Conversations worth remembering</h4>
        <ListEditor items={p.memorableConversations} onChange={(memorableConversations) => set({ memorableConversations })} addLabel="Add" fields={[{ key: 'text', placeholder: 'We talked about my special' }, { key: 'when', type: 'date' }, { key: 'private', type: 'private' }]} />
      </Section>
      <Section title="Groups">
        <div className="chips">{groups.map((g) => <Chip key={g.id} on={(p.groupIds || []).includes(g.id)} onClick={() => toggleGroup(g.id)}>{g.name}</Chip>)}</div>
        <div className="row"><input value={newGroup} onChange={(e) => setNewGroup(e.target.value)} placeholder="New group (a class, venue, project…)" onKeyDown={(e) => e.key === 'Enter' && addGroup()} /><button className="btn small" onClick={addGroup}>Add</button></div>
        <Field label="Tags (comma separated)"><TagsInput value={p.tags} onChange={(tags) => set({ tags })} placeholder="director, comedian, family" /></Field>
      </Section>
      <Section title="Other">
        <Field label="Interests (comma separated)"><TagsInput value={p.interests} onChange={(interests) => set({ interests })} /></Field>
        <h4>People they’re connected to</h4>
        <ListEditor items={p.connections} onChange={(connections) => set({ connections })} addLabel="Add connection" fields={[{ key: 'name', placeholder: 'Name' }, { key: 'relationship', placeholder: 'Relationship' }]} />
        <h4>Links</h4>
        <ListEditor items={p.links} onChange={(links) => set({ links })} addLabel="Add link" fields={[{ key: 'type', type: 'select', options: ['instagram', 'imdb', 'linkedin', 'website', 'other'] }, { key: 'url', placeholder: 'https://…' }]} makeItem={() => ({ id: shortId(), type: 'instagram' })} />
        <Field label="Notes" hint="Put private matters in a ‘private’ item above, not here."><textarea rows="4" value={p.notes || ''} onChange={(e) => set({ notes: e.target.value })} /></Field>
        <label className="inline"><input type="checkbox" checked={!!p.stayConnected} onChange={(e) => set({ stayConnected: e.target.checked })} /> I want to stay in touch with them</label>
      </Section>
      <div className="row center"><button className="btn" onClick={save}>Save</button><button className="btn ghost" onClick={cancel}>Cancel</button></div>
    </div>
  );
}

// The "before you see them" summary, used on the profile and on the study card.
function BriefBody({ brief }) {
  const b = brief;
  return (
    <div className="brief">
      {b.last ? <div className="brief-row"><b>Last time:</b> {b.last.typeLabel}{b.last.when ? ' · ' + b.last.when : ''}{b.last.ms != null ? <span className="muted"> ({agoText(b.last.ms)})</span> : null}
        {b.last.note && <PrivateBlur on={b.last.private}><div>{b.last.note}</div></PrivateBlur>}</div>
        : <div className="brief-row muted">No contact logged yet.</div>}
      {b.workingOn.length > 0 && <div className="brief-row"><b>Working on:</b><ul className="plain">{b.workingOn.map((x, i) => <li key={i}><PrivateBlur on={x.private}><span>{x.text}{x.when ? <span className="muted"> · {x.when}</span> : null}</span></PrivateBlur></li>)}</ul></div>}
      {b.conversations.length > 0 && <div className="brief-row"><b>Worth remembering from your talks:</b><ul className="plain">{b.conversations.map((x, i) => <li key={i}><PrivateBlur on={x.private}><span>{x.text}{x.when ? <span className="muted"> · {x.when}</span> : null}</span></PrivateBlur></li>)}</ul></div>}
      {b.ideas.length > 0 && <div className="brief-row"><b>Reconnect ideas:</b><ul className="plain">{b.ideas.map((x, i) => <li key={i}>{x.text}{x.around ? <span className="muted"> · around {x.around}</span> : null}</li>)}</ul></div>}
      {b.howMet && <div className="brief-row"><b>How you met:</b> {b.howMet}</div>}
      {b.cues.length > 0 && <div className="brief-row"><b>Remember them by:</b> {b.cues.join('; ')}</div>}
      {b.stay && <div className="brief-row muted">You want to stay connected.</div>}
    </div>
  );
}
