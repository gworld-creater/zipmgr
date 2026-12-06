import { clean, zipFile, buildZip, parseZip, extractZip, buildTar, parseTar, gzip, gunzip, sniff } from './engine.js';

const $ = s => document.querySelector(s);
function h(tag, a = {}, ...k) {
  const e = document.createElement(tag);
  for (const [n, v] of Object.entries(a)) {
    if (n === 'class') e.className = v;
    else if (n.startsWith('on')) e.addEventListener(n.slice(2), v);
    else if (v === true) e.setAttribute(n, '');
    else if (v !== false && v != null) e.setAttribute(n, v);
  }
  for (const c of k.flat()) e.append(c);
  return e;
}
const fmt = n => n == null ? '' : n < 1024 ? n + ' B' : n < 1048576 ? (n / 1024).toFixed(1) + ' KB' : n < 1073741824 ? (n / 1048576).toFixed(1) + ' MB' : (n / 1073741824).toFixed(2) + ' GB';
const tick = () => new Promise(r => setTimeout(r));
let toastT;
function toast(m) { const t = $('#toast'); t.textContent = m; t.style.display = 'block'; clearTimeout(toastT); toastT = setTimeout(() => t.style.display = 'none', 3600) }
const base = p => p.split('/').pop() || 'file';

/* ---------- 설치 / 서비스워커 ---------- */
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
let deferredInstall = null;
window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); deferredInstall = e; $('#install').hidden = false });
$('#install').onclick = async () => { if (!deferredInstall) return; deferredInstall.prompt(); await deferredInstall.userChoice.catch(() => {}); deferredInstall = null; $('#install').hidden = true };
window.addEventListener('appinstalled', () => { $('#install').hidden = true });

/* ---------- 추가 도구(libarchive: 7z, RAR 등) ---------- */
const LIB_DIR = './vendor/libarchive/';
let libAvail = false, libMod = null;
async function probeLib() {
  try { const r = await fetch(LIB_DIR + 'libarchive.js'); libAvail = r.ok } catch (_) { libAvail = false }
  $('#fmt option[value="7z"]').disabled = !libAvail;
  $('#fmt option[value="7z"]').textContent = libAvail ? '.7z' : '.7z (추가 도구 필요)';
  $('#fmtNote').textContent = libAvail
    ? '지원 형식: ZIP, TAR, TAR.GZ, GZ, 7Z, RAR, XZ, BZ2 등 (암호 압축 포함)'
    : '지금 열 수 있는 형식: ZIP, TAR, TAR.GZ, GZ. 7Z·RAR 등은 README의 추가 도구 설치 후 사용할 수 있습니다.';
  syncFmtUi();
}
async function loadLib() {
  if (libMod) return libMod;
  if (!libAvail) throw new Error('7Z·RAR 처리 도구가 설치되어 있지 않습니다 (README 참고)');
  libMod = await import(LIB_DIR + 'libarchive.js');
  libMod.Archive.init({ workerUrl: new URL(LIB_DIR + 'worker-bundle.js', import.meta.url).href });
  return libMod;
}

/* ---------- 저장 ---------- */
function anchorDownload(name, blob) {
  const url = URL.createObjectURL(blob), a = h('a', { href: url, download: name });
  document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 60000);
}
async function saveFile(name, data) {
  const blob = data instanceof Blob ? data : new Blob([data]);
  if (window.showSaveFilePicker) {
    try {
      const fh = await showSaveFilePicker({ suggestedName: name });
      const w = await fh.createWritable(); await w.write(blob); await w.close(); toast('저장했습니다: ' + fh.name); return true;
    } catch (e) { if (e && e.name === 'AbortError') return false }
  }
  anchorDownload(name, blob); toast('내려받기를 시작했습니다: ' + name); return true;
}

/* ================= 압축 탭 ================= */
let items = []; // {path,size,file?|data?,mtime}
function addItem(it) { it.path = clean(it.path); if (!it.path) return; const i = items.findIndex(x => x.path === it.path); if (i >= 0) items[i] = it; else items.push(it) }
function renderItems() {
  const L = $('#list1'); L.hidden = !items.length; L.replaceChildren();
  const tot = items.reduce((s, x) => s + x.size, 0);
  $('#st1').replaceChildren(h('span', {}, '항목 ', h('b', {}, String(items.length))), h('span', {}, '원본 합계 ', h('b', {}, fmt(tot))));
  items.forEach((it, i) => {
    const k = it.path.lastIndexOf('/');
    L.append(h('div', { class: 'it' },
      h('div', { class: 'nm' }, k >= 0 ? h('span', { class: 'dir' }, it.path.slice(0, k + 1)) : '', it.path.slice(k + 1)),
      h('div', { class: 'sz' }, fmt(it.size)),
      h('button', { class: 'b sm', 'aria-label': '삭제', onclick: () => { items.splice(i, 1); renderItems() } }, '✕')));
  });
}
function addFiles(list) { for (const f of list) addItem({ path: f.webkitRelativePath || f.name, size: f.size, file: f, mtime: f.lastModified }); renderItems() }
$('#addF').onclick = () => $('#fileIn').click(); $('#addD').onclick = () => $('#dirIn').click();
$('#fileIn').onchange = e => { addFiles(e.target.files); e.target.value = '' };
$('#dirIn').onchange = e => { addFiles(e.target.files); e.target.value = '' };
$('#clr').onclick = () => { items = []; $('#res1').replaceChildren(); renderItems() };
async function walk(entry, out) {
  if (entry.isFile) await new Promise(r => entry.file(f => { out.push({ f, path: entry.fullPath.replace(/^\//, '') }); r() }, r));
  else if (entry.isDirectory) { const rd = entry.createReader(); for (;;) { const b = await new Promise((r, j) => rd.readEntries(r, j)); if (!b.length) break; for (const c of b) await walk(c, out) } }
}
function dnd(zone, fn) {
  ['dragenter', 'dragover'].forEach(t => zone.addEventListener(t, e => { e.preventDefault(); zone.classList.add('over') }));
  ['dragleave', 'drop'].forEach(t => zone.addEventListener(t, e => { e.preventDefault(); zone.classList.remove('over') }));
  zone.addEventListener('drop', e => fn(e.dataTransfer));
}
dnd($('#drop1'), async dt => {
  const out = [], its = [...(dt.items || [])].map(i => i.webkitGetAsEntry && i.webkitGetAsEntry()).filter(Boolean);
  try { if (its.length) for (const en of its) await walk(en, out); else for (const f of dt.files) out.push({ f, path: f.name }) } catch (_) { toast('일부 항목을 읽지 못했습니다') }
  for (const o of out) addItem({ path: o.path, size: o.f.size, file: o.f, mtime: o.f.lastModified });
  renderItems();
});
function syncFmtUi() {
  const f = $('#fmt').value;
  $('#pwRow').hidden = !(libAvail && (f === 'zip' || f === '7z'));
  $('#defRow').hidden = f === '7z';
  $('#useDef').parentElement.style.display = (f === 'zip') ? '' : 'none';
}
$('#fmt').onchange = syncFmtUi;
async function libWrite(list, name, fmtKey, pw) {
  const { Archive, ArchiveFormat, ArchiveCompression } = await loadLib();
  const pick = (E, rx) => { for (const [k, v] of Object.entries(E || {})) if (rx.test(k) || rx.test(String(v))) return v };
  const format = fmtKey === '7z' ? pick(ArchiveFormat, /7/) : pick(ArchiveFormat, /^zip$/i);
  const compression = pick(ArchiveCompression, /none/i);
  const files = list.map(x => ({ file: new File([x.data], base(x.path), { lastModified: x.mtime || Date.now() }), pathname: x.path }));
  const args = { files, outputFileName: name, format, passphrase: pw || null };
  if (compression !== undefined) args.compression = compression;
  return await Archive.write(args);
}
$('#go').onclick = async () => {
  if (!items.length) { toast('압축할 파일을 먼저 추가하세요'); return }
  const f = $('#fmt').value, useDef = $('#useDef').checked, pw = $('#zpw').value, pg = $('#pg1'), res = $('#res1'), btn = $('#go');
  const ext = { zip: '.zip', tgz: '.tar.gz', tar: '.tar', '7z': '.7z' }[f];
  const name = (clean($('#zname').value) || '압축파일') + ext;
  btn.disabled = true; pg.hidden = false; pg.max = items.length; pg.value = 0; res.replaceChildren();
  try {
    const list = []; let tot = 0;
    for (const it of items) {
      const data = it.data || new Uint8Array(await it.file.arrayBuffer());
      list.push({ path: it.path, data, mtime: it.mtime }); tot += data.length; pg.value = list.length; await tick();
    }
    let blob;
    if (f === '7z' || (f === 'zip' && pw)) { pg.removeAttribute('value'); blob = await libWrite(list, name, f, pw) }
    else if (f === 'zip') {
      if (list.length > 65535) throw new Error('항목이 너무 많습니다(최대 65,535개)');
      pg.value = 0; const files = [];
      for (const x of list) { files.push(await zipFile(x.path, x.data, useDef, x.mtime)); pg.value = files.length; await tick() }
      blob = buildZip(files);
    } else {
      blob = buildTar(list);
      if (f === 'tgz') blob = new Blob([await gzip(new Uint8Array(await blob.arrayBuffer()))], { type: 'application/gzip' });
    }
    const ratio = tot ? Math.max(0, Math.round((1 - blob.size / tot) * 100)) : 0;
    res.append(h('div', { class: 'ok', style: 'font-weight:700' }, '완료: ' + name),
      h('div', { class: 'stat' }, h('span', {}, '원본 ', h('b', {}, fmt(tot))), h('span', {}, '결과 ', h('b', {}, fmt(blob.size))), h('span', {}, '절감 ', h('b', {}, ratio + '%'))),
      h('button', { class: 'b pri', onclick: () => saveFile(name, blob) }, '저장'));
  } catch (e) { res.append(h('div', { class: 'err' }, '실패: ' + e.message)) }
  btn.disabled = false; pg.hidden = true;
};

/* ================= 해제 탭 ================= */
// arc = {name, entries:[{path,isDir,size,csize,mtime,enc,get()}]}
let arc = null, sel = new Set(), stat = new Map(), lastFile = null, arcHandle = null;
const stripExt = n => n.replace(/\.(tar\.gz|tgz|tar|zip|7z|rar|gz|xz|bz2)$/i, '');

async function openArchive(file, password, handle) {
  lastFile = file; arcHandle = handle || null; $('#pwBox').hidden = true;
  try {
    const ab = await file.arrayBuffer(), u8 = new Uint8Array(ab);
    let kind = sniff(u8), entries;
    if (kind === 'zip') {
      const z = parseZip(ab);
      if (z.some(e => e.enc) && libAvail) kind = 'lib';
      else entries = z.map(e => ({ path: e.path, isDir: e.isDir, size: e.size, csize: e.csize, mtime: e.mtime, enc: e.enc, get: () => extractZip(ab, e) }));
    }
    if (kind === 'gzip') {
      const raw = await gunzip(u8);
      if (sniff(raw) === 'tar') kind = 'tar-data', entries = tarEntries(raw);
      else entries = [{ path: file.name.replace(/\.gz$/i, '') || 'file', isDir: false, size: raw.length, csize: u8.length, get: async () => raw }];
    } else if (kind === 'tar') entries = tarEntries(u8);
    else if (kind !== 'zip' && !entries) kind = 'lib';
    if (!entries) {
      if (!libAvail) throw new Error('이 형식(' + (sniff(u8) === 'unknown' ? '알 수 없음' : sniff(u8).toUpperCase()) + ')은 추가 도구가 있어야 열 수 있습니다. README를 확인하세요');
      entries = await libEntries(file, password);
      if (!entries) return; // 암호 입력 대기
    }
    arc = { name: file.name, entries }; sel = new Set(); stat = new Map(); $('#flt').value = ''; renderArc();
  } catch (e) { toast(e.message) }
}
function tarEntries(u8) { return parseTar(u8).map(e => ({ path: e.path, isDir: e.isDir, size: e.size, mtime: e.mtime, get: async () => e.data })) }
async function libEntries(file, password) {
  const { Archive } = await loadLib();
  const a = await Archive.open(file);
  const encd = await a.hasEncryptedData();
  if (encd && !password) { $('#pwBox').hidden = false; $('#openPw').focus(); toast('암호가 필요한 압축 파일입니다'); return null }
  if (encd) await a.usePassword(password);
  const arr = await a.getFilesArray();
  return arr.map(x => {
    const p = clean(((x.path || '') + (x.file.name || '')));
    return { path: p, isDir: false, size: x.file.size, enc: !!encd, get: async () => new Uint8Array(await (await x.file.extract()).arrayBuffer()) };
  });
}
$('#openPwGo').onclick = () => lastFile && openArchive(lastFile, $('#openPw').value, arcHandle);
// 파일 핸들로 열면 '압축 파일이 있는 폴더'에서 시작하는 폴더 선택 창을 띄울 수 있습니다.
$('#openZ').onclick = async () => {
  if (window.showOpenFilePicker) {
    try { const [fh] = await showOpenFilePicker({ id: 'zipmgr-open' }); openArchive(await fh.getFile(), undefined, fh) } catch (e) { /* 취소 */ }
  } else $('#zipIn').click();
};
$('#zipIn').onchange = e => { if (e.target.files[0]) openArchive(e.target.files[0]); e.target.value = '' };
dnd($('#drop2'), async dt => {
  const it = dt.items && dt.items[0], hp = it && it.getAsFileSystemHandle ? it.getAsFileSystemHandle() : null, f0 = dt.files && dt.files[0];
  let handle = null; try { const hd = hp && await hp; if (hd && hd.kind === 'file') handle = hd } catch (_) {}
  const f = handle ? await handle.getFile() : f0; if (f) openArchive(f, undefined, handle);
});

function visible() { const q = $('#flt').value.trim().toLowerCase(); return arc.entries.map((e, i) => ({ e, i })).filter(x => !x.e.isDir && (!q || x.e.path.toLowerCase().includes(q))) }
function renderArc() {
  $('#arc').hidden = !arc; if (!arc) return;
  $('#arcName').textContent = arc.name;
  const fl = arc.entries.filter(e => !e.isDir), u = fl.reduce((s, e) => s + (e.size || 0), 0);
  $('#st2').replaceChildren(h('span', {}, '파일 ', h('b', {}, String(fl.length))), h('span', {}, '원본 ', h('b', {}, fmt(u))), h('span', {}, '선택 ', h('b', { id: 'selCnt' }, String(sel.size))));
  const L = $('#list2'); L.replaceChildren();
  const v = visible();
  if (!v.length) L.append(h('div', { class: 'it mute' }, '표시할 항목이 없습니다'));
  for (const { e, i } of v) {
    const k = e.path.lastIndexOf('/'), s = stat.get(i);
    L.append(h('div', { class: 'it' },
      h('input', { type: 'checkbox', 'aria-label': '선택', checked: sel.has(i), onchange: ev => { ev.target.checked ? sel.add(i) : sel.delete(i); $('#selCnt').textContent = sel.size } }),
      h('div', { class: 'nm' }, k >= 0 ? h('span', { class: 'dir' }, e.path.slice(0, k + 1)) : '', e.path.slice(k + 1),
        e.enc && !libAvail ? h('span', { class: 'err' }, ' (암호화)') : '', s ? h('span', { class: s.ok ? 'ok' : 'err' }, s.ok ? ' ✓' : ' ✗ ' + s.msg) : ''),
      h('div', { class: 'sz' }, fmt(e.size)),
      h('button', { class: 'b sm', onclick: () => preview(i) }, '보기'),
      h('button', { class: 'b sm', onclick: () => saveOne(i) }, '저장')));
  }
  $('#destPath').textContent = window.showDirectoryPicker
    ? '압축 파일이 있는 폴더' + ($('#mkSub').checked ? ' › ' + subName() + '/' : '')
    : '브라우저 다운로드 폴더 (파일을 하나씩 받습니다)';
  $('#mkSub').parentElement.style.display = window.showDirectoryPicker ? '' : 'none';
  $('#outNote').textContent = window.showDirectoryPicker
    ? "'여기에 풀기'를 누르면 압축 파일이 있는 폴더에서 폴더 선택 창이 열립니다. '폴더 선택'만 한 번 누르면 그 안에 새 폴더가 만들어져 풀립니다. 아무것도 선택하지 않으면 전체를 풉니다."
    : '이 브라우저는 폴더 선택을 지원하지 않아 파일을 하나씩 내려받습니다. 아무것도 선택하지 않으면 전체를 내려받습니다.';
}
$('#flt').oninput = () => arc && renderArc();
$('#mkSub').onchange = () => arc && renderArc();
$('#selAll').onclick = () => { if (!arc) return; visible().forEach(x => sel.add(x.i)); renderArc() };
$('#selNone').onclick = () => { sel.clear(); renderArc() };
async function saveOne(i) {
  const e = arc.entries[i];
  try { const d = await e.get(); stat.set(i, { ok: true }); await saveFile(base(e.path), d) } catch (er) { stat.set(i, { ok: false, msg: er.message }); toast(er.message) }
  renderArc();
}
function targets() { return (sel.size ? [...sel] : arc.entries.map((_, i) => i).filter(i => !arc.entries[i].isDir)).sort((a, b) => a - b) }
const subName = () => clean(stripExt(arc.name)) || '압축해제';
async function extractTo(where) {
  if (!arc) return;
  const idx = targets(), btn = where === 'here' ? $('#toHere') : $('#toOther'), label = btn.textContent;
  let root = null;
  if (window.showDirectoryPicker) {
    // 'here': 압축 파일이 있는 폴더에서 시작 (파일 핸들이 없으면 다운로드 폴더). 'other': 마지막으로 고른 다른 위치에서 시작.
    const opts = where === 'here' ? { mode: 'readwrite', id: 'zipmgr-here', startIn: arcHandle || 'downloads' } : { mode: 'readwrite', id: 'zipmgr-other' };
    try { root = await showDirectoryPicker(opts) }
    catch (e) {
      if (e && e.name === 'AbortError') return;
      toast('브라우저가 이 폴더를 허용하지 않습니다(다운로드·문서·바탕화면 폴더 자체는 막혀 있음). 그 안의 하위 폴더를 선택하세요'); return;
    }
    if ($('#mkSub').checked) {
      try { root = await root.getDirectoryHandle(subName(), { create: true }) } catch (e) { toast('폴더를 만들지 못했습니다'); return }
    }
  }
  $('#toHere').disabled = $('#toOther').disabled = true; let ok = 0, bad = 0;
  for (const i of idx) {
    const e = arc.entries[i];
    try {
      const d = await e.get();
      if (root) {
        let dir = root; const parts = e.path.split('/'), fname = parts.pop();
        for (const p of parts) dir = await dir.getDirectoryHandle(p, { create: true });
        const fh = await dir.getFileHandle(fname, { create: true }), w = await fh.createWritable(); await w.write(d); await w.close();
      } else { anchorDownload(base(e.path), new Blob([d])); await new Promise(r => setTimeout(r, 350)) }
      stat.set(i, { ok: true }); ok++;
    } catch (er) { stat.set(i, { ok: false, msg: er.message }); bad++ }
    btn.textContent = '푸는 중… ' + (ok + bad) + '/' + idx.length; if ((ok + bad) % 5 === 0) await tick();
  }
  $('#toHere').disabled = $('#toOther').disabled = false; btn.textContent = label; renderArc();
  toast(bad ? ok + '개 완료, ' + bad + '개 실패' : ok + '개 파일을 풀었습니다');
}
$('#toHere').onclick = () => extractTo('here');
$('#toOther').onclick = () => extractTo('other');
$('#toComp').onclick = async () => {
  if (!sel.size) { toast('먼저 항목을 선택하세요'); return }
  const b = $('#toComp'); b.disabled = true; let n = 0;
  for (const i of [...sel].sort((a, b) => a - b)) {
    const e = arc.entries[i];
    try { const d = await e.get(); addItem({ path: e.path, size: d.length, data: d, mtime: e.mtime }); n++ } catch (er) { stat.set(i, { ok: false, msg: er.message }) }
    await tick();
  }
  b.disabled = false; renderItems(); renderArc(); toast(n + '개 항목을 압축 탭에 담았습니다'); tab(0);
};
$('#verify').onclick = async () => {
  const b = $('#verify'); b.disabled = true; let bad = 0, n = 0;
  for (let i = 0; i < arc.entries.length; i++) {
    const e = arc.entries[i]; if (e.isDir) continue; n++;
    try { await e.get(); stat.set(i, { ok: true }) } catch (er) { bad++; stat.set(i, { ok: false, msg: er.message }) }
    if (n % 10 === 0) { b.textContent = '검사 중… ' + n; await tick() }
  }
  b.disabled = false; b.textContent = '무결성 검사'; renderArc(); toast(bad ? bad + '개 항목에 문제가 있습니다' : '모든 항목이 정상입니다');
};

/* ---------- 미리보기 ---------- */
const TXT = /\.(txt|md|json|csv|tsv|xml|html?|css|js|ts|py|java|c|cpp|h|log|ini|ya?ml|srt|sh|sql)$/i;
const IMG = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' };
let pvUrl = null;
async function preview(i) {
  const e = arc.entries[i], box = $('#pvB');
  box.replaceChildren(h('div', { class: 'mute' }, '불러오는 중…')); $('#pvT').textContent = e.path; $('#pv').style.display = 'flex';
  try {
    const d = await e.get(); stat.set(i, { ok: true }); const ext = (e.path.split('.').pop() || '').toLowerCase();
    if (pvUrl) { URL.revokeObjectURL(pvUrl); pvUrl = null }
    if (IMG[ext]) { pvUrl = URL.createObjectURL(new Blob([d], { type: IMG[ext] })); box.replaceChildren(h('img', { src: pvUrl, alt: e.path })) }
    else if (TXT.test(e.path)) { const t = new TextDecoder().decode(d.subarray(0, 60000)); box.replaceChildren(h('pre', {}, t + (d.length > 60000 ? '\n\n… (앞부분만 표시)' : ''))) }
    else box.replaceChildren(h('div', { class: 'mute' }, '미리보기를 지원하지 않는 형식입니다. 크기 ' + fmt(d.length)));
  } catch (er) { stat.set(i, { ok: false, msg: er.message }); box.replaceChildren(h('div', { class: 'err' }, er.message)) }
  renderArc();
}
function closePv() { $('#pv').style.display = 'none'; if (pvUrl) { URL.revokeObjectURL(pvUrl); pvUrl = null } }
$('#pvX').onclick = closePv; $('#pv').addEventListener('click', e => { if (e.target.id === 'pv') closePv() });

/* ---------- 탭 / 시작 ---------- */
function tab(n) { [['t1', 'p1'], ['t2', 'p2']].forEach(([t, p], i) => { $('#' + t).setAttribute('aria-selected', i === n); $('#' + p).hidden = i !== n }) }
$('#t1').onclick = () => tab(0); $('#t2').onclick = () => tab(1);
renderItems(); probeLib();
if (typeof CompressionStream === 'undefined') toast('이 브라우저는 압축 기능을 지원하지 않습니다. 최신 Chrome·Edge를 사용하세요');
