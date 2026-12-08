// Startup: wire events, open the view the URL names, re-render on log in/out.
import { actions } from './actions.ts';
import { $, listen, toast } from './dom.ts';
import { songSort } from './finder.ts';
import { renderHeader } from './header.ts';
import { adoptSearchView, applyHash, go, refresh } from './router.ts';
import { onAuth, recovering } from './state.ts';
import { lastUpdated } from './changelog.ts';

listen(actions);

document.querySelectorAll<HTMLInputElement>('.song-sort').forEach(c => { c.checked = songSort === 'album'; });
renderHeader();
onAuth(() => { renderHeader(); (recovering ? go('settings') : refresh()).catch((e: unknown) => { toast(String(e)); }); });
adoptSearchView();
applyHash();
window.addEventListener('hashchange', applyHash);
// any tap outside an open "?" closes it (pointerdown, because iOS sends no click for taps on plain text)
document.addEventListener('pointerdown', e => {
    document.querySelectorAll('.help.open').forEach(h => { if (!(e.target instanceof Node && h.contains(e.target))) h.classList.remove('open'); });
});

lastUpdated().then(date => {
    if (date === undefined) return;
    $('lastUpdated').textContent = date;
    $('lastUpdatedLabel').hidden = false;
}).catch(() => undefined);
