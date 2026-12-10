// Shared UI pieces: storage hooks, data context, toast, photos, sheets, form helpers.
// (Plain script concatenated by build.js; React hooks are imported once at the top of the bundle.)

function useStorage(key, init) {
  const [val, setVal] = useState(() => {
    try { const s = localStorage.getItem(key); return s ? JSON.parse(s) : init; } catch { return init; }
  });
  const set = useCallback((v) => {
    setVal((prev) => {
      const next = typeof v === 'function' ? v(prev) : v;
      lsCacheWrite(key, next);   // localStorage if it fits, otherwise IndexedDB (never silently dropped)
      return next;
    });
  }, [key]);
  return [val, set];
}
// Like useStorage, but synced to the server. The localStorage copy is an instant-start cache.
function useSynced(key, init) {
  const [val, set] = useStorage(lsKey(key), init);
  Sync.register(key, init, set);
  Sync.latest[key] = val;
  useEffect(() => { Sync.capture(key, val); }, [val]);
  return [val, set];
}

const DataCtx = React.createContext(null);
const useData = () => useContext(DataCtx);

// ── Toast with optional Undo ──
const Toasts = { cur: null, subs: new Set(), timer: null,
  show(message, undo) {
    clearTimeout(this.timer);
    this.cur = { id: Math.random(), message, undo };
    this.subs.forEach((f) => f());
    this.timer = setTimeout(() => { this.cur = null; this.subs.forEach((f) => f()); }, undo ? 9000 : 3500);
  },
  hide() { clearTimeout(this.timer); this.cur = null; this.subs.forEach((f) => f()); },
};
function toast(message, undo) { Toasts.show(message, undo); }
function ToastHost() {
  const [, tick] = useState(0);
  useEffect(() => { const f = () => tick((n) => n + 1); Toasts.subs.add(f); return () => Toasts.subs.delete(f); }, []);
  const t = Toasts.cur;
  if (!t) return null;
  return (
    <div className="toast" role="status">
      <span>{t.message}</span>
      {t.undo && <button className="link" onClick={() => { const u = t.undo; Toasts.hide(); u(); }}>Undo</button>}
    </div>
  );
}

// ── Photo display: the device copy first, then the server ──
function usePhotoUrl(id, variant) {
  const [url, setUrl] = useState(() => (id ? Photos.urls.get(`${id}:${variant}`) || null : null));
  const [missing, setMissing] = useState(false);
  useEffect(() => {
    let alive = true;
    setMissing(false);
    if (!id) { setUrl(null); return; }
    const hit = Photos.urls.get(`${id}:${variant}`);
    if (hit) { setUrl(hit); return; }
    setUrl(null);
    Photos.url(id, variant).then((u) => { if (!alive) return; if (u) setUrl(u); else setMissing(true); });
    return () => { alive = false; };
  }, [id, variant]);
  return { url, missing };
}
function Photo({ id, variant = 'thumb', className = '', alt = '', blur = false, onClick }) {
  const { url, missing } = usePhotoUrl(id, variant);
  return (
    <div className={'photo ' + className + (blur ? ' blurred' : '')} onClick={onClick}>
      {url ? <img src={url} alt={alt} draggable="false" /> : <div className="photo-ph">{missing ? 'Photo unavailable' : '…'}</div>}
    </div>
  );
}
function Avatar({ person, size = 'md', variant = 'thumb' }) {
  const ph = primaryPhoto(person);
  if (ph) return <Photo id={ph.id} variant={variant} className={'avatar ' + size} alt={displayName(person)} />;
  return <div className={'photo avatar initials ' + size} aria-label={displayName(person)}>{initials(person)}</div>;
}

// ── Layout bits ──
const LOOK_PRESETS = [['espresso', 'Espresso light', ['#2b1a10', '#f8f4ee', '#a8460f']], ['paper', 'Warm paper', ['#efe6d8', '#ffffff', '#a8460f']], ['terra', 'Terracotta', ['#f7efe6', '#fbe3d3', '#b4501a']]];
const LOOK_MODES = ['light', 'dark', 'auto'];
const LOOK_LABEL = { light: 'Light', dark: 'Dark', auto: 'Auto' };
function readLook(k, ok, d) { try { let v = localStorage.getItem(lsKey(k)); if (v) { try { v = JSON.parse(v); } catch {} if (ok.includes(v)) return v; } } catch {} return d; }
function getLook() { return { mode: readLook('theme', ['auto', 'light', 'dark'], 'auto'), preset: readLook('preset', ['espresso', 'paper', 'terra'], 'espresso') }; }
function setLook(mode, preset) {
  try { localStorage.setItem(lsKey('theme'), JSON.stringify(mode)); localStorage.setItem(lsKey('preset'), JSON.stringify(preset)); } catch {}
  if (window.applyTheme) window.applyTheme(mode, preset);
  window.dispatchEvent(new Event('rolo-look'));
}
function useLook() {
  const [look, setL] = useState(getLook);
  useEffect(() => { const f = () => setL(getLook()); window.addEventListener('rolo-look', f); return () => window.removeEventListener('rolo-look', f); }, []);
  return look;
}
const ICON_PROPS = { viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true };
const MODE_ICONS = {
  light: <svg {...ICON_PROPS}><circle cx="12" cy="12" r="4"/><path d="M12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.6l1.4 1.4M17 17l1.4 1.4M5.6 18.4L7 17M17 7l1.4-1.4"/></svg>,
  dark: <svg {...ICON_PROPS}><path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z"/></svg>,
  auto: <svg {...ICON_PROPS}><circle cx="12" cy="12" r="8.5"/><path d="M12 3.5v17" /><path d="M12 3.5a8.5 8.5 0 0 1 0 17z" fill="currentColor"/></svg>,
};
const PALETTE_ICON = <svg {...ICON_PROPS}><path d="M12 3a9 9 0 1 0 0 18c1.2 0 1.8-.8 1.8-1.7 0-1.3-1.2-1.6-1.2-2.8 0-1 .8-1.7 1.8-1.7H17a4 4 0 0 0 4-4C21 6.4 17 3 12 3z"/><circle cx="7.5" cy="11" r="1"/><circle cx="10" cy="7.5" r="1"/><circle cx="14.5" cy="7.5" r="1"/></svg>;
function ThemeButtons() {
  const { mode, preset } = useLook();
  const next = LOOK_MODES[(LOOK_MODES.indexOf(mode) + 1) % LOOK_MODES.length];
  return (
    <div className="theme-btns">
      <button className="hdr-icon" aria-label={`Appearance: ${LOOK_LABEL[mode]}. Tap for ${LOOK_LABEL[next]}`} title={LOOK_LABEL[mode]} onClick={() => { setLook(next, preset); }}>{MODE_ICONS[mode]}</button>
      <button className="hdr-icon" aria-label="Choose a color style" onClick={() => window.dispatchEvent(new Event('rolo-palette'))}>{PALETTE_ICON}</button>
    </div>
  );
}
function PaletteSheet({ onClose }) {
  const { mode, preset } = useLook();
  return (
    <Sheet title="Color style" onClose={onClose}>
      <div className="presets">{LOOK_PRESETS.map(([k, l, sw]) => (
        <button key={k} className={'preset' + (preset === k ? ' on' : '')} aria-pressed={preset === k} onClick={() => setLook(mode, k)}><span className="preset-sw">{sw.map((c) => <i key={c} style={{ background: c }} />)}</span>{l}</button>))}</div>
      <p className="muted small">Light, Dark or Auto is the sun/moon button in the header. Dark mode uses one dark look for every style. Saved on this device.</p>
    </Sheet>
  );
}
function Header({ title, onBack, right, sub }) {
  return (
    <header className="topbar">
      <div className="topbar-side">{onBack ? <button className="icon-btn" onClick={onBack} aria-label="Back">‹ Back</button> : <ThemeButtons />}</div>
      <div className="topbar-title"><h1>{title}</h1>{sub && <div className="sub">{sub}</div>}</div>
      <div className="topbar-side right">{right}</div>
    </header>
  );
}
function Sheet({ title, onClose, children, footer }) {
  useEffect(() => { const k = (e) => e.key === 'Escape' && onClose(); document.addEventListener('keydown', k); return () => document.removeEventListener('keydown', k); }, []);
  return (
    <div className="sheet-back" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="sheet" role="dialog" aria-label={title}>
        <div className="sheet-head"><h2>{title}</h2><button className="icon-btn" onClick={onClose} aria-label="Close">✕</button></div>
        <div className="sheet-body">{children}</div>
        {footer && <div className="sheet-foot">{footer}</div>}
      </div>
    </div>
  );
}
function Section({ title, children, right, empty }) {
  return (
    <section className="card">
      <div className="card-head"><h3>{title}</h3>{right}</div>
      {children || <div className="muted">{empty}</div>}
    </section>
  );
}
function Chip({ children, onClick, on, x }) {
  return <span className={'chip' + (on ? ' on' : '') + (onClick ? ' tap' : '')} onClick={onClick} role={onClick ? 'button' : undefined}>{children}{x && <button className="chip-x" onClick={(e) => { e.stopPropagation(); x(); }} aria-label="Remove">×</button>}</span>;
}
function Field({ label, children, hint }) {
  return <label className="field"><span className="field-label">{label}</span>{children}{hint && <span className="hint">{hint}</span>}</label>;
}
function Confirm(message) { return window.confirm(message); }

// A list of small items (cues, things, projects…) edited in place. `fields` describe each item's inputs.
function ListEditor({ items, onChange, fields, addLabel, placeholder, makeItem }) {
  const list = items || [];
  const set = (i, patch) => onChange(list.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  return (
    <div className="list-editor">
      {list.map((it, i) => (
        <div className="li" key={it.id || i}>
          {fields.map((f) => {
            if (f.type === 'select') return <select key={f.key} value={it[f.key] || f.options[0]} onChange={(e) => set(i, { [f.key]: e.target.value })}>{f.options.map((o) => <option key={o}>{o}</option>)}</select>;
            if (f.type === 'private') return <label key={f.key} className="inline"><input type="checkbox" checked={!!it.private} onChange={(e) => set(i, { private: e.target.checked || undefined })} /> Private</label>;
            if (f.type === 'date') return <input key={f.key} className="narrow" placeholder="When (2024-03 or words)" value={fuzzyToText(it[f.key])} onChange={(e) => set(i, { [f.key]: parseFuzzyText(e.target.value) })} />;
            return <input key={f.key} placeholder={f.placeholder || placeholder} value={it[f.key] || ''} onChange={(e) => set(i, { [f.key]: e.target.value })} />;
          })}
          <button className="icon-btn danger" onClick={() => onChange(list.filter((_, j) => j !== i))} aria-label="Remove">✕</button>
        </div>
      ))}
      <button className="link" onClick={() => onChange([...list, makeItem ? makeItem() : { id: shortId() }])}>+ {addLabel}</button>
    </div>
  );
}
function TagsInput({ value, onChange, placeholder }) {
  const [txt, setTxt] = useState((value || []).join(', '));
  return <input value={txt} placeholder={placeholder} onChange={(e) => { setTxt(e.target.value); onChange(e.target.value.split(',').map((s) => s.trim()).filter(Boolean)); }} />;
}
