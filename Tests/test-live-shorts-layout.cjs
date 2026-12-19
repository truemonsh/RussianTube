const assert = require('node:assert/strict');
const fs = require('node:fs');
const source = fs.readFileSync('RussianTube/LocalRussianCaptions.js', 'utf8');

function fixture(layout = 'mobile-only') {
    let caption = 'Hello there', overlay = null, now = 0, hidden = false, regularRootOverride;
    const cowShorts = layout === 'cow-shorts';
    const shortFixture = layout === 'shorts' || cowShorts;
    let shortBActive = false, shortBCaption = 'A different voice', activeAppendCount = 0;
    const messages = [], timers = [], events = {};
    const line = {get innerText() { return caption; }, getAttribute: () => null,
        closest: () => null, getClientRects: () => [1]};
    const video = {readyState: 1, closest: () => null, getClientRects: () => [1]};
    const stale = {...video, getClientRects: () => []};
    const secondLine = {...line, get innerText() { return shortBCaption; }};
    const rect = active => ({top:active?0:900,bottom:active?800:1700,left:0,right:400,height:800,width:400});
    video.getBoundingClientRect = () => rect(!shortBActive);
    const second = {...video, getBoundingClientRect: () => rect(shortBActive)};
    const makeShort = (element, segment) => ({
        getAttribute: () => null, closest: () => null, getClientRects: () => [1],
        querySelector: () => null, classList: {contains: () => false},
        querySelectorAll: q => q === 'video' ? [element] : q === '.ytp-caption-segment' ? [segment] : [],
        appendChild(node) { overlay = node; node.parentNode = this; activeAppendCount++; }
    });
    const shortPlayers = [makeShort(video, line), makeShort(second, secondLine)];
    const shortCards = cowShorts ? shortPlayers.map(root => ({...root,
        querySelector: q => q.includes('#shorts-player') ? root : null
    })) : shortPlayers;
    const makePlayer = (element, hasLines) => ({
        querySelector: q => q === 'video' ? element : null,
        classList: {contains: () => false},
        querySelectorAll: q => q === 'video' ? [element] :
            q === '.ytp-caption-segment' && hasLines ? [line] : [],
        appendChild(node) { overlay = node; node.parentNode = this; activeAppendCount++; }
    });
    const main = makePlayer(video, true);
    const desktop = layout === 'desktop' ? main : layout === 'duplicate-roots' ?
        makePlayer({...video}, false) : layout === 'hidden-desktop' ? makePlayer(stale, false) : null;
    const mobile = layout === 'desktop' ? null : main;
    const loc = {protocol: 'https:', hostname: 'm.youtube.com',
        pathname: shortFixture ? '/shorts/Gvhu1lX0UDw' : '/watch', search: '?v=Gvhu1lX0UDw'};
    const doc = {
        get hidden() { return hidden; },
        querySelector: q => q === '#movie_player' ? (regularRootOverride || desktop) :
            q === 'ytm-player, #player-container-id, #player-container' ? (regularRootOverride || mobile) : null,
        querySelectorAll: q => shortFixture && (cowShorts ? q.split(',').includes('ytd-reel-video-renderer-cow') : q.startsWith('ytd-reel-video-renderer')) ? shortCards : [],
        addEventListener: (e, f) => { events[e] = f; },
        createElement: () => ({style: {}, setAttribute(){},
            appendChild(n) { this.firstChild = n; }, remove() { overlay = null; }})
    };
    const window = {innerHeight:800, innerWidth:400, webkit: {messageHandlers: {localRussianCue: {
        postMessage: m => messages.push(m)
    }}}};
    new Function('location','document','window','setInterval','getComputedStyle',
        'URLSearchParams','Date',source)(loc, doc, window, fn => timers.push(fn),
        () => ({visibility: 'visible'}), URLSearchParams, {now: () => now});
    const api = window.rtLocalRussian;
    return {
        events, loc, video, api, messages,
        get text() { return overlay?.style.visibility === 'visible' ? overlay.firstChild.textContent : undefined; },
        get box() { return overlay; },
        get appends() { return activeAppendCount; },
        replaceRegularRoot() { regularRootOverride = makePlayer(video, true); return regularRootOverride; },
        swipe({updateURL = true} = {}) {
            shortBActive = true;
            if (updateURL) loc.pathname = '/shorts/otherVideo1';
        },
        secondCaption(value) { shortBCaption = value; },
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
            f.render(q.cue, 'Русская реплика ' + q.cue.sequence);
        }
        const painted = Number(f.text?.match(/(\d+)$/)?.[1]);
        if (painted && painted !== displayed.at(-1)) displayed.push(painted);
    }
    assert.equal(f.messages.filter(x => x.kind === 'cue').length, 30);
    assert.ok(displayed.length >= 5, `Expected ongoing Russian throughout rolling speech: ${displayed}`);
    assert.ok(displayed.every((seq, i) => i === 0 || seq > displayed[i - 1]));
    assert.equal(f.appends, 1, 'Rapid updates must reuse one position and line block');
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
    f.advance(4001);
    assert.equal(f.render(old), false, 'Never display a result older than the latency bound');
    f.setCaption('Fresh English');
    f.advance();
    assert.equal(f.render(f.lastCue()), true);
    f.setCaption('');
    f.advance(3400);
    assert.equal(f.text, undefined, 'Overlay expires even if there is no replacement cue');
}

console.log('Local Russian captions: 4 layouts, rapid/mixed delays, epoch resets, and timeout passed');

{
    const f = fixture('shorts');
    f.api.setEnabled(true);
    f.advance();
    const before = f.lastCue();
    assert.equal(before.text, 'Hello there', 'Only the viewport-active Short provides its cue');
    assert.equal(f.render(before), true);
    assert.equal(f.box.style.top, 'auto');
    assert.equal(f.box.style.height, '2.48em');
    assert.equal(f.box.firstChild.style.webkitLineClamp, '2');
    f.setCaption('English progressive cue');
    f.advance(120);
    const pending = f.lastCue();
    assert.equal(f.render(pending, 'Русский следующий текст'), 'held');
    assert.equal(f.text, 'Русский текст', 'Minimum dwell avoids flashing');
    f.swipe({updateURL:false});
    f.advance();
    assert.equal(f.lastCue(), pending, 'Wait for route confirmation after physical feed swipe');
    assert.equal(f.text, undefined);
    f.swipe();
    f.advance();
    assert.equal(f.text, undefined);
    assert.equal(f.render(pending), false, 'Late output from the previous feed card is rejected');
    const next = f.lastCue();
    assert.notEqual(next.epoch, before.epoch);
    assert.equal(next.text, 'A different voice');
    assert.equal(f.render(next, 'Новый ролик'), true);
    assert.equal(f.text, 'Новый ролик');
    f.secondCaption('');
    f.advance(3500);
    assert.equal(f.text, undefined, 'No source cue means no invented Russian output');
}
{
    const f = fixture('shorts');
    f.api.setEnabled(true);
    f.advance();
    const old = f.lastCue();
    f.secondCaption('Hello there');
    f.swipe();
    f.advance();
    assert.equal(f.lastCue(), old, 'Text left over across a route change must not be re-used');
    assert.equal(f.render(old), false);
    f.secondCaption('New English audio');
    f.advance();
    assert.equal(f.lastCue().text, 'New English audio');
}
console.log('Shorts: viewport selection, stale swipe rejection, readable bottom overlay and no-source behavior passed');

{
    const f = fixture();
    f.api.setEnabled(true);
    f.advance();
    assert.equal(f.render(f.lastCue(), 'Первая реплика'), true);
    f.setCaption('Last English cue');
    f.advance();
    const last = f.lastCue();
    assert.equal(f.render(last, 'Оставшаяся реплика'), 'held');
    f.advance(480);
    assert.equal(f.text, 'Оставшаяся реплика', 'Final cue is applied after dwell even with no later speech');
    assert.equal(f.appends, 1);
}

{
    const f = fixture('shorts');
    f.setCaption('');
    f.video.textTracks = [{mode:'hidden', language:'en', activeCues:[{text:'Hidden audio'}]}];
    f.api.setEnabled(true);
    f.advance();
    assert.equal(f.lastCue(), undefined);
    f.video.textTracks[0].mode = 'showing';
    f.video.textTracks[0].activeCues = [{text:'<b>Visible</b> English audio'}];
    f.advance();
    assert.equal(f.lastCue().text, 'Visible English audio');
}

{
    const f = fixture();
    f.api.setEnabled(true);
    f.advance();
    const first = f.lastCue();
    f.advance(2200);
    assert.equal(f.render(first, 'Первая реплика'), true, 'An on-time but >1.5 s translation must render');
    const before = f.box;
    const mount = f.replaceRegularRoot();
    f.advance(120);
    assert.equal(f.box, before, 'DOM replacement must reuse the subtitle block');
    assert.equal(f.box.parentNode, mount, 'Visible caption is remounted after DOM rebuild');
    assert.equal(f.text, 'Первая реплика');
    for (let i=0; i<10; i++) {
        f.setCaption('Normal speech sentence ' + i);
        f.advance(1300);
        const current = f.lastCue();
        assert.equal(current.epoch, first.epoch, 'Same movie after DOM replacement retains its epoch');
        f.advance(i % 2 ? 750 : 1800);
        assert.equal(f.render(current, 'Очередная реплика ' + i), true);
        assert.equal(f.text, 'Очередная реплика ' + i);
    }
    f.setCaption('');
    f.advance(3500);
    assert.equal(f.text, undefined);
}
console.log('Slow regular playback, DOM remount, and bounded overlay expiry passed');

{
    const f = fixture('cow-shorts');
    f.api.setEnabled(true);
    f.advance();
    assert.equal(f.lastCue()?.text, 'Hello there',
        'Live desktop Shorts uses ytd-reel-video-renderer-cow / #shorts-player');
    assert.equal(f.render(f.lastCue()), true);
    assert.equal(f.text, 'Русский текст');
}

for (const [extra, expected] of [[23,true],[24,true],[29,true],[33,true],[34,false]]) {
    const f = fixture('shorts');
    f.api.setEnabled(true);
    f.advance();
    const first = f.lastCue();
    for (let i=0; i<extra; i++) {
        f.setCaption('Rapid English revision '+i);
        f.advance();
    }
    assert.equal(f.render(first), expected, 'first cue at '+(120*extra)+' ms with '+extra+' new revisions');
}
{
    const f = fixture('shorts');
    f.api.setEnabled(true);
    f.advance();
    const first = f.lastCue();
    for (let i=0; i<29; i++) {
        f.setCaption('Rapid English revision '+i);
        f.advance();
    }
    f.swipe();
    f.advance();
    const next = f.lastCue();
    assert.notEqual(next.epoch, first.epoch);
    assert.equal(f.render(first), false);
    assert.equal(f.render(next, 'Новый ролик'), true);
    assert.equal(f.render(first), false);
}
console.log('Rapid speech + slow response: 5 age boundaries and delayed swipe passed');

{
    const f = fixture();
    f.video.paused = true;
    f.video.currentTime = 87.5;
    f.api.setEnabled(true);
    f.advance();
    const first = f.lastCue();
    assert.equal(f.render(first), true);
    assert.equal(f.api.restart(), true);
    assert.equal(f.text, undefined);
    f.advance();
    const current = f.lastCue();
    assert.notEqual(current.epoch, first.epoch);
    assert.equal(current.text, first.text);
    assert.equal(f.render(first), false);
    assert.equal(f.render(current), true);
    assert.equal(f.video.paused, true);
    assert.equal(f.video.currentTime, 87.5);
}
console.log('Manual restart recaptures current cue without unpausing or seeking');
