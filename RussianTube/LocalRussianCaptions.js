(() => {
    'use strict';
    if (location.protocol !== 'https:' ||
        !['youtube.com', 'm.youtube.com', 'www.youtube.com'].includes(location.hostname)) return;
    const watchID = () => {
        if (location.pathname !== '/watch') return null;
        const id = new URLSearchParams(location.search).get('v');
        return /^[\w-]{11}$/.test(id || '') ? id : null;
    };
    const normalize = s => (s || '').replace(/[\s\u200e\u200f]+/g, ' ').trim();
    const label = e => normalize(e.innerText || e.getAttribute('aria-label') || e.textContent);
    const painted = e => e && e.getClientRects().length > 0 &&
        getComputedStyle(e).visibility !== 'hidden';
    const visible = e => painted(e) && !e.closest('[aria-hidden="true"]');
    const russian = s => /^(?:Russian|Русский(?: язык)?|Rosyjski)(?:\s*\([^)]*\))?$/i.test(s);
    const captionMenu = s => /^(?:Subtitles\/CC|Subtitles|Captions|Субтитры|Napisy)(?:\s|$|\()/i.test(s);
    const mobileSetting = s => /^(?:Settings|Настройки|Ustawienia)$/i.test(s);
    const buttonSelector = 'button,[role="button"]';
    const rowsSelector = '.ytp-menuitem,[role="menuitem"],[role="menuitemradio"],' +
        'ytm-menu-popup-renderer button,ytm-menu-item button,ytm-menu-item[role="button"]';
    const MAX_LAG_MS = 1500;
    const DISPLAY_MS = 1500;
    let job = null, enabled = false, scope = null, serial = 0, generation = 0;
    let overlay = null, overlayUntil = 0, lastShown = 0, lastText = '';
    const pending = new Map();
    const page = String(Date.now()) + '-' + Math.random().toString(36).slice(2);
    const epoch = () => page + ':' + generation;
    const send = payload => window.webkit?.messageHandlers?.localRussianCue?.postMessage(payload);
    const clear = () => {
        overlay?.remove();
        overlay = null;
        overlayUntil = 0;
    };
    const reset = () => {
        if (scope) send({kind: 'reset', epoch: epoch()});
        scope = null;
        generation++;
        pending.clear();
        lastText = '';
        clear();
    };
    const players = () => {
        const desktop = document.querySelector('#movie_player');
        const mobile = document.querySelector('ytm-player, #player-container-id, #player-container');
        return [...new Set([desktop, mobile])].flatMap(root => {
            const video = [...(root?.querySelectorAll('video') || [])].find(painted);
            return video ? [{root, mobile, video}] : [];
        });
    };
    const activePlayer = () => players()[0];
    const adPlaying = root => root?.classList.contains('ad-showing') ||
        root?.classList.contains('ad-interrupting');
    const capture = player => {
        const lines = [...player.root.querySelectorAll('.ytp-caption-segment')].filter(painted);
        const text = normalize(lines.map(label).join(' '));
        return /[a-z]{2}/i.test(text) && !/[а-яё]/i.test(text) && text.length <= 420 ? text : '';
    };
    const sync = () => {
        const now = Date.now();
        if (overlay && now >= overlayUntil) clear();
        for (const [seq, item] of pending) {
            if (now - item.at > MAX_LAG_MS) pending.delete(seq);
        }
        const id = watchID();
        if (!enabled || !id || document.hidden) { if (scope) reset(); return; }
        const candidates = players().filter(({root, video}) => !video.seeking && !video.ended && !adPlaying(root));
        const matched = candidates.map(player => ({player, text: capture(player)}));
        // Prefer the root that actually contains the visible source captions.
        const chosen = matched.find(x => x.text) ||
            matched.find(x => x.player.root === scope?.root) || matched[0];
        if (!chosen) { if (scope) reset(); return; }
        const {player: {root, video}, text} = chosen;
        if (!scope || scope.id !== id || scope.root !== root || scope.video !== video) {
            reset();
            scope = {id, root, video};
        }
        if (text === lastText) return;
        lastText = text;
        if (!text) return;
        const seq = ++serial;
        pending.set(seq, {at: now});
        if (pending.size > 24) pending.delete(pending.keys().next().value);
        send({kind: 'cue', epoch: epoch(), sequence: String(seq), text});
    };
    window.rtLocalRussian = {
        setEnabled(value) {
            if (enabled === value) return;
            enabled = value;
            reset();
            if (job) finish(job);
            job = null;
        },
        render(sourceEpoch, seq, translated) {
            sync();
            const source = pending.get(seq);
            if (!scope || epoch() !== sourceEpoch || !Number.isSafeInteger(seq) ||
                seq <= lastShown || !source || typeof translated !== 'string' ||
                !/[а-яё]/i.test(translated) || translated.length > 850) return false;
            lastShown = seq;
            for (const previous of pending.keys()) if (previous <= seq) pending.delete(previous);
            clear();
            // The original remains visible; show Russian above it, including when a result lags.
            overlay = document.createElement('div');
            overlay.setAttribute('role', 'presentation');
            Object.assign(overlay.style, {position:'absolute', left:'8%', right:'8%', top:'9%',
                pointerEvents:'none', zIndex:'70', textAlign:'center', color:'white'});
            const span = document.createElement('span');
            Object.assign(span.style, {background:'rgba(0,0,0,.85)', padding:'.12em .25em',
                font:'600 clamp(14px, 3.8vw, 30px) system-ui', whiteSpace:'pre-wrap'});
            span.textContent = translated;
            overlay.appendChild(span);
            scope.root.appendChild(overlay);
            overlayUntil = Date.now() + DISPLAY_MS;
            return true;
        }
    };
    function finish(j) {
        if (!j || j.done) return;
        j.done = true;
        const settings = j.settings;
        if (!j.user && j.opened && j.dismiss && settings?.getAttribute('aria-expanded') === 'true' &&
            watchID() === j.id && visible(settings)) settings.click();
    }
    function onManual(e) {
        if (!e.isTrusted || !job || !e.target?.closest) return;
        if (e.target.closest(rowsSelector + ', .ytp-settings-button, .ytp-subtitles-button') ||
            mobileSetting(normalize(e.target.closest(buttonSelector)?.getAttribute('aria-label')))) {
            job.user = true;
            finish(job);
        }
    }
    document.addEventListener('pointerdown', onManual, true);
    document.addEventListener('keydown', onManual, true);
    function tick() {
        const id = watchID();
        if (!id) { job = null; return; }
        if (!job || job.id !== id) {
            job = {id, until: Date.now() + 16000, next: Date.now() + 500, phase: 'open', opened: false};
        }
        const j = job;
        if (!enabled || j.done || document.hidden || Date.now() < j.next) return;
        if (Date.now() > j.until) { finish(j); return; }
        const active = activePlayer();
        if (!active) return;
        const {root, mobile, video} = active;
        if (adPlaying(root)) {
            if (!j.opened) j.until = Date.now() + 16000;
            return;
        }
        if (video.readyState < 1 || video.ended) return;
        const rows = [...new Set([...root.querySelectorAll(rowsSelector),
            ...document.querySelectorAll('ytm-menu-popup-renderer button,ytm-menu-item[role="button"]')])]
            .filter(visible);
        const click = (node, phase) => {
            if (watchID() !== id) return;
            j.phase = phase;
            j.next = Date.now() + 260;
            node.click();
        };
        if (j.phase === 'open') {
            if (rows.length) { j.user = true; finish(j); return; }
            const settings = [...root.querySelectorAll('.ytp-settings-button')].find(visible) ||
                [...(mobile?.querySelectorAll(buttonSelector) || [])]
                    .find(e => visible(e) && mobileSetting(normalize(e.getAttribute('aria-label') || e.title)));
            if (!settings || settings.disabled || settings.getAttribute('aria-disabled') === 'true') return;
            if (settings.getAttribute('aria-expanded') === 'true') { j.user = true; finish(j); return; }
            j.settings = settings;
            j.opened = true;
            j.dismiss = true;
            click(settings, 'captionMenu');
            return;
        }
        if (j.phase === 'captionMenu') {
            const row = rows.find(e => captionMenu(label(e)));
            if (row) click(row, 'tracks');
            return;
        }
        if (j.phase === 'tracks') {
            const native = rows.find(e => russian(label(e)));
            const english = rows.find(e => /^(?:English|Английский|Angielski)(?:[\s(]|$)/i.test(label(e)));
            const track = native || english;
            if (track) {
                if (track.getAttribute('aria-checked') === 'true') { finish(j); return; }
                j.dismiss = false;
                click(track, 'selected');
                finish(j);
            }
        }
    }
    document.addEventListener('seeking', reset, true);
    document.addEventListener('visibilitychange', sync, true);
    setInterval(sync, 120);
    setInterval(tick, 300);
    tick();
})();
