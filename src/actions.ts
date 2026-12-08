// Every event handler on the page, by the name templates use in on(). The
// names are a type, so a typo in a template is a compile error.
import { defineActions, toggleFold, val } from './dom.ts';
import { go, goGroup, isView } from './router.ts';
import { bandsActions } from './bands.ts';
import { discoverActions } from './discover.ts';
import { finderActions } from './finder.ts';
import { headerActions } from './header.ts';
import { lengthsActions } from './lengths.ts';
import { personActions } from './person.ts';
import { picksActions } from './picks.ts';
import { predictionActions } from './predictions/view.ts';
import { profileActions } from './profile.ts';
import { renderActions } from './render.ts';
import { settingsActions } from './settings.ts';
import { showsActions } from './shows.ts';
import { taperActions } from './tapers.ts';
import { trackingActions } from './tracking.ts';
import { userActions } from './users.ts';
import { versionActions } from './versions.ts';

const common = defineActions({
    fold: toggleFold,
    goGroup: el => { const g = val(el); return g === 'explore' || g === 'community' ? goGroup(g) : undefined; },
    goView: el => { const v = val(el); return isView(v) ? go(v) : undefined; },
    /** A "?" was tapped: touch screens can't hover, so it opens on a tap (closed by the next tap, see main.ts). */
    help: el => { el.classList.toggle('open'); },
    /** A search box lost focus: hide its dropdown unless focus moved into it. */
    dropdownBlur: (el, ev) => {
        const dd = el.nextElementSibling;
        const to = (ev as FocusEvent).relatedTarget;
        if (dd instanceof HTMLElement && !(to instanceof Node && dd.contains(to))) dd.hidden = true;
    },
});

export const actions = {
    ...common, ...bandsActions, ...discoverActions, ...finderActions, ...headerActions, ...lengthsActions,
    ...personActions, ...picksActions, ...predictionActions, ...profileActions, ...renderActions,
    ...settingsActions, ...showsActions, ...taperActions, ...trackingActions, ...userActions, ...versionActions,
};
export type ActionName = keyof typeof actions;
