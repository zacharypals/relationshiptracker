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
function Header({ title, onBack, right, sub }) {
  return (
    <header className="topbar">
      <div className="topbar-side">{onBack && <button className="icon-btn" onClick={onBack} aria-label="Back">‹ Back</button>}</div>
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
