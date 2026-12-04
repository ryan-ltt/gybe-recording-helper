// ─── TAPERS ─────────────────────────────────────────────────────────────────
// Recordings carry `taper` and `mastered_by` name lists (setlists.json, filled in
// by tapers.py). tapers.json's `accounts` links a taper name to a site username;
// that's edited by hand.
const TAPER_ACCOUNTS = {};   // taper name → username

const TAPERS_READY = fetch('tapers.json')
    .then(r => r.ok ? r.json() : Promise.reject(new Error('HTTP ' + r.status)))
    .then(data => Object.assign(TAPER_ACCOUNTS, data.accounts || {}))
    .catch(err => {
        console.error('failed to load tapers.json', err);
        return TAPER_ACCOUNTS;
    });

const TAPER_CLAIM_NOTE = `is this you? if you have an account here, message <b>AyyCap</b> on discord to link your taper name to it.`;

// A taper's name as a link to their page (#tapers?name=…). The name goes in a
// data attribute, not the onclick, so names with quotes are safe.
function taperLink(name) {
    const n = escapeHtml(name);
    return `<a class="taper-link" href="#tapers?name=${encodeURIComponent(name)}" data-taper="${n}" title="everything ${n} taped" onclick="return onTaperLinkClick(event, this.dataset.taper)">${n}</a>`;
}

function onTaperLinkClick(e, name) {
    e.stopPropagation();                 // links sit inside clickable rows and cards
    if (e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return true;
    e.preventDefault();
    openTaperView(name);
    return false;
}

// "taped by A, B · mastered by C", or '' when a recording has no credits.
function recCreditsHtml(rec, { mastered = true } = {}) {
    const parts = [];
    if (rec.taper?.length) parts.push('taped by ' + rec.taper.map(taperLink).join(', '));
    if (mastered && rec.mastered_by?.length) parts.push('mastered by ' + rec.mastered_by.map(taperLink).join(', '));
    return parts.join(' · ');
}

// name → { taped: [{show, rec, i}], mastered: [...] }
function collectTaperCredits() {
    const byName = {};
    const add = (name, role, entry) => {
        byName[name] ||= { taped: [], mastered: [] };
        byName[name][role].push(entry);
    };
    for (const show of shows) {
        show.recordings.forEach((rec, i) => {
            const entry = { show, rec, i };
            for (const n of rec.taper || []) add(n, 'taped', entry);
            for (const n of rec.mastered_by || []) add(n, 'mastered', entry);
        });
    }
    return byName;
}

// ── Tapers tab: one card per taper, like the users tab ──
// #tapers lists them; #tapers?name=… opens that taper's card. Tapers with a
// single recording and no linked account are hidden unless the switch is on
// (or a link points at one of them).
let taperCards = [];   // [{ name, taped, mastered }] in display order; card ids are indexes

const isOneOffTaper = t => t.taped.length + t.mastered.length <= 1 && !TAPER_ACCOUNTS[t.name];

async function openTaperView(name) {
    setTabQuery('tapers', name ? new URLSearchParams({ name }) : null);
    switchTab('tapers');
    await renderTapersTab(name);
}

async function renderTapersTab(openName = '') {
    const container = document.getElementById('tapersContainer');
    if (!shows.length) return;          // the data load renders it (restoreTabState)
    await TAPERS_READY;
    const credits = collectTaperCredits();
    const sortBy = document.getElementById('tapersSort').value;
    const showOneOff = document.getElementById('tapersShowOneOff').checked;
    const all = Object.entries(credits).map(([name, c]) => ({ name, ...c }));
    const total = t => t.taped.length + t.mastered.length;
    all.sort((a, b) => sortBy === 'name'
        ? a.name.localeCompare(b.name, undefined, { sensitivity: 'base' })
        : (b.taped.length - a.taped.length) || (total(b) - total(a)) || a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));

    const hiddenCount = all.filter(isOneOffTaper).length;
    document.getElementById('tapersOneOffCount').textContent = hiddenCount ? ` (${hiddenCount})` : '';
    taperCards = all.filter(t => showOneOff || !isOneOffTaper(t) || t.name === openName);

    container.innerHTML = taperCards.map((t, i) => {
        const meta = [t.taped.length && `${t.taped.length} taped`, t.mastered.length && `${t.mastered.length} mastered`].filter(Boolean);
        const account = TAPER_ACCOUNTS[t.name];
        const accountTag = account
            ? `<span class="user-taper-tag">account: <a class="taper-link" href="#users?user=${encodeURIComponent(account)}" data-user="${escapeHtml(account)}" onclick="return onUserLinkClick(event, this.dataset.user)">${escapeHtml(account)}</a></span>`
            : '';
        return `<div class="era-block" id="tcard-${i}">
            <div class="era-header" onclick="toggleTaperCard(${i})">
                <div><div class="era-title">${escapeHtml(t.name)}${accountTag}</div></div>
                <div style="display:flex;align-items:center;gap:16px;">
                    <div class="era-meta">${meta.join(' · ')}</div>
                    <div class="era-toggle" id="ttoggle-${i}">+</div>
                </div>
            </div>
            <div class="era-body" id="tbody-${i}"></div>
        </div>`;
    }).join('') || `<p class="taper-sub">no tapers.</p>`;
    filterTapers(document.getElementById('tapersFilter').value);

    if (openName) {
        const i = taperCards.findIndex(t => t.name === openName);
        if (i < 0) { notifyError(`no recordings credited to ${openName}.`); return; }
        toggleTaperCard(i, true);
        document.getElementById('tcard-' + i).scrollIntoView({ block: 'start' });
    }
}

function toggleTaperCard(i, open) {
    const body = document.getElementById('tbody-' + i);
    const isOpen = body.classList.toggle('open', open ?? !body.classList.contains('open'));
    document.getElementById('ttoggle-' + i).textContent = isOpen ? '−' : '+';
    if (isOpen && !body.dataset.rendered) {
        body.dataset.rendered = '1';
        renderTaperBody(i);
    }
    // the URL names the card last opened, so it can be shared
    if (isOpen) setTabQuery('tapers', new URLSearchParams({ name: taperCards[i].name }));
    else if (new URLSearchParams(tabQuery.tapers || '').get('name') === taperCards[i].name) setTabQuery('tapers', null);
}

// Card body, laid out like a user's card: taped / mastered sub-tabs, then the
// recordings grouped by year. A row expands to its credits, source and setlist.
const taperTabState = {};   // taper name → 'taped' | 'mastered'

function renderTaperBody(i) {
    const t = taperCards[i];
    const body = document.getElementById('tbody-' + i);
    const active = taperTabState[t.name] || (t.taped.length ? 'taped' : 'mastered');
    const list = t[active];

    const byYear = {};
    for (const entry of list) (byYear[entry.show.date.slice(0, 4)] ||= []).push(entry);
    const open = list.length < 10;
    const listHtml = !list.length
        ? `<p style="font-family:Monaco,'JetBrains Mono',monospace;font-size:12px;color:inherit;margin:0;">no recordings ${active}.</p>`
        : Object.keys(byYear).sort().map(year => {
            const rows = byYear[year].map(({ show, rec, i: ri }) => {
                const id = `t${i}-sl-${show.date.replace(/\W/g, '-')}-${ri}`;
                const credits = recCreditsHtml(rec);
                const source = rec.source && rec.source !== 'unknown' ? rec.source : '';
                const details = [
                    credits,
                    source && `<span class="muted">source:</span> ${escapeHtml(source)}`,
                ].filter(Boolean).join('<br>');
                const setlist = show.songs.filter(song => !/\(soundcheck\)/i.test(song)).join('<br>');
                const expand = details + (details && setlist ? '<div class="taper-rec-setlist">' + setlist + '</div>' : setlist);
                return `<div class="era-show-row"${expand ? ` onclick="toggleShowSetlist('${id}')" style="cursor:pointer;"` : ''}>
                    <span class="era-show-date">${showLink(show.date, show.date.replace(/[a-z]$/, ''))}</span>
                    <span class="era-show-venue">${escapeHtml(show.venue)}</span>
                    <span class="era-show-recs" onclick="event.stopPropagation()"><a ${recLinkAttrs(show.date, rec)}>[${ri + 1}]</a></span>
                    <span class="era-show-toggle"${expand ? ` id="tgl-${id}"` : ' style="visibility:hidden"'}>+</span>
                </div>
                ${expand ? `<div class="era-show-setlist" id="${id}">${expand}</div>` : ''}`;
            }).join('');
            const n = byYear[year].length;
            const key = `${i}-${year}-${active}`;
            return `<div class="user-year-group">
                <div class="user-year-header" onclick="toggleTaperYear('${key}')">
                    <div class="user-year-label">${year}</div>
                    <div class="user-year-meta">
                        <span>${n} recording${n !== 1 ? 's' : ''}</span>
                        <span id="tytgl-${key}">${open ? '−' : '+'}</span>
                    </div>
                </div>
                <div class="user-year-body${open ? ' open' : ''}" id="tybody-${key}">${rows}</div>
            </div>`;
        }).join('');

    const tab = (name, label) => `<button style="font-family:Monaco,'JetBrains Mono',monospace;font-size:12px;padding:5px 14px;border:none;background:none;cursor:pointer;border-bottom:3px solid ${active === name ? 'black' : 'transparent'};margin-bottom:-2px;${active === name ? 'font-weight:bold;' : ''}" onclick="switchTaperTab(${i},'${name}')">${label} (${t[name].length})</button>`;
    const claim = TAPER_ACCOUNTS[t.name] ? '' : `<div class="dim" style="font-family:Monaco,'JetBrains Mono',monospace;font-size:11px;margin-top:16px;">${TAPER_CLAIM_NOTE}</div>`;
    body.innerHTML = `
        <div class="taper-card-tabs" style="display:flex;gap:0;border-bottom:2px solid black;margin-bottom:12px;">
            ${tab('taped', 'taped')}${tab('mastered', 'mastered')}
        </div>
        ${listHtml}
        ${claim}`;
}

function switchTaperTab(i, tab) {
    taperTabState[taperCards[i].name] = tab;
    renderTaperBody(i);
}

function toggleTaperYear(key) {
    const body = document.getElementById('tybody-' + key);
    if (!body) return;
    const isOpen = body.classList.toggle('open');
    document.getElementById('tytgl-' + key).textContent = isOpen ? '−' : '+';
}

function filterTapers(query) {
    const q = query.toLowerCase().trim();
    taperCards.forEach((t, i) => {
        document.getElementById('tcard-' + i).style.display = !q || t.name.toLowerCase().includes(q) ? '' : 'none';
    });
}

function toggleTapersOneOff(on) {
    localStorage.setItem('tapersShowOneOff', on ? '1' : '0');
    renderTapersTab();
}

// ── #users?user=name: open that user's card on the users tab ──
let usersLoadPromise = null;

function onUserLinkClick(e, username) {
    e.stopPropagation();
    if (e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return true;
    e.preventDefault();
    setTabQuery('users', new URLSearchParams({ user: username }));
    switchTab('users');
    openUserCard(username);
    return false;
}

async function openUserCard(username) {
    if (!usersLoaded) usersLoadPromise = loadUsers();
    await usersLoadPromise;
    const profile = usersData.find(p => p.username.toLowerCase() === username.toLowerCase());
    if (!profile) { notifyError(`${username}'s profile isn't public.`); return; }
    const uid = profile.user_id.replace(/-/g, '');
    const body = document.getElementById('ubody-' + uid);
    if (!body) return;
    if (!body.classList.contains('open')) toggleUser(uid);
    document.getElementById('ucard-' + uid).scrollIntoView({ block: 'start' });
}

// Taper names linked to a username, for the users tab.
function tapersForUsername(username) {
    return Object.keys(TAPER_ACCOUNTS).filter(n => TAPER_ACCOUNTS[n].toLowerCase() === username.toLowerCase());
}
