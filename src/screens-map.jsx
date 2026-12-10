// Map: see where people live. A small custom tile map (no map library), plus a "Near here" list.
// Addresses are turned into points by the Worker (US Census geocoder). Distances are straight-line.

const MAP_TILE_MAX = 18;
function tileUrl(z, x, y, dark) {
  const key = APP_CONFIG.MAP && APP_CONFIG.MAP.CARTO_KEY;
  if (key) return `https://basemaps.cartocdn.com/rastertiles/${dark ? 'dark_all' : 'voyager'}/${z}/${x}/${y}.png?key=${encodeURIComponent(key)}`;
  return `https://tile.openstreetmap.org/${z}/${x}/${y}.png`;
}
const mapAttribution = () => (APP_CONFIG.MAP && APP_CONFIG.MAP.CARTO_KEY ? '© OpenStreetMap contributors © CARTO' : '© OpenStreetMap contributors');
async function geocodeAddress(address) { return api('/api/geocode?address=' + encodeURIComponent(address)); }

function MapView({ points, origin, selectedId, onSelect, fitKey }) {
  const boxRef = useRef(null);
  const [size, setSize] = useState({ w: 320, h: 320 });
  const [view, setView] = useState(() => fitView([...points, ...(origin ? [origin] : [])], 320, 320));
  const viewRef = useRef(view); viewRef.current = view;
  const ptrs = useRef(new Map());
  const gesture = useRef({ moved: false, pinch: 0 });
  const dark = typeof matchMedia === 'function' && matchMedia('(prefers-color-scheme: dark)').matches;
  useEffect(() => {
    const el = boxRef.current; if (!el) return;
    const measure = () => { const r = el.getBoundingClientRect(); if (r.width) setSize({ w: r.width, h: r.height }); };
    measure();
    if (typeof ResizeObserver === 'function') { const ro = new ResizeObserver(measure); ro.observe(el); return () => ro.disconnect(); }
  }, []);
  // refit when the set of shown people changes (fitKey) or on first measure
  useEffect(() => { setView(fitView([...points, ...(origin ? [origin] : [])], size.w, size.h)); }, [fitKey, size.w > 0 && Math.round(size.w / 40)]);
  const { w, h } = size;
  const setZoom = (dz, anchor) => setView((v) => {
    const z = Math.max(2, Math.min(MAP_TILE_MAX, v.z + dz)); if (z === v.z) return v;
    if (!anchor) return { ...v, z };
    const c = lngLatToWorld(v.lat, v.lng, v.z);
    const ax = c.x + (anchor.x - w / 2), ay = c.y + (anchor.y - h / 2), k = Math.pow(2, z - v.z);
    const nc = { x: ax * k - (anchor.x - w / 2), y: ay * k - (anchor.y - h / 2) };
    const ll = worldToLngLat(nc.x, nc.y, z); return { ...ll, z };
  });
  const pan = (dx, dy) => setView((v) => { const c = lngLatToWorld(v.lat, v.lng, v.z); const ll = worldToLngLat(c.x - dx, c.y - dy, v.z); return { ...v, lat: Math.max(-80, Math.min(80, ll.lat)), lng: ll.lng }; });
  const rel = (e) => { const r = boxRef.current.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
  const down = (e) => { ptrs.current.set(e.pointerId, rel(e)); gesture.current = { moved: false, pinch: 0 }; try { e.currentTarget.setPointerCapture(e.pointerId); } catch {} };
  const move = (e) => {
    const m = ptrs.current; if (!m.has(e.pointerId)) return;
    const prev = m.get(e.pointerId), cur = rel(e);
    if (m.size === 1) { const dx = cur.x - prev.x, dy = cur.y - prev.y; if (Math.abs(dx) + Math.abs(dy) > 0) { gesture.current.moved = true; pan(dx, dy); } }
    m.set(e.pointerId, cur);
    if (m.size === 2) {
      const [a, b] = [...m.values()]; const d = Math.hypot(a.x - b.x, a.y - b.y);
      if (gesture.current.pinch) setZoom(Math.log2(d / gesture.current.pinch), { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
      gesture.current.pinch = d; gesture.current.moved = true;
    }
  };
  const up = (e) => { ptrs.current.delete(e.pointerId); gesture.current.pinch = 0; };
  const wheel = (e) => { e.preventDefault(); setZoom(e.deltaY < 0 ? 0.5 : -0.5, rel(e)); };
  useEffect(() => { const el = boxRef.current; if (!el) return; el.addEventListener('wheel', wheel, { passive: false }); return () => el.removeEventListener('wheel', wheel); }, [w, h]);

  const tz = Math.max(2, Math.min(MAP_TILE_MAX, Math.floor(view.z)));
  const ts = 256 * Math.pow(2, view.z - tz), n = Math.pow(2, tz);
  const c = lngLatToWorld(view.lat, view.lng, view.z);
  const x0 = Math.floor((c.x - w / 2) / ts), x1 = Math.floor((c.x + w / 2) / ts), y0 = Math.floor((c.y - h / 2) / ts), y1 = Math.floor((c.y + h / 2) / ts);
  const tiles = [];
  for (let ty = Math.max(0, y0); ty <= Math.min(n - 1, y1); ty++) for (let tx = x0; tx <= x1; tx++) {
    const wx = ((tx % n) + n) % n;
    tiles.push(<img key={tz + '/' + tx + '/' + ty} className="map-tile" alt="" draggable="false" referrerPolicy="strict-origin-when-cross-origin"
      src={tileUrl(tz, wx, ty, dark)} style={{ left: Math.round(tx * ts - c.x + w / 2), top: Math.round(ty * ts - c.y + h / 2), width: Math.ceil(ts) + 1, height: Math.ceil(ts) + 1 }} />);
  }
  const at = (q) => { const p = lngLatToWorld(q.lat, q.lng, view.z); return { left: p.x - c.x + w / 2, top: p.y - c.y + h / 2 }; };
  const keyed = !!(APP_CONFIG.MAP && APP_CONFIG.MAP.CARTO_KEY);
  return (
    <div className={'map-box' + (keyed ? '' : ' osm')} ref={boxRef} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up}
      onDoubleClick={(e) => setZoom(1, rel(e))} data-testid="map">
      {tiles}
      {points.map((p) => { const pos = at(p); return (
        <button key={p.id} className={'map-pin' + (p.id === selectedId ? ' sel' : '')} style={{ left: pos.left, top: pos.top }}
          onPointerDown={(e) => e.stopPropagation()} onClick={() => onSelect(p.id)} aria-label={p.label}>{p.mark}</button>); })}
      {origin && <div className="map-origin" style={at(origin)} title="You are measuring from here" />}
      <div className="map-zoom"><button onPointerDown={(e) => e.stopPropagation()} onClick={() => setZoom(1)} aria-label="Zoom in">+</button><button onPointerDown={(e) => e.stopPropagation()} onClick={() => setZoom(-1)} aria-label="Zoom out">−</button></div>
      <div className="map-attr">{mapAttribution()}</div>
    </div>
  );
}

function MapScreen({ focus }) {
  const D = useData();
  const [filter, setFilter] = useState('all');
  const [sel, setSel] = useState(null);
  const [origin, setOrigin] = useState(null);       // { lat, lng, label }
  const [addr, setAddr] = useState('');
  const [busy, setBusy] = useState(false);
  const all = Object.values(D.people).filter((p) => p && !p.mergedInto);
  const filtered = mapFilter(all, filter, { interactions: D.interactions, settings: D.settings });
  const onMap = mappedPeople(Object.fromEntries(filtered.map((p) => [p.id, p])));
  const withAddr = filtered.filter((p) => cleanAddress(p.address));
  const pending = withAddr.filter((p) => geoStatus(p) === 'pending'), notFound = withAddr.filter((p) => geoStatus(p) === 'notfound');
  const noAddr = all.filter((p) => !cleanAddress(p.address));
  useEffect(() => { if (focus && D.people[focus.id]) setSel(focus.id); }, [focus && focus.n]);
  const points = onMap.map((p) => ({ id: p.id, lat: p.geo.lat, lng: p.geo.lng, label: displayName(p), mark: initials(p) }));
  const selected = sel && D.people[sel];
  const focusPt = focus && D.people[focus.id] && D.people[focus.id].geo && D.people[focus.id].geo.status === 'ok' ? D.people[focus.id].geo : null;
  const near = origin ? nearestPeople(onMap, origin, 30) : [];
  const groupList = Object.values(D.groups).filter((g) => g && !g.mergedInto);
  async function useMyLocation() {
    if (!navigator.geolocation) { toast('This device cannot share its location.'); return; }
    setBusy(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => { setOrigin({ lat: pos.coords.latitude, lng: pos.coords.longitude, label: 'your location' }); setBusy(false); },
      () => { toast('Could not get your location. You can type an address instead.'); setBusy(false); },
      { enableHighAccuracy: false, timeout: 10000, maximumAge: 60000 });
  }
  async function useAddress() {
    const a = cleanAddress(addr); if (a.length < 5) { toast('Type a street address with city and state.'); return; }
    setBusy(true);
    try { const r = await geocodeAddress(addressOneLine(a)); if (r.found) setOrigin({ lat: r.lat, lng: r.lng, label: a }); else toast('That address was not found. Try adding the city and state.'); }
    catch (e) { toast(e.code === 'network' ? e.message : 'The address lookup is not working right now.'); }
    setBusy(false);
  }
  const fitKey = filter + ':' + points.length + ':' + (focusPt ? focus.n : '') + ':' + (origin ? origin.lat + ',' + origin.lng : '');
  return (
    <div className="screen map-screen">
      <Header title="Map" sub={`${points.length} on the map`} />
      <div className="chips">
        <Chip on={filter === 'all'} onClick={() => setFilter('all')}>Everyone</Chip>
        <Chip on={filter === 'stay'} onClick={() => setFilter('stay')}>Stay connected</Chip>
        <Chip on={filter === 'overdue'} onClick={() => setFilter('overdue')}>Not in touch for 60+ days</Chip>
        {groupList.length > 0 && (
          <select className="chip-select" aria-label="Group" value={filter.startsWith('group:') ? filter : ''} onChange={(e) => setFilter(e.target.value || 'all')}>
            <option value="">Group…</option>{groupList.map((g) => <option key={g.id} value={'group:' + g.id}>{g.name}</option>)}
          </select>)}
      </div>
      <MapView points={points} origin={origin} selectedId={sel} onSelect={setSel} fitKey={fitKey} />
      {selected && (
        <div className="card map-sel" onClick={() => D.go({ name: 'person', id: selected.id })}>
          <Avatar person={selected} size="sm" />
          <div className="rowtext"><b>{displayName(selected)}</b>{selected.headline && <div className="muted">{selected.headline}</div>}
            {origin && selected.geo && selected.geo.status === 'ok' && <div className="muted">{fmtMiles(haversineMiles(origin, selected.geo))} from {origin.label}</div>}</div>
          <span className="link">Open ›</span>
        </div>)}
      {(pending.length > 0 || notFound.length > 0) && (
        <div className="banner">
          {pending.length > 0 && <div>Finding {pending.length} {pending.length === 1 ? 'address' : 'addresses'}… (needs a connection)</div>}
          {notFound.length > 0 && <div>Could not find: {notFound.map((p) => <button key={p.id} className="link" onClick={() => D.go({ name: 'edit', id: p.id })}>{displayName(p)}</button>)} — add city and state to the address.</div>}
        </div>)}
      <Section title="Near here">
        <div className="muted">Distances are in a straight line, not by road.</div>
        <div className="row-btns">
          <button className="btn small" onClick={useMyLocation} disabled={busy}>Use my location</button>
          {origin && <button className="btn small ghost" onClick={() => setOrigin(null)}>Clear</button>}
        </div>
        <div className="addr-row"><input value={addr} onChange={(e) => setAddr(e.target.value)} placeholder="Or an address: 123 Main St, Burbank, CA" onKeyDown={(e) => { if (e.key === 'Enter') useAddress(); }} /><button className="btn small" onClick={useAddress} disabled={busy}>Go</button></div>
        {withAddr.length > 0 && (
          <select aria-label="Measure from a person" value="" onChange={(e) => { const p = D.people[e.target.value]; if (p && p.geo && p.geo.status === 'ok') setOrigin({ lat: p.geo.lat, lng: p.geo.lng, label: displayName(p) }); }}>
            <option value="">Or measure from a person…</option>{onMap.map((p) => <option key={p.id} value={p.id}>{displayName(p)}</option>)}
          </select>)}
        {origin ? (near.length ? <div className="rows">{near.map(({ p, miles }) => (
          <div key={p.id} className="row" onClick={() => D.go({ name: 'person', id: p.id })}><Avatar person={p} size="sm" /><div className="rowtext"><b>{displayName(p)}</b>{p.headline && <div className="muted">{p.headline}</div>}</div><span className="badge">{fmtMiles(miles)}</span></div>))}</div>
          : <div className="muted">No one with an address on the map in this filter.</div>)
          : <div className="muted">Pick a starting place to see who is closest.</div>}
      </Section>
      {noAddr.length > 0 && <div className="muted small">{noAddr.length} {noAddr.length === 1 ? 'person has' : 'people have'} no address yet. Add one on their Edit screen.</div>}
    </div>
  );
}
