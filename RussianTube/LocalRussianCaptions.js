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
    const visible = e => e && e.getClientRects().length > 0 &&
        getComputedStyle(e).visibility !== 'hidden' && !e.closest('[aria-hidden="true"]');
    const russian = s => /^(?:Russian|Русский(?: язык)?|Rosyjski)(?:\s*\([^)]*\))?$/i.test(s);
    const captionMenu = s => /^(?:Subtitles\/CC|Subtitles|Captions|Субтитры|Napisy)(?:\s|$|\()/i.test(s);
    const mobileSetting = s => /^(?:Settings|Настройки|Ustawienia)$/i.test(s);
    const buttonSelector = 'button,[role="button"]';
    const rowsSelector = '.ytp-menuitem,[role="menuitem"],[role="menuitemradio"],' +
        'ytm-menu-popup-renderer button,ytm-menu-item button,ytm-menu-item[role="button"]';
    let job = null, enabled = false, cue = null, serial = 0;
    let overlay = null, original = null;
    const page = String(Date.now()) + '-' + Math.random().toString(36).slice(2);
    const clear = () => {
        overlay?.remove();
        overlay = null;
        if (original) {
            original.node.style.setProperty('opacity', original.opacity, original.priority);
            original = null;
        }
    };
    const reset = () => { clear(); cue = null; serial++; };
    const activePlayer = () => {
        const desktop = document.querySelector('#movie_player');
        const mobile = document.querySelector('ytm-player, #player-container-id, #player-container');
        for (const root of [desktop, mobile]) {
            const video = root?.querySelector('video');
            if (video) return {root, mobile, video};
        }
        return null;
    };
    const adPlaying = root => root?.classList.contains('ad-showing') ||
        root?.classList.contains('ad-interrupting');
    const sample = () => {
        const id = watchID();
        if (!enabled || !id || document.hidden) return null;
        const active = activePlayer();
        if (!active || active.video.seeking || active.video.ended || adPlaying(active.root)) return null;
        const player = active.root;
        const lines = [...player.querySelectorAll('.ytp-caption-segment')].filter(visible);
        const text = normalize(lines.map(label).join(' '));
        const container = lines[0]?.closest('.ytp-caption-window-container') ||
            player.querySelector('.ytp-caption-window-container');
        if (!container || !/[a-z]{2}/i.test(text) || /[а-яё]/i.test(text) || text.length > 420) return null;
        return {id, player, text, container};
    };
    const sync = () => {
        const next = sample();
        if (next && cue && next.id === cue.id && next.player === cue.player &&
            next.container === cue.container && next.text === cue.text) return;
        reset();
        if (!next) return;
        cue = {...next, token: page + ':' + serial};
        window.webkit?.messageHandlers?.localRussianCue?.postMessage({token: cue.token, text: cue.text});
    };
    window.rtLocalRussian = {
        setEnabled(value) {
            if (enabled === value) return;
            enabled = value;
            reset();
            if (job) finish(job);
            job = null;
        },
        render(token, translated) {
            sync();
            if (!cue || cue.token !== token || typeof translated !== 'string' ||
                !/[а-яё]/i.test(translated) || translated.length > 850) return false;
            clear();
            // The original stays visible until a timely matching translation is available.
            const node = cue.container;
            original = {node, opacity: node.style.getPropertyValue('opacity'),
                priority: node.style.getPropertyPriority('opacity')};
            overlay = document.createElement('div');
            overlay.setAttribute('role', 'presentation');
            Object.assign(overlay.style, {position:'absolute', left:'8%', right:'8%', bottom:'17%',
                pointerEvents:'none', zIndex:'70', textAlign:'center', color:'white'});
            const span = document.createElement('span');
            Object.assign(span.style, {background:'rgba(0,0,0,.85)', padding:'.12em .25em',
                font:'600 clamp(14px, 3.8vw, 30px) system-ui', whiteSpace:'pre-wrap'});
            span.textContent = translated;
            overlay.appendChild(span);
            cue.player.appendChild(overlay);
            node.style.setProperty('opacity', '0', 'important');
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
