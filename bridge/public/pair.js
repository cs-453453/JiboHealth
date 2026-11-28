'use strict';

const code = window.location.hash.slice(1);
const instructions = document.getElementById('instructions');
const app = document.getElementById('open-app');

if (/^[a-f0-9]{32}$/.test(code)) {
    const payload = 'pair?origin=' + encodeURIComponent(window.location.origin) + '&code=' + code;
    app.href = /Android/i.test(navigator.userAgent)
        ? 'intent://' + payload + '#Intent;scheme=jibohealth;package=org.jibo.healthoverview;end'
        : 'jibohealth://' + payload;
    app.hidden = false;
    const google = document.getElementById('google-connect');
    if (google) {
        google.elements.code.value = code;
        google.elements.timeZone.value = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
        google.hidden = false;
    }
    document.getElementById('app-help').hidden = false;
    window.history.replaceState(null, '', window.location.pathname);
} else {
    instructions.textContent = 'Scan a fresh pairing code on Jibo to link your phone.';
}
