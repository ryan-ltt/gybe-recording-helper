// Startup: wire events, open the view the URL names, re-render on log in/out.
import { actions } from './actions.ts';
import { $, listen, toast } from './dom.ts';
import { songSort } from './finder.ts';
import { renderHeader } from './header.ts';
import { adoptSearchView, applyHash, go, refresh } from './router.ts';
import { onAuth, recovering } from './state.ts';
import './changelog.ts';

listen(actions);

document.querySelectorAll<HTMLInputElement>('.song-sort').forEach(c => { c.checked = songSort === 'album'; });
renderHeader();
onAuth(() => { renderHeader(); (recovering ? go('settings') : refresh()).catch((e: unknown) => { toast(String(e)); }); });
adoptSearchView();
applyHash();
window.addEventListener('hashchange', applyHash);

fetch('.last-update').then(r => r.ok ? r.text() : '').then(date => {
    if (date.trim() === '') return;
    $('lastUpdated').textContent = date.trim();
    $('lastUpdatedLabel').hidden = false;
}).catch(() => undefined);
