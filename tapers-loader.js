// Loads tapers.json (the source of truth: edit that, not this): taper → site
// account links and the in-memoriam list. Loaded before index.js, which waits
// for TAPERS_READY before rendering shows, so credits render complete.
const TAPER_ACCOUNTS = {};   // taper name → username
const TAPERS_IN_MEMORIAM = new Set();
const ripTag = name => TAPERS_IN_MEMORIAM.has(name) ? '<span class="rip-tag">RIP</span>' : '';

const TAPERS_READY = fetch('tapers.json')
    .then(r => r.ok ? r.json() : Promise.reject(new Error('HTTP ' + r.status)))
    .then(data => {
        Object.assign(TAPER_ACCOUNTS, data.accounts || {});
        for (const name of data.in_memoriam || []) TAPERS_IN_MEMORIAM.add(name);
        return TAPER_ACCOUNTS;
    })
    .catch(err => {
        console.error('failed to load tapers.json', err);
        return TAPER_ACCOUNTS;
    });
