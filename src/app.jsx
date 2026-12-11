// App shell: data, actions, sign-in, navigation, sync status.

// Set from package.json by build.js (the one place to bump the version). 'dev' only if run unbuilt.
const APP_VERSION = typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : 'dev';
const TAB_ICONS = {
  people: <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="9" cy="8" r="3.2"/><path d="M3.5 19c.6-3.2 2.8-5 5.5-5s4.9 1.8 5.5 5"/><circle cx="17" cy="9" r="2.5"/><path d="M16.5 14.2c2.3.2 3.8 1.8 4.3 4.3"/></svg>,
  review: <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="6" width="13" height="13" rx="2.5"/><path d="M8 3.5h10.5A1.5 1.5 0 0 1 20 5v10.5"/></svg>,
  map: <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 21s-6.5-5.6-6.5-11a6.5 6.5 0 0 1 13 0c0 5.4-6.5 11-6.5 11z"/><circle cx="12" cy="10" r="2.3"/></svg>,
  groups: <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="9" cy="12" r="5.5"/><circle cx="15" cy="12" r="5.5"/></svg>,
  more: <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="5.5" cy="12" r="1.2"/><circle cx="12" cy="12" r="1.2"/><circle cx="18.5" cy="12" r="1.2"/></svg>,
};
const TABS = [['people', 'People'], ['review', 'Study'], ['map', 'Map'], ['groups', 'Groups'], ['more', 'More']];

function App() {
  const [people, setPeople] = useSynced('people', {});
  const [interactions, setInteractions] = useSynced('interactions', {});
  const [groups, setGroups] = useSynced('groups', {});
  const [reviews, setReviews] = useSynced('reviews', {});
  const [changesets, setChangesets] = useSynced('changesets', {});
  const [proposals, setProposals] = useSynced('proposals', {});
  const [settings, setSettings] = useSynced('settings', {});
  const dataRef = useRef({});
  dataRef.current = { people, interactions, groups, reviews, changesets, proposals, settings };

  const [authUser, setAuthUser] = useState(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [signInError, setSignInError] = useState('');
  const [loadError, setLoadError] = useState('');
  const [authLost, setAuthLost] = useState(false);
  const [saveStatus, setSaveStatus] = useState('');
  const [online, setOnline] = useState(typeof navigator === 'undefined' || navigator.onLine !== false);
  const [me, setMe] = useState(null);
  const [tab, setTab] = useState('people');
  const [showPalette, setShowPalette] = useState(false);
  useEffect(() => { const f = () => setShowPalette(true); window.addEventListener('rolo-palette', f); return () => window.removeEventListener('rolo-palette', f); }, []);
  const [stacks, setStacks] = useState({ people: [], review: [], map: [], groups: [], more: [] });
  const [mapFocus, setMapFocus] = useState(null);
  const savedTimer = useRef(null);

  // ── navigation (the browser's back gesture pops our stack) ──
  const stackRef = useRef(stacks); stackRef.current = stacks;
  const tabRef = useRef(tab); tabRef.current = tab;
  const go = useCallback((view) => { history.pushState({ rolo: 1 }, ''); setStacks((s) => ({ ...s, [tabRef.current]: [...s[tabRef.current], view] })); window.scrollTo(0, 0); }, []);
  const popStack = useCallback(() => setStacks((s) => ({ ...s, [tabRef.current]: s[tabRef.current].slice(0, -1) })), []);
  const back = useCallback(() => { if (stackRef.current[tabRef.current].length) history.back(); }, []);
  const replaceTop = useCallback((view) => setStacks((s) => ({ ...s, [tabRef.current]: [...s[tabRef.current].slice(0, -1), view] })), []);
  useEffect(() => { const pop = () => popStack(); window.addEventListener('popstate', pop); return () => window.removeEventListener('popstate', pop); }, []);
  const switchTab = (t) => { setTab(t); window.scrollTo(0, 0); };

  // ── actions ──
  const savePerson = useCallback((doc) => { const d = finishPerson(doc); setPeople((prev) => ({ ...prev, [d.id]: d })); return d; }, []);
  const deletePerson = useCallback((id) => {
    const cur = dataRef.current, p = cur.people[id]; if (!p) return;
    const its = interactionsOf(id, cur.interactions);
    const rev = Object.entries(cur.reviews).filter(([, r]) => r.personId === id);
    setPeople((prev) => { const n = { ...prev }; delete n[id]; return n; });
    setInteractions((prev) => { const n = { ...prev }; its.forEach((i) => delete n[i.id]); return n; });
    setReviews((prev) => { const n = { ...prev }; rev.forEach(([k]) => delete n[k]); return n; });
    // (the person's photos stay on this device and the server, so Undo brings them back intact)
    toast(`${displayName(p)} deleted.`, () => {
      setPeople((prev) => ({ ...prev, [id]: p }));
      setInteractions((prev) => { const n = { ...prev }; its.forEach((i) => { n[i.id] = i; }); return n; });
      setReviews((prev) => { const n = { ...prev }; rev.forEach(([k, r]) => { n[k] = r; }); return n; });
    });
  }, []);
  const saveInteraction = useCallback((doc) => setInteractions((prev) => ({ ...prev, [doc.id]: { ...doc, updatedAt: nowIso() } })), []);
  const deleteInteraction = useCallback((id) => {
    const it = dataRef.current.interactions[id];
    setInteractions((prev) => { const n = { ...prev }; delete n[id]; return n; });
    if (it) toast('Interaction deleted.', () => setInteractions((prev) => ({ ...prev, [id]: it })));
  }, []);
  const saveGroup = useCallback((g) => { const t = nowIso(); const doc = { id: newId('g_'), createdAt: t, aliases: [], ...g, updatedAt: t }; setGroups((prev) => ({ ...prev, [doc.id]: doc })); return doc; }, []);
  const deleteProposal = useCallback((id) => setProposals((prev) => { const n = { ...prev }; delete n[id]; return n; }), []);
  const deleteGroup = useCallback((id) => setGroups((prev) => { const n = { ...prev }; delete n[id]; return n; }), []);
  const recordReview = useCallback((card, state) => setReviews((prev) => ({ ...prev, [card.id]: reviewDoc(card, state) })), []);
  const saveSettings = useCallback((s) => setSettings(s), []);
  const applyImportResult = useCallback((res) => {
    setPeople((prev) => ({ ...prev, ...res.people }));
    setInteractions((prev) => ({ ...prev, ...res.interactions }));
    setGroups((prev) => ({ ...prev, ...res.groups }));
    if (res.settings) setSettings(res.settings);
    setChangesets((prev) => ({ ...prev, [res.changeset.id]: res.changeset }));
  }, []);
  const undoImport = useCallback((csId) => {
    const cur = dataRef.current, cs = cur.changesets[csId]; if (!cs) return;
    const u = undoChangeset(cs, cur);
    (u.photos || []).forEach((id) => Photos.remove(id));   // photos that came in with this import
    setPeople((prev) => { const n = { ...prev }; u.remove.people.forEach((id) => delete n[id]); Object.assign(n, u.people); return n; });
    setInteractions((prev) => { const n = { ...prev }; u.remove.interactions.forEach((id) => delete n[id]); return n; });
    setGroups((prev) => { const n = { ...prev }; u.remove.groups.forEach((id) => delete n[id]); return n; });
    setChangesets((prev) => ({ ...prev, [csId]: { ...cs, undone: true } }));
    toast(u.kept.length ? `Import undone. ${u.kept.length} field(s) you changed since were left alone.` : 'Import undone.');
  }, []);
  // changesets older than 30 days keep only their summary
  useEffect(() => { if (!authUser) return; const old = pruneChangesets(changesets); if (Object.keys(old).length) setChangesets((prev) => ({ ...prev, ...old })); }, [authUser]);

  // ── sync status ──
  useEffect(() => {
    Sync.onStatus = ({ kind, message }) => {
      if (kind === 'saving') { clearTimeout(savedTimer.current); setSaveStatus((s) => (s.startsWith('ERR:') ? s : 'saving')); }
      else if (kind === 'saved' || kind === 'merged') { clearTimeout(savedTimer.current); setSaveStatus(kind); setAuthLost(false); savedTimer.current = setTimeout(() => setSaveStatus(''), 2000); }
      else if (kind === 'error') { clearTimeout(savedTimer.current); setSaveStatus('ERR:' + (message || 'Sync failed')); }
      else if (kind === 'idle') setSaveStatus((s) => (s.startsWith('ERR:') && Sync.pendingCount() ? s : (s === 'saved' || s === 'merged' ? s : '')));
    };
    Sync.onAuthLost = () => setAuthLost(true);
    Photos.onProblem = (m) => toast(m);
    return () => { Sync.onStatus = null; Sync.onAuthLost = null; Photos.onProblem = null; };
  }, []);
  useEffect(() => {
    const on = () => { setOnline(true); try { Sync.pull(); if (Sync.pendingCount()) Sync.flush({ manual: true }); Photos.upload(); } catch {} };
    const off = () => setOnline(false);
    window.addEventListener('online', on); window.addEventListener('offline', off);
    return () => { window.removeEventListener('online', on); window.removeEventListener('offline', off); };
  }, []);

  // ── addresses → map points (one at a time, only when online; the Worker asks the US Census) ──
  const geoTried = useRef(new Set()), geoRunning = useRef(false);
  const [geoTick, setGeoTick] = useState(0);
  useEffect(() => {
    if (!authUser || !online || geoRunning.current) return;
    const todo = Object.values(people).filter((p) => needsGeocode(p) && !geoTried.current.has(p.id + '|' + cleanAddress(p.address)));
    if (!todo.length) return;
    geoRunning.current = true;
    (async () => {
      for (const p of todo.slice(0, 40)) {
        const addr = cleanAddress(p.address); geoTried.current.add(p.id + '|' + addr);
        let geo = null;
        try { const r = await geocodeAddress(addressOneLine(addr)); geo = r.found ? { lat: r.lat, lng: r.lng, status: 'ok', for: addr, at: nowIso() } : { status: 'notfound', for: addr, at: nowIso() }; }
        catch (e) { if (e && e.status === 400) geo = { status: 'notfound', for: addr, at: nowIso() }; else if (e && e.code === 'network') break; }
        if (geo) setPeople((prev) => (prev[p.id] && cleanAddress(prev[p.id].address) === addr ? { ...prev, [p.id]: { ...prev[p.id], geo, updatedAt: nowIso() } } : prev));
      }
      geoRunning.current = false; setGeoTick((t) => t + 1);
    })();
  }, [people, authUser, online, geoTick]);

  // ── sign-in and first load ──
  const refreshMe = useCallback(async () => { try { setMe(await api('/api/me')); } catch {} }, []);
  async function boot() {
    setLoadError('');
    try {
      let profile = null;
      try { profile = await completeSignInFromRedirect(); } catch (e) { setSignInError(e.message); }
      if (!getSession()) return;
      profile = profile || readProfile() || { name: getSavedEmail(), email: getSavedEmail(), picture: null };
      await Sync.start(getSavedEmail());
      setAuthUser(profile); setSignInError(''); setAuthLost(false);
      refreshMe(); Photos.upload();
    } catch (e) {
      if (e && e.isAuth) { clearSession(); setAuthUser(null); setSignInError(e.code === 'not_allowed' ? SIGNIN_ERRORS.not_allowed : 'Your session ended — please sign in again.'); }
      else setLoadError((e && e.message) || 'Could not load your people');
    } finally { setAuthLoading(false); }
  }
  useEffect(() => { boot(); }, []);

  // keep devices in step: upload when hidden, pull when visible and every 30 s
  useEffect(() => {
    if (!authUser) return;
    const flushNow = () => { Sync.captureAllFromStorage(); Sync.flush({ keepalive: true }); };
    const onVis = () => { if (document.visibilityState === 'hidden') flushNow(); else { Sync.pull(); Photos.upload(); } };
    const guard = (e) => { flushNow(); if (!Sync.isDurable()) { e.preventDefault(); e.returnValue = ''; return ''; } };
    window.addEventListener('pagehide', flushNow); window.addEventListener('beforeunload', guard); document.addEventListener('visibilitychange', onVis);
    const poll = setInterval(() => { if (document.visibilityState === 'visible') { Sync.pull(); Photos.upload(); } }, 30000);
    return () => { window.removeEventListener('pagehide', flushNow); window.removeEventListener('beforeunload', guard); document.removeEventListener('visibilitychange', onVis); clearInterval(poll); };
  }, [authUser]);

  async function signOut() {
    Sync.captureAllFromStorage();
    if (Sync.pendingCount()) await Sync.flush({ manual: true });
    if ((Sync.pendingCount() || Photos.pending()) && !Confirm("Some changes or photos haven't uploaded yet (no connection?).\n\nSigning out removes them from this device. Sign out anyway?")) return;
    try { await api('/auth/logout', { method: 'POST' }); } catch {}
    Sync.wipeLocal(); clearSession(); clearEmail(); setAuthUser(null); setStacks({ people: [], review: [], map: [], groups: [], more: [] });
  }

  const waiting = Object.values(proposals).filter((p) => p && p.status === 'pending');
  const showOnMap = (id) => { setMapFocus({ id, n: Date.now() }); switchTab('map'); };
  const D = { showOnMap, people, interactions, groups, reviews, changesets, proposals, waiting, deleteProposal, settings, me, tab, setTab: switchTab, go, back, replaceTop,
    savePerson, deletePerson, saveInteraction, deleteInteraction, saveGroup, deleteGroup, recordReview, saveSettings, applyImportResult, undoImport, refreshMe, signOut };

  if (authLoading) return <div className="splash"><div className="logo">Rolodex</div><div className="muted">Loading…</div></div>;
  if (!authUser) {
    return (
      <div className="splash">
        <div className="logo">Rolodex</div>
        <p className="muted">The people you know — faces, names, and what matters about them.</p>
        {(signInError || loadError) && <div className="error">{signInError || loadError}</div>}
        {loadError ? <button className="btn" onClick={() => { setAuthLoading(true); boot(); }}>Try again</button> : <button className="btn" onClick={startSignIn}>Sign in with Google</button>}
        <ToastHost />
      </div>
    );
  }
  const stack = stacks[tab], top = stack[stack.length - 1];
  let body;
  if (top) {
    if (top.name === 'person') body = <PersonScreen key={top.id} id={top.id} />;
    else if (top.name === 'edit') body = <EditScreen key={top.id || 'new'} id={top.id} />;
    else if (top.name === 'group') body = <GroupScreen key={top.id} id={top.id} />;
    else if (top.name === 'review') body = <ReviewScreen only={top.only} mode={top.mode} title={top.title} />;
    else if (top.name === 'import') body = <ImportScreen />;
    else if (top.name === 'types') body = <TypesScreen />;
  } else body = tab === 'people' ? <PeopleScreen /> : tab === 'review' ? <ReviewScreen /> : tab === 'map' ? <MapScreen focus={mapFocus} /> : tab === 'groups' ? <GroupsScreen /> : <MoreScreen />;
  const editing = top && top.name === 'edit';
  const pending = Sync.pendingCount() + Photos.pending();
  return (
    <DataCtx.Provider value={D}>
      <div className="app">
        {!online && <div className="banner">Offline — changes are saved on this device and will upload when you’re back online.</div>}
        {authLost && <div className="banner warn">Your sign-in expired. Changes are kept on this device. <button className="link" onClick={startSignIn}>Sign in again</button></div>}
        {saveStatus.startsWith('ERR:') && online && !authLost && <div className="banner warn">{saveStatus.slice(4)} <button className="link" onClick={() => Sync.flush({ manual: true })}>Retry</button></div>}
        {body}
        <div className={'status' + (saveStatus === 'saving' || pending ? ' show' : '')}>{saveStatus === 'saving' || pending ? 'Saving…' : ''}</div>
        {!editing && (
          <nav className="tabbar">{TABS.map(([k, label]) => (
            <button key={k} className={tab === k ? 'on' : ''} onClick={() => { if (tab === k && stacks[k].length) { setStacks((s) => ({ ...s, [k]: [] })); } switchTab(k); }}><span className="ti">{TAB_ICONS[k]}{k === 'more' && waiting.length > 0 && <span className="tab-badge" aria-hidden="true">{waiting.length > 9 ? '9+' : waiting.length}</span>}</span><span>{label}{k === 'more' && waiting.length > 0 ? <span className="sr-only">, {waiting.length} waiting for approval</span> : null}</span></button>))}</nav>
        )}
        {showPalette && <PaletteSheet onClose={() => setShowPalette(false)} />}
        <ToastHost />
      </div>
    </DataCtx.Provider>
  );
}
