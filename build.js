#!/usr/bin/env node
/* Rolodex build.
   src/*.js + src/*.jsx are plain scripts that share one scope; this concatenates them (platform → engine → logic → photos → UI),
   adds React, and bundles everything into app.js (no CDN: the app works offline from its own files).
   Usage:  node build.js            → index.html, app.js, app.css next to this file
   Needs:  Node 18+, and `npm i` once (react, react-dom, esbuild). */
const fs = require('fs');
const path = require('path');
const root = __dirname;
let esbuild;
for (const p of ['esbuild', path.join(root, 'node_modules/esbuild'), '/opt/npm-tools/node_modules/esbuild']) { try { esbuild = require(p); break; } catch (e) {} }
if (!esbuild) { console.error('build: esbuild not found — run `npm install` in this folder'); process.exit(1); }

const ORDER = ['platform.js', 'engine.js', 'logic.js', 'photos.js', 'ui-common.jsx', 'screens-people.jsx', 'screens-other.jsx', 'screens-map.jsx', 'app.jsx'];
const header = `import React, { useState, useEffect, useRef, useMemo, useCallback, useContext } from 'react';
import { createRoot } from 'react-dom/client';
`;
const footer = `
createRoot(document.getElementById('root')).render(<App />);
if ('serviceWorker' in navigator) { window.addEventListener('load', () => { navigator.serviceWorker.register('sw.js').catch(() => {}); }); }
`;
const body = ORDER.map((f) => `// ─── ${f} ───\n` + fs.readFileSync(path.join(root, 'src', f), 'utf8')).join('\n');
const nodePaths = [path.join(root, 'node_modules'), '/opt/npm-tools/node_modules'].filter((p) => fs.existsSync(p));

const result = esbuild.buildSync({
  stdin: { contents: header + body + footer, resolveDir: root, loader: 'jsx', sourcefile: 'rolodex-bundle.jsx' },
  bundle: true, minify: true, format: 'iife', target: 'es2020', write: false, nodePaths, legalComments: 'none',
  define: { 'process.env.NODE_ENV': '"production"', __APP_VERSION__: JSON.stringify(require('./package.json').version) },
});
const js = result.outputFiles[0].text;
const css = fs.readFileSync(path.join(root, 'src', 'styles.css'), 'utf8');
const hash = require('crypto').createHash('sha1').update(js + css).digest('hex').slice(0, 8);
fs.writeFileSync(path.join(root, 'app.js'), js);
fs.writeFileSync(path.join(root, 'app.css'), css);
let html = fs.readFileSync(path.join(root, 'src', 'index.template.html'), 'utf8');
html = html.replace('{{HASH}}', hash).replace('{{HASH}}', hash);
fs.writeFileSync(path.join(root, 'index.html'), html);
console.log(`v${require('./package.json').version}: built index.html + app.js (${(js.length / 1024).toFixed(0)} KB) + app.css (${(css.length / 1024).toFixed(0)} KB) — ${hash}`);
