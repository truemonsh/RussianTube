const assert = require('node:assert/strict');
const fs = require('node:fs');
const source = fs.readFileSync('RussianTube/LocalRussianCaptions.js', 'utf8');

function fixture(layout = 'mobile-only') {
    let caption = 'Hello there', overlay = null, now = 0, hidden = false;
    const messages = [], timers = [], events = {};
    const line = {get innerText() { return caption; }, getAttribute: () => null,
        closest: () => null, getClientRects: () => [1]};
    const video = {readyState: 1, closest: () => null, getClientRects: () => [1]};
    const stale = {...video, getClientRects: () => []};
    const makePlayer = (element, hasLines) => ({
        querySelector: q => q === 'video' ? element : null,
        classList: {contains: () => false},
        querySelectorAll: q => q === 'video' ? [element] :
            q === '.ytp-caption-segment' && hasLines ? [line] : [],
        appendChild: node => { overlay = node; }
    });
    const main = makePlayer(video, true);
    const desktop = layout === 'desktop' ? main : layout === 'duplicate-roots' ?
        makePlayer({...video}, false) : layout === 'hidden-desktop' ? makePlayer(stale, false) : null;
    const mobile = layout === 'desktop' ? null : main;
    const loc = {protocol: 'https:', hostname: 'm.youtube.com',
        pathname: '/watch', search: '?v=Gvhu1lX0UDw'};
    const doc = {
        get hidden() { return hidden; },
        querySelector: q => q === '#movie_player' ? desktop :
            q === 'ytm-player, #player-container-id, #player-container' ? mobile : null,
        querySelectorAll: () => [],
        addEventListener: (e, f) => { events[e] = f; },
        createElement: () => ({style: {}, setAttribute(){},
            appendChild(n) { this.child = n; }, remove() { overlay = null; }})
    };
    const window = {webkit: {messageHandlers: {localRussianCue: {
        postMessage: m => messages.push(m)
    }}}};
    new Function('location','document','window','setInterval','getComputedStyle',
        'URLSearchParams','Date',source)(loc, doc, window, fn => timers.push(fn),
        () => ({visibility: 'visible'}), URLSearchParams, {now: () => now});
    const api = window.rtLocalRussian;
    return {
        events, loc, video, api, messages,
        get text() { return overlay?.child.textContent; },
        setCaption(value) { caption = value; },
        setHidden(value) { hidden = value; events.visibilitychange(); },
        advance(ms = 120) { now += ms; timers[0](); },
        lastCue() { return messages.filter(x => x.kind === 'cue').at(-1); },
        render(cue, text = 'Русский текст') {
            return api.render(cue.epoch, Number(cue.sequence), text);
        }
    };
}

for (const layout of ['desktop','mobile-only','duplicate-roots','hidden-desktop']) {
    const f = fixture(layout);
    f.advance();
    assert.equal(f.messages.length, 0);
    f.api.setEnabled(true);
    f.advance();
    assert.equal(f.lastCue()?.text, 'Hello there', layout);
    assert.equal(f.render(f.lastCue(), 'Привет'), true, layout);
    assert.equal(f.text, 'Привет');
    assert.equal(f.render(f.lastCue(), 'Дубль'), false);
    assert.equal(f.text, 'Привет');
}

{
    // Continuously revised English at 120 ms, with 240/360/480 ms result latency.
    const f = fixture();
    f.api.setEnabled(true);
    const queue = [], displayed = [];
    for (let i = 0; i < 30; i++) {
        f.setCaption('Rolling English words ' + i);
        f.advance();
        const cue = f.lastCue();
        queue.push({cue, at: i + [4,2,3][i % 3]});
        for (const q of queue.filter(q => q.at === i).reverse()) {
            if (f.render(q.cue, 'Русская реплика ' + q.cue.sequence)) {
                displayed.push(Number(q.cue.sequence));
                assert.equal(f.text, 'Русская реплика ' + q.cue.sequence);
            }
        }
    }
    assert.equal(f.messages.filter(x => x.kind === 'cue').length, 30);
    assert.ok(displayed.length >= 12, `Expected ongoing Russian throughout rolling speech: ${displayed}`);
    assert.ok(displayed.every((seq, i) => i === 0 || seq > displayed[i - 1]));
    console.log(`Rapid speech fixture: ${displayed.length} ordered overlays from 30 revisions`);
}

for (const invalidate of [
    f => { f.loc.search = '?v=otherVideo1'; f.advance(); },
    f => { f.video.seeking = true; f.events.seeking(); f.advance(); f.video.seeking = false; f.advance(); },
    f => { f.api.setEnabled(false); f.api.setEnabled(true); f.advance(); },
    f => { f.setHidden(true); f.setHidden(false); f.advance(); }
]) {
    const f = fixture();
    f.api.setEnabled(true);
    f.advance();
    const before = f.lastCue();
    assert.equal(f.render(before), true);
    f.setCaption('Pending English');
    f.advance();
    const pending = f.lastCue();
    assert.equal(pending.epoch, before.epoch);
    invalidate(f);
    assert.equal(f.text, undefined);
    assert.equal(f.render(pending), false, 'Late translation from invalidated session must be rejected');
    const after = f.lastCue();
    assert.notEqual(after.epoch, pending.epoch);
    assert.equal(f.render(after), true);
}

{
    const f = fixture();
    f.api.setEnabled(true);
    f.advance();
    const old = f.lastCue();
    f.advance(1501);
    assert.equal(f.render(old), false, 'Never display a result older than the latency bound');
    f.setCaption('Fresh English');
    f.advance();
    assert.equal(f.render(f.lastCue()), true);
    f.setCaption('');
    f.advance(1500);
    assert.equal(f.text, undefined, 'Overlay expires even if there is no replacement cue');
}

console.log('Local Russian captions: 4 layouts, rapid/mixed delays, epoch resets, and timeout passed');
