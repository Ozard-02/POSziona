/* Main app JavaScript */
const APP_VERSION = '0.5.0';
const API_BASE = '/api';

// Global app state (pages keep their own cart/sections; only the operator
// and the merged settings live here).
const AppState = {
    operator: null,
    settings: null
};

// Utility functions
function formatCurrency(amount) {
    const currency = AppState.settings?.currency || '€';
    // Guard against null/undefined/NaN — default to 0.00
    const safeAmount = (typeof amount === 'number' && !isNaN(amount)) ? amount : 0;
    return `${currency}${safeAmount.toFixed(2)}`;
}

// Escape text for interpolation into innerHTML / attribute values.
// Product, section and tag names are free text: a quote in `12" Pizza`
// would otherwise cut an input's value short (and save it truncated),
// and a `<` would be parsed as markup.
function escapeHtml(value) {
    return String(value === null || value === undefined ? '' : value)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

// Pick ink or white for text on a client-chosen tag colour. Tag colours are
// free text from the admin UI: a light yellow with white text was invisible.
function readableTextColor(hex) {
    var value = String(hex || '').replace('#', '');
    if (value.length === 3) {
        value = value[0] + value[0] + value[1] + value[1] + value[2] + value[2];
    }
    if (!/^[0-9a-f]{6}$/i.test(value)) return '#ffffff';
    function channel(c) {
        var v = parseInt(c, 16) / 255;
        return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
    }
    var luminance = 0.2126 * channel(value.slice(0, 2)) +
        0.7152 * channel(value.slice(2, 4)) +
        0.0722 * channel(value.slice(4, 6));
    return luminance > 0.55 ? '#1b1e1c' : '#ffffff';
}

// --- Active party: which party DB the sales go to ---
// Single source of truth, shared by pos/admin/dashboard/login.
// localStorage: survives tab/browser restarts (like the 24 h login
// cookie) so the shift setup is still there in the morning. Private
// browser windows may block it → default then.
var ACTIVE_DB_KEY = 'posDb';

function _storeGet(key) {
    try {
        return window.localStorage.getItem(key);
    } catch (e) {
        return null;
    }
}

function _storeSet(key, value) {
    try { window.localStorage.setItem(key, value); } catch (e) {}
}

// --- This till's station id (kiosk installs open the POS with
// --- ?station=cassa-2). Print jobs carry it, and the server sends the
// --- ESC/POS bytes to the print bridge on THIS machine, so each till
// --- prints on its own printer (see docs/alpine-kiosk.md).
var STATION_KEY = 'posStation';
var STATION_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/;

function captureStation() {
    try {
        var raw = new URLSearchParams(window.location.search).get('station') || '';
        var station = raw.trim().toLowerCase();
        if (STATION_RE.test(station)) _storeSet(STATION_KEY, station);
    } catch (e) {}
}

function getStation() {
    var v = _storeGet(STATION_KEY) || '';
    return STATION_RE.test(v) ? v : '';
}

captureStation();

function getActiveDb() {
    var v = _storeGet(ACTIVE_DB_KEY);
    // Mirror of backend validate_db_name: no separators, no traversal.
    if (typeof v === 'string' && v && v.length <= 100 &&
        v.indexOf('/') === -1 && v.indexOf('\\') === -1 &&
        v.indexOf('..') === -1 && v.indexOf('\x00') === -1) {
        return v;
    }
    return 'default';
}

function setActiveDb(name) {
    _storeSet(ACTIVE_DB_KEY, name);
}

// Fill a <select> with the existing parties (by modification date,
// newest first). Resolves to the name list; keeps current selection.
function loadPartyOptions(selectEl, selected, opts) {
    opts = opts || {};
    return fetchJSON(API_BASE + '/parties/').then(function(parties) {
        selectEl.innerHTML = '';
        (parties || []).forEach(function(p) {
            var opt = document.createElement('option');
            opt.value = p.name;
            opt.textContent = p.name;
            selectEl.appendChild(opt);
        });
        if (!selectEl.options.length && opts.fallback !== false) {
            // First run in POS/admin: the `default` fallback is the one
            // the server creates on demand. The login page passes
            // fallback=false so its first-run wizard can run instead.
            var fallback = document.createElement('option');
            fallback.value = 'default';
            fallback.textContent = 'default';
            selectEl.appendChild(fallback);
        }
        if (selected) selectEl.value = selected;
        if (!selectEl.value && selectEl.options.length) selectEl.selectedIndex = 0;
        return (parties || []).map(function(p) { return p.name; });
    });
}

// Fill a <select> with the party's ACTIVE operators (login picker).
// The identity is chosen, never guessed from the PIN: two operators who
// share a PIN used to attribute the sale to whoever sorted first.
function loadOperatorOptions(selectEl, party) {
    return fetchJSON(API_BASE + '/auth/operators/roster?db=' + encodeURIComponent(party))
        .then(function(roster) {
            selectEl.innerHTML = '';
            (roster || []).forEach(function(op) {
                var opt = document.createElement('option');
                opt.value = op.id;
                opt.textContent = op.name;
                selectEl.appendChild(opt);
            });
            return roster || [];
        });
}

// Show who is at the till (the header used to show only the party, so on
// a shared screen nobody could tell which operator was selling).
function renderOperatorIdentity() {
    var nodes = document.querySelectorAll('[data-operator-identity]');
    var op = AppState.operator;
    if (!nodes.length || !op) return;
    var label = op.name + (op.role === 'admin' ? ' · admin' : '');
    var initial = String(op.name || '?').trim().charAt(0).toUpperCase();
    nodes.forEach(function(el) {
        el.textContent = label;
        el.dataset.initial = initial;
    });
}

// Switch working party mid-shift: drop the session cart (it belongs to
// the old party's sale — the Flask session cart is not per-db), store the
// new party, then go back to the PIN screen: a login is bound to ONE
// party (operator ids and PINs are per-party), so the operator must
// authenticate again for the new one. The picker preselects it.
function switchActiveParty(newDb, oldDb) {
    oldDb = oldDb || getActiveDb();
    if (!newDb || newDb === oldDb) return Promise.resolve(false);
    return fetchJSON(API_BASE + '/cart/clear?db=' + encodeURIComponent(oldDb), {method: 'POST'})
        .catch(function() {})
        .then(function() {
            setActiveDb(newDb);
            window.location.href = '/?mode=local';
            return true;
        });
}

function showToast(message, kind) {
    // Non-blocking toast: alert() froze the whole kiosk UI until clicked,
    // hiding the sale behind a modal during busy service. Toasts stack
    // (max 5), auto-dismiss after 5s, and click-to-dismiss.
    let container = document.getElementById('toast-container');
    if (!container) {
        container = document.createElement('div');
        container.id = 'toast-container';
        document.body.appendChild(container);
    }
    const toast = document.createElement('div');
    toast.className = 'toast toast-' + kind;
    toast.textContent = message;
    toast.setAttribute('role', 'status');
    toast.addEventListener('click', () => toast.remove());
    container.appendChild(toast);
    while (container.children.length > 5) {
        container.firstChild.remove();
    }
    setTimeout(() => {
        toast.classList.add('toast-hide');
        setTimeout(() => toast.remove(), 300);
    }, 5000);
}

function showError(message) {
    showToast(message, 'error');
}

// Idle logout (setting auto_logout_minutes, 0 = off). A shared till left
// unattended goes back to the PIN screen; re-initialising replaces the
// old timer/listeners so changing the setting does not double-log-out.
var _autoLogoutTimer = null;
var _idleHandler = null;
function initAutoLogout(minutes) {
    minutes = parseInt(minutes, 10) || 0;
    if (_autoLogoutTimer) {
        clearTimeout(_autoLogoutTimer);
        _autoLogoutTimer = null;
    }
    if (_idleHandler) {
        ['mousemove', 'mousedown', 'keydown', 'touchstart', 'scroll'].forEach(
            function(ev) { document.removeEventListener(ev, _idleHandler); });
        _idleHandler = null;
    }
    if (minutes < 1) return;
    var ms = minutes * 60000;
    _idleHandler = function() {
        if (_autoLogoutTimer) clearTimeout(_autoLogoutTimer);
        _autoLogoutTimer = setTimeout(async function() {
            try {
                await fetch('/api/auth/logout?db=' +
                    encodeURIComponent(getActiveDb()), {method: 'POST'});
            } catch (e) {
                // Still leave the screen: a dead server must not keep the
                // last operator's session visible.
            }
            window.location.href = '/?mode=local';
        }, ms);
    };
    ['mousemove', 'mousedown', 'keydown', 'touchstart', 'scroll'].forEach(
        function(ev) { document.addEventListener(ev, _idleHandler, {passive: true}); });
    _idleHandler();
}

// Map API error codes the operator can fix to plain-language labels.
function apiErrorMessage(err, fallback) {
    if (err && err.data && err.data.code === 'weak_pin') return t('weak_pin');
    if (err && err.data && err.data.code === 'void_reason_required') {
        return t('void_reason');
    }
    if (err && err.data && err.data.code === 'refund_reason_required') {
        return t('refund_reason');
    }
    return (err && err.message) || fallback;
}

function showSuccess(message) {
    showToast(message, 'success');
}

// One in-app dialog system for every screen. Native prompt()/confirm()
// break the kiosk look, are not translatable and cannot be styled.
// Keyboard-first: first field focused, Enter confirms, Escape cancels,
// Tab is trapped inside, focus returns where it was.
function showDialog(title, htmlContent, confirmBtnText, onConfirm, danger) {
    const overlay = document.createElement('div');
    overlay.className = 'dialog-overlay';

    const dialog = document.createElement('div');
    dialog.className = 'dialog-content';
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('aria-modal', 'true');
    dialog.setAttribute('aria-label', title);
    dialog.innerHTML = `
        <h3>${escapeHtml(title)}</h3>
        <div id="dialog-content">${htmlContent}</div>
        <div class="dialog-buttons">
            <button id="dialog-cancel" class="btn-secondary" type="button">${escapeHtml(t('cancel'))}</button>
            <button id="dialog-confirm" class="${danger ? 'btn-danger' : 'btn-primary'}" type="button">${escapeHtml(confirmBtnText)}</button>
        </div>
    `;

    const previousFocus = document.activeElement;
    overlay.appendChild(dialog);
    document.body.appendChild(overlay);

    const cancelBtn = dialog.querySelector('#dialog-cancel');
    const confirmBtn = dialog.querySelector('#dialog-confirm');
    const firstField = dialog.querySelector('input, select, textarea');
    setTimeout(function() {
        (firstField || confirmBtn).focus();
    }, 0);

    return new Promise((resolve) => {
        function close(result) {
            document.removeEventListener('keydown', onKey, true);
            if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
            if (previousFocus && previousFocus.focus) previousFocus.focus();
            resolve(result);
        }

        function onKey(e) {
            if (e.key === 'Escape') {
                e.preventDefault();
                close(false);
                return;
            }
            if (e.key !== 'Tab') return;
            const focusables = dialog.querySelectorAll(
                'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled])');
            if (!focusables.length) return;
            const first = focusables[0];
            const last = focusables[focusables.length - 1];
            if (e.shiftKey && document.activeElement === first) {
                e.preventDefault();
                last.focus();
            } else if (!e.shiftKey && document.activeElement === last) {
                e.preventDefault();
                first.focus();
            }
        }

        dialog.addEventListener('keydown', function(e) {
            if (e.key === 'Enter' && e.target.tagName !== 'TEXTAREA') {
                e.preventDefault();
                confirmBtn.click();
            }
        });
        document.addEventListener('keydown', onKey, true);

        cancelBtn.onclick = () => close(false);
        confirmBtn.onclick = () => {
            if (onConfirm) {
                const result = onConfirm();
                if (result === false) return;
            }
            close(true);
        };
        overlay.onclick = (e) => {
            if (e.target === overlay) close(false);
        };
    });
}

function confirmDialog(title, message, confirmText, danger) {
    return showDialog(title, '<p class="dialog-message">' + escapeHtml(message) + '</p>',
        confirmText || t('confirm'), null, danger);
}

function promptDialog(title, label, value, opts) {
    opts = opts || {};
    const html = `
        <div class="form-group">
            <label for="dialog-input">${escapeHtml(label)}</label>
            <input id="dialog-input" class="form-input-block"
                   type="${opts.type || 'text'}"
                   value="${escapeHtml(value == null ? '' : value)}"
                   placeholder="${escapeHtml(opts.placeholder || '')}"
                   ${opts.inputmode ? 'inputmode="' + opts.inputmode + '"' : ''}
                   ${opts.maxlength ? 'maxlength="' + opts.maxlength + '"' : ''}>
            ${opts.help ? '<p class="form-help-text">' + escapeHtml(opts.help) + '</p>' : ''}
        </div>`;
    let result = null;
    return new Promise((resolve) => {
        showDialog(title, html, opts.confirmText || t('save'), function() {
            const input = document.getElementById('dialog-input');
            result = input ? input.value.trim() : '';
            if (opts.required !== false && result === '') {
                if (input) {
                    input.style.borderColor = 'var(--danger)';
                    input.focus();
                }
                return false;
            }
            return true;
        }, false).then((ok) => resolve(ok ? result : null));
    });
}

function showBanner(message) {
    // Persistent, unmissable banner for critical events (e.g. database
    // corruption). Stays until explicitly dismissed — unlike toasts.
    let banner = document.getElementById('alert-banner');
    if (!banner) {
        banner = document.createElement('div');
        banner.id = 'alert-banner';
        banner.setAttribute('role', 'alert');
        const close = document.createElement('button');
        close.id = 'alert-banner-close';
        close.textContent = '✕';
        close.setAttribute('aria-label', 'Dismiss');
        close.addEventListener('click', () => banner.remove());
        const text = document.createElement('span');
        text.id = 'alert-banner-text';
        banner.appendChild(text);
        banner.appendChild(close);
        document.body.prepend(banner);
    }
    document.getElementById('alert-banner-text').textContent = message;
}

function hideBanner() {
    // Clear a banner that no longer applies (e.g. the connection came
    // back). The ✕ button removes it the same way.
    const banner = document.getElementById('alert-banner');
    if (banner) banner.remove();
}

function fetchJSON(url, options = {}) {
    const defaultHeaders = {
        'Content-Type': 'application/json',
    };
    const config = {
        ...options,
        headers: {
            ...defaultHeaders,
            ...options.headers
        }
    };
    return fetch(url, config).then(r => {
        if (!r.ok) {
            // Non-JSON error pages (a bare 413/415 from the server) must not
            // surface as "Unexpected token '<'" to the operator.
            return r.json().catch(function() {
                return { error: `HTTP ${r.status}` };
            }).then(data => {
                const err = new Error(data.error || `HTTP ${r.status}`);
                err.status = r.status;
                err.data = data;
                if (data.code === 'party_mismatch') {
                    // The session was opened on another party: back to the
                    // PIN screen, where the picker preselects the active one.
                    window.location.href = '/?mode=local';
                }
                throw err;
            });
        }
        return r.json();
    });
}

// Check auth status on page load
// Only enforces auth on protected pages (not the login page itself)
async function checkAuth() {
    // Skip auth check on the login page — otherwise we'd get a redirect loop
    if (window.location.pathname === '/' || window.location.pathname === '/login') {
        return;
    }

    try {
        const response = await fetch(`${API_BASE}/auth/status`, {
            credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json' }
        });

        if (!response.ok) {
            // If the API itself is erroring, don't redirect — let the page load
            // and show an error to the user instead of looping
            console.warn(`Auth status returned HTTP ${response.status}`);
            return;
        }

        const data = await response.json();
        if (!data.logged_in) {
            window.location.href = '/';
        } else {
            AppState.operator = data.operator;
            renderOperatorIdentity();
        }
    } catch (e) {
        // Don't redirect on error — the API being temporarily unavailable
        // should not send the user back to login, causing a reload loop.
        // Instead, log the error so it can be debugged.
        console.error('Auth check failed:', e);
    }
}

// Initialize app
document.addEventListener('DOMContentLoaded', function() {
    checkAuth();
});
