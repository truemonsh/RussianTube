const assert = require('node:assert/strict');
const fs = require('node:fs');
const source = fs.readFileSync('RussianTube/LocalRussianCaptions.js', 'utf8');
function checkPlayer(layout) {
    let caption = 'Hello there', overlay, opacity = '', messages = [];
    const style = {getPropertyValue: () => opacity, getPropertyPriority: () => '',
        setProperty: (_, value) => { opacity = value; }};
    const container = {style};
    const line = {get innerText() { return caption; },
        closest: q => q === '.ytp-caption-window-container' ? container : null,
        getClientRects: () => [1]};
    const player = {querySelector: () => ({readyState: 1}), classList: {contains: () => false},
        querySelectorAll: q => q === '.ytp-caption-segment' ? [line] : [],
        appendChild: node => { overlay = node; }};
    const loc = {protocol:'https:', hostname:'m.youtube.com', pathname:'/watch', search:'?v=Gvhu1lX0UDw'};
    const timers = [], events = {};
    const doc = {querySelector: q => {
        if (q === '#movie_player') {
            return layout === 'desktop' ? player : layout === 'empty-desktop' ? {querySelector: () => null} : null;
        }
        return q === 'ytm-player, #player-container-id, #player-container' && layout !== 'desktop' ? player : null;
    },
        addEventListener: (e, f) => { events[e] = f; },
        createElement: () => ({style:{}, setAttribute(){}, appendChild(n){this.child=n;}, remove(){overlay=null;}})};
    const window = {webkit:{messageHandlers:{localRussianCue:{postMessage: m => messages.push(m)}}}};
    new Function('location','document','window','setInterval','getComputedStyle','URLSearchParams',source)(
        loc, doc, window, fn => timers.push(fn), () => ({visibility:'visible'}),
        class Query { constructor(query){this.query=query;} get(key){return key==='v' ? this.query.slice(3) : null;} }
    );
    const tick = timers[0], app = window.rtLocalRussian;
    tick(); assert.equal(messages.length,0);
    app.setEnabled(true); tick();
    assert.equal(messages[0]?.text, 'Hello there', `Expected an English cue for ${layout}`);
    assert.equal(opacity,'');
    assert.equal(app.render(messages[0].token,'Привет'),true);
    assert.equal(overlay.child.textContent,'Привет');
    assert.equal(opacity,'0');
    caption = 'A different line'; tick();
    assert.equal(overlay,null); assert.equal(opacity,'');
    assert.equal(app.render(messages[0].token,'Старая реплика'),false);
    assert.equal(app.render(messages[1].token,'Другая строка'),true);
    events.seeking();
    assert.equal(opacity,''); assert.equal(overlay,null);
    assert.equal(app.render(messages[1].token,'Устаревший текст'),false);
    caption = 'Уже на русском'; tick();
    assert.equal(messages.length,3);
    loc.search = '?v=otherVideo1'; caption = 'New video'; tick();
    assert.equal(app.render(messages[2].token,'Не тот ролик'),false);
    assert.equal(app.render(messages.at(-1).token,'Новое видео'),true);
    app.setEnabled(false); tick();
    assert.equal(overlay,null); assert.equal(opacity,'');
}
for (const layout of ['desktop','mobile-only','empty-desktop']) checkPlayer(layout);
console.log('Local Russian captions: original scenarios passed on three player layouts');
