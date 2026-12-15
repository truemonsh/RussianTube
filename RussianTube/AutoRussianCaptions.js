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
    const translatedRussian = s => /(?:>>|→|›)\s*(?:Russian|Русский|Rosyjski)$/i.test(s);
    const captionMenu = s => /^(?:Subtitles\/CC|Subtitles|Captions|Субтитры|Napisy)(?:\s|$|\()/i.test(s);
    const translate = s => /^(?:Auto[- ]translate|Автоперевод|Перевести|Перевод|Tłumaczenie automatyczne)$/i.test(s);
    const off = s => /^(?:Off|Откл\.?|Выключены|Выключить|Wyłączone)$/i.test(s);
    const mobileSetting = s => /^(?:Settings|Настройки|Ustawienia)$/i.test(s);
    const buttonSelector = 'button,[role="button"]';
    const rowsSelector = '.ytp-menuitem,[role="menuitem"],[role="menuitemradio"],' +
        'ytm-menu-popup-renderer button,ytm-menu-item button,ytm-menu-item[role="button"]';
    let job = null;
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
        if (j.done || document.hidden || Date.now() < j.next) return;
        if (Date.now() > j.until) { finish(j); return; }
        const player = document.querySelector('#movie_player');
        const mobile = document.querySelector('ytm-player, #player-container-id, #player-container');
        if (!player && !mobile) return;
        if (player?.classList.contains('ad-showing') || player?.classList.contains('ad-interrupting')) {
            if (!j.opened) j.until = Date.now() + 16000;
            return;
        }
        const video = (player || mobile).querySelector('video');
        if (!video || video.readyState < 1 || video.ended) return;
        const rows = [...new Set([...(player || mobile).querySelectorAll(rowsSelector),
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
            const settings = [...(player?.querySelectorAll('.ytp-settings-button') || [])].find(visible) ||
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
            if (row && translatedRussian(label(row))) { finish(j); return; }
            if (row) click(row, 'tracks');
            return;
        }
        if (j.phase === 'tracks') {
            const radio = rows.filter(e => e.getAttribute('role') === 'menuitemradio' ||
                e.getAttribute('role') === 'radio' || e.closest('ytm-menu-popup-renderer'));
            const native = radio.find(e => russian(label(e))) ||
                radio.find(e => translatedRussian(label(e)));
            if (native) {
                if (native.getAttribute('aria-checked') === 'true') { finish(j); return; }
                j.dismiss = false;
                click(native, 'selected'); finish(j); return;
            }
            const auto = rows.find(e => translate(label(e)));
            if (auto) { click(auto, 'languages'); return; }
            // Never replace a chosen language with an unrelated one. On variants without
            // translation, an explicitly offered English track can still restore captions.
            const offRow = radio.find(e => off(label(e)) && e.getAttribute('aria-checked') === 'true');
            const english = radio.find(e => /^(?:English|Английский|Angielski)(?:\s*\([^)]*\))?$/i.test(label(e)));
            if (offRow && english && !j.enabledOriginal && Date.now() + 1200 < j.until) {
                j.enabledOriginal = true;
                click(english, 'reopen');
            }
            return;
        }
        if (j.phase === 'reopen') {
            // Some variants close the menu after choosing the source track. If not,
            // keep the original captions instead of toggling anything repeatedly.
            if (!rows.length) { j.phase = 'open'; return; }
            const auto = rows.find(e => translate(label(e)));
            if (auto) click(auto, 'languages');
            else finish(j);
            return;
        }
        if (j.phase === 'languages') {
            const ru = rows.find(e => russian(label(e)) && e !== j.settings);
            if (!ru) return;
            if (ru.getAttribute('aria-checked') === 'true') { finish(j); return; }
            j.dismiss = false;
            click(ru, 'selected'); finish(j);
        }
    }
    setInterval(tick, 300);
    tick();
})();
