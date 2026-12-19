const assert = require('node:assert/strict');
const fs = require('node:fs');
const source = fs.readFileSync('RussianTube/LocalRussianCaptions.js','utf8');

function fixture() {
    const listeners = new Set(), timeout = new Map(), intervals = new Map(), messages = [];
    let now=0, taskID=0, overlay=null, cards=[], hidden=false, activeObservers=0, activeIO=0, known=true;
    const observers=new Set(), intersections=new Set();
    function events(object) {
        const types=new Map();
        object.addEventListener=(type,fn) => {
            if (!types.has(type)) types.set(type,new Set());
            types.get(type).add(fn);
            listeners.add(object);
        };
        object.removeEventListener=(type,fn) => {
            types.get(type)?.delete(fn);
            if (![...types.values()].some(list=>list.size)) listeners.delete(object);
        };
        object.fire=(type, target=object) => {
            for (const f of [...(types.get(type)||[])]) f({type,target});
        };
        object.listenerCount=()=>[...types.values()].reduce((acc,list)=>acc+list.size,0);
        return object;
    }
    class DOM {
        constructor(fn) {this.fn=fn;}
        observe() {if (observers.has(this)) return; observers.add(this); activeObservers++;}
        disconnect() {if (observers.delete(this)) activeObservers--;}
    }
    class IO {
        constructor(fn) {this.fn=fn; this.elements=new Set(); intersections.add(this); activeIO++;}
        observe(el) {this.elements.add(el);}
        unobserve(el) {this.elements.delete(el);}
        disconnect() {if (intersections.delete(this)) activeIO--; this.elements.clear();}
    }
    const mk = (serial, pos=0) => {
        let caption='English cue for clip '+serial;
        let id='short'+String(serial).padStart(6,'0');
        const line={nodeType:1, get innerText(){return caption;}, getClientRects:()=>[1],
            getAttribute:()=>null,matches:q=>q.includes('ytp-caption-segment'),
            closest:q=>q.includes('ytp-caption')?line:null};
        const track=events({language:'en',mode:'hidden',activeCues:[]});
        const list=events([track]);
        const block=events({getClientRects:()=>[1],getAttribute:k=>k==='video-id'?id:null,
            nodeType:1,matches:q=>q.startsWith('ytd-reel-video-renderer'),closest:()=>null,
            contains:x=>x===block||x===v,classList:{contains:()=>false},
            querySelector:()=>null,querySelectorAll:q=>q==='video'?[v]:q==='.ytp-caption-segment'&&caption?[line]:[],
            appendChild(n){n.parentNode=this;overlay=n;}});
        const v=events({nodeType:1,readyState:2,currentSrc:'blob:'+id,currentTime:0,paused:false,isConnected:true,
            textTracks:list,getClientRects:()=>[1],matches:q=>q.includes('video'),
            closest:q=>q.startsWith('#shorts-player')?block:null,
            getBoundingClientRect:()=>({width:400,height:800,left:0,right:400,top:pos,bottom:pos+800})});
        return {get id(){return id;},line,v,track,block,
            reassign(serial){id='short'+String(serial).padStart(6,'0');},
            setCaption(value){caption=value;},move(p){pos=p;}};
    };
    const loc={protocol:'https:',hostname:'m.youtube.com',origin:'https://m.youtube.com',
        href:'https://m.youtube.com/shorts/short000000',pathname:'/shorts/short000000',search:''};
    const doc=events({documentElement:{},get hidden(){return hidden;},
        querySelector:q=>q==='#movie_player'&&loc.pathname==='/watch'?cards[0]?.block:null,
        querySelectorAll:q=>q.startsWith('ytd-reel-video-renderer')?(known?cards.map(c=>c.block):[]):
            q==='video,iframe[src]'||q==='video'?cards.map(c=>c.v):[],
        createElement:()=>({style:{},setAttribute(){},appendChild(n){this.firstChild=n;},remove(){if(overlay===this)overlay=null;}})});
    const win=events({innerWidth:400,innerHeight:800,MutationObserver:DOM,IntersectionObserver:IO,
        setTimeout(fn,delay=0){const id=++taskID; timeout.set(id,{fn,at:now+delay});return id;},
        clearTimeout(id){timeout.delete(id);},
        webkit:{messageHandlers:{localRussianCue:{postMessage:m=>messages.push(m)}}}});
    const sets=(fn,delay)=>{const id=++taskID;intervals.set(id,{fn,delay,at:now+delay});return id;};
    new Function('location','document','window','setInterval','getComputedStyle','URLSearchParams','Date',source)
        (loc,doc,win,sets,()=>({visibility:'visible'}),URLSearchParams,{now:()=>now});
    const api=win.rtLocalRussian;
    function advance(ms) {
        const end=now+ms;
        for (;;) {
            const jobs=[...timeout,...intervals].filter(([,v])=>v.at<=end).sort((a,b)=>a[1].at-b[1].at);
            if (!jobs.length) break;
            const [id,job]=jobs[0];
            now=job.at;
            if (timeout.has(id)) timeout.delete(id); else job.at+=job.delay;
            job.fn();
        }
        now=end;
    }
    function mutation(target, addedNodes=[], removedNodes=[]) {
        for(const mo of observers) mo.fn([{type:'childList',target,addedNodes,removedNodes}]);
    }
    return {doc,win,api,loc,mk,advance,mutation,
        swap(next, old=[], notify=true) {
            for(const was of cards) if (was!==next && !old.includes(was)) was.v.isConnected=false;
            cards=[next,...old];
            if(notify) mutation(doc,cards.map(c=>c.v));
        },
        navigate(card, via='event') {
            loc.pathname='/shorts/'+card.id;loc.href=loc.origin+loc.pathname;
            if(via==='event') doc.fire('yt-navigate-finish');
            if(via==='pop') win.fire('popstate');
        },
        hidden(x){hidden=x;doc.fire('visibilitychange');},
        forgetCardTags(){known=false;},
        cue(){return messages.filter(m=>m.kind==='cue').at(-1);},
        render(cue, text='Готовый русский перевод'){return api.render(cue.epoch,Number(cue.sequence),text);},
        state(){return {activeObservers,activeIO,...api.shortLifecycleStatus()};},
        get overlay(){return overlay?.style.visibility==='visible'?overlay:null;}
    };
}

{
    const f=fixture();
    f.api.setEnabled(true);
    f.advance(2100);
    assert.deepEqual(f.state(),{activeObservers:1,activeIO:1,watchers:0,boundTracks:0,boundMedia:0,recoveryAttempts:4});
    f.advance(10000);
    assert.equal(f.state().recoveryAttempts,4,'no endless discovery retries with no player');
    const card=f.mk(0);
    f.swap(card);
    f.advance(100);
    assert.equal(f.cue()?.text,'English cue for clip 0','late media DOM wakes exhausted recovery');
    assert.equal(f.render(f.cue()),true);
    assert.equal(f.state().boundMedia,1);

    card.v.paused=true;card.v.fire('pause');
    f.advance(5000);
    assert.ok(f.overlay,'pause keeps subtitle associated with current video time');
    card.v.currentTime=5; card.v.paused=false;card.v.fire('playing');
    f.advance(100);
    assert.equal(f.overlay,null,'resumed video progress expires old visible cue');
    card.setCaption('Fresh words for new play');
    f.mutation(card.line);
    f.advance(120);
    const beforeBackground=f.cue();
    f.hidden(true);
    assert.equal(f.state().activeObservers,0);
    assert.equal(card.v.listenerCount(),0);
    assert.equal(card.v.textTracks.listenerCount(),0);
    assert.equal(card.track.listenerCount(),0);
    assert.equal(f.render(beforeBackground),false,'background invalidates pending paint');
    f.hidden(false);
    f.advance(120);
    assert.notEqual(f.cue().epoch,beforeBackground.epoch);
    assert.equal(f.state().activeObservers,1);
    f.win.fire('pagehide');
    assert.equal(f.state().activeObservers,0);
    f.win.fire('pageshow');
    f.advance(120);
    assert.equal(f.state().boundMedia,1);

    card.setCaption('');
    card.track.mode='showing';
    card.track.activeCues=[{text:'Fresh cue from browser track'}];
    card.track.fire('cuechange');
    f.advance(120);
    assert.equal(f.cue().text,'Fresh cue from browser track','HTML5 cuechange wakes caption provider');
    f.api.setEnabled(false);
    assert.equal(f.state().activeObservers,0);
    assert.equal(f.state().activeIO,0);
    assert.equal(card.v.listenerCount(),0);
}

{
    const f=fixture();
    f.api.setEnabled(true);
    let previous=f.mk(0);
    f.swap(previous);f.advance(120);
    assert.equal(f.render(f.cue()),true);
    const epochs=new Set([f.cue().epoch]);
    for(let n=1;n<=30;n++){
        const next=f.mk(n), oldTranslation=f.cue();
        previous.move(-810);
        f.swap(next,[previous]);
        if (n%2===0) f.advance(25); // physical swipe before URL
        f.navigate(next,n%4===0?'quiet':n%4===1?'pop':'event');
        assert.equal(f.render(oldTranslation),false,'never paint previous clip even at same wall time');
        f.advance(n%4===0?690:n%2===0?110:260);
        const current=f.cue();
        assert.equal(current.text,'English cue for clip '+n);
        assert.equal(epochs.has(current.epoch),false);
        epochs.add(current.epoch);
        assert.ok(f.render(current),'current epoch remains paintable');
        assert.equal(previous.v.listenerCount(),0,'detached old media does not retain listeners');
        assert.equal(previous.track.listenerCount(),0,'detached old track does not retain listeners');
        assert.equal(f.state().activeObservers,1);
        assert.equal(f.state().activeIO,1);
        assert.equal(f.state().boundMedia,1);
        assert.ok(f.state().watchers<=2);
        previous=next;
    }
    assert.equal(epochs.size,31);
    const old=f.cue();
    f.loc.pathname='/watch'; f.loc.search='?v='+previous.id;
    f.win.fire('popstate');
    f.advance(240);
    const watch=f.cue();
    assert.notEqual(watch.epoch,old.epoch,'same ID across surfaces resets route kind');
    assert.equal(f.render(old),false);
    assert.equal(f.render(watch),true,'regular video works after exiting Shorts');
    assert.equal(f.state().activeObservers,0,'regular video leaves Shorts observers detached');
    const back=f.mk(4);
    f.navigate(back); f.swap(back); f.advance(180);
    const returned=f.cue();
    assert.equal(returned.text,'English cue for clip 4');
    assert.notEqual(returned.epoch,watch.epoch);
    assert.equal(f.render(watch),false);
    const priorSeek=f.cue();
    back.v.fire('seeking'); back.v.currentTime=60;
    back.setCaption('After seeking, new English cue');back.v.fire('seeked');
    f.advance(120);
    assert.notEqual(f.cue().epoch,priorSeek.epoch);
    assert.equal(f.render(priorSeek),false);
}

{
    const f=fixture();
    f.forgetCardTags();
    f.api.setEnabled(true);
    f.advance(5000);
    assert.equal(f.state().recoveryAttempts,4);
    const late=f.mk(0);
    f.swap(late);
    f.advance(500);
    assert.equal(f.cue()?.text,'English cue for clip 0',
        'Late anonymous media gets exactly one extra stable confirmation after the old budget exhausted');
    assert.equal(f.render(f.cue()),true);
    late.v.currentTime=12;
    late.v.fire('timeupdate');
    f.advance(100);
    const before=f.cue();
    late.v.currentTime=0;
    late.setCaption('English on repeat');
    late.v.fire('timeupdate');
    f.advance(200);
    assert.notEqual(f.cue().epoch,before.epoch);
    assert.equal(f.render(before),false,'looping cannot paint old translation');
}

{
    const f=fixture(), card=f.mk(0);
    f.api.setEnabled(true);
    f.swap(card);
    const original=f.doc.querySelectorAll;
    let transient=true;
    f.doc.querySelectorAll=q=>{
        if(transient){transient=false;throw Error('Use later DOM');}
        return original(q);
    };
    f.advance(650);
    assert.equal(f.cue()?.text,'English cue for clip 0');
    assert.equal(f.state().activeObservers,1);
    assert.equal(f.state().activeIO,1);
}
{
    const f=fixture(), card=f.mk(0);
    card.v.paused=true; // No outgoing renders, media events or expiring overlays to wake us.
    f.api.setEnabled(true);
    f.swap(card);
    f.advance(0);
    const first=f.cue();
    assert.equal(first?.text,'English cue for clip 0');
    f.advance(30);
    card.setCaption('A provisional update');
    f.mutation(card.line);
    f.advance(60); // The coalescer sampled a changed line at 85ms, before the cue limit.
    assert.equal(f.cue(),first);
    card.setCaption('Last changed paused cue');
    f.mutation(card.line);
    f.advance(29);
    assert.equal(f.cue(),first,'No cue sent before the 120ms deadline');
    f.advance(1);
    assert.equal(f.cue()?.text,'Last changed paused cue',
        'One bounded trailing wake captures the latest quiet cue at the deadline');
    f.advance(2000);
    assert.equal(Number(f.cue().sequence),Number(first.sequence)+1,'No duplicate trailing cue');
}
{
    const f=fixture(), card=f.mk(0);
    card.v.currentTime=20;
    f.api.setEnabled(true);
    f.swap(card);
    f.advance(120);
    const old=f.cue();
    assert.equal(f.render(old),true);

    card.reassign(1); // DOM says next reel while same video element and old blob keep playing.
    f.navigate(card);
    f.advance(120);
    assert.equal(f.cue(),old);
    assert.equal(f.render(old),false);
    card.setCaption('Still the outgoing speaker on retained media');
    f.mutation(card.line);
    f.advance(120);
    assert.equal(f.cue(),old,'A changing outgoing cue is not playback provenance');

    card.v.currentTime=0;
    f.doc.fire('loadedmetadata',card.v); // Same blob was recycled, with proven new playback timeline.
    f.advance(120);
    assert.equal(f.cue(),old,'An exact outgoing cue carried over a verified media reset is still rejected');
    card.setCaption('English cue for clip 0');
    f.mutation(card.line);
    f.advance(120);
    assert.equal(f.cue(),old,'Retained captions can roll back to an earlier outgoing line');
    card.setCaption('Fresh cue from reused live reel');
    f.mutation(card.line);
    f.advance(120);
    const verified=f.cue();
    assert.equal(verified.text,'Fresh cue from reused live reel');
    assert.notEqual(verified.epoch,old.epoch);
    assert.equal(f.render(verified),true);

    card.v.currentSrc='blob:quality-reload';
    f.doc.fire('loadedmetadata',card.v);
    f.advance(120);
    assert.equal(f.cue(),verified,'Old cue is held back even when dynamic media reloads on same URL');
    card.setCaption('Fresh cue after same URL source change');
    f.mutation(card.line);
    f.advance(120);
    assert.equal(f.cue().text,'Fresh cue after same URL source change');
    assert.notEqual(f.cue().epoch,verified.epoch);
}
console.log('Shorts event lifecycle: 30 swipes, delayed DOM, quiet SPA navigation, pause, seek, track, background and observer disposal passed');

{
    const f=fixture(), card=f.mk(0);
    card.v.paused=true;
    card.v.currentSrc='https://private.invalid/watch?cookie=DO_NOT_LEAK';
    card.setCaption('English sensitive sample DO_NOT_LEAK');
    f.api.setEnabled(true);
    f.swap(card);
    f.advance(120);
    assert.equal(f.api.copyShortDiagnostics(card.id),null,'Trace is opt-in');
    f.api.setShortDiagnostics(true);
    f.advance(120);
    card.setCaption('English after consent DO_NOT_LEAK');
    f.mutation(card.line);
    f.advance(120);
    assert.equal(f.render(f.cue()),true);
    const envelope=f.api.copyShortDiagnostics(card.id);
    const trace=envelope.metrics;
    assert.deepEqual(Object.keys(trace).sort(),
        ['captured','cards','eligible','frames','painted','playback','queued','recoveries','rejected',
            'selection','source','stage','videos','visiblePercent'].sort());
    assert.equal(trace.playback,'paused');
    assert.equal(trace.selection,'card');
    assert.equal(trace.captured,1);
    assert.equal(trace.painted,1);
    assert.ok(!JSON.stringify(trace).match(/private|cookie|DO_NOT_LEAK|short000000|English/i));
    trace.stage='spoofed'; // Snapshot is an isolated projection; exporting does not mutate live metrics.
    assert.equal(f.api.copyShortDiagnostics(card.id).metrics.stage,'source');
    f.api.setShortDiagnostics(false);
    assert.equal(f.api.copyShortDiagnostics(card.id),null,'Disabling discards retained information');
    f.api.setShortDiagnostics(true);
    assert.equal(f.api.copyShortDiagnostics(card.id).metrics.captured,0);
    assert.equal(f.api.shortDiagnosticsEpochIsCurrent(card.id,envelope.stamp),false,
        'A delayed copy from earlier consent is invalid after off→on');
    const prior=f.api.copyShortDiagnostics(card.id), old=f.cue(), next=f.mk(1);
    card.move(-810);f.swap(next,[card]);f.navigate(next);
    f.advance(180);
    assert.equal(f.render(old),false);
    assert.equal(f.api.copyShortDiagnostics(card.id),null,'No snapshot for the outgoing route');
    assert.equal(f.api.shortDiagnosticsEpochIsCurrent(card.id,prior.stamp),false);
    assert.equal(f.api.copyShortDiagnostics(next.id).metrics.rejected,1,'Counts stale replay without keeping the old result');
    f.loc.pathname='/watch'; f.loc.search='?v='+next.id;
    f.win.fire('popstate');f.advance(240);
    assert.equal(f.api.copyShortDiagnostics(next.id),null,'Regular watch routes cannot export Shorts traces');
    card.move(0); f.navigate(card); f.swap(card); f.advance(180);
    assert.equal(f.api.shortDiagnosticsEpochIsCurrent(card.id,prior.stamp),false,
        'Returning to an identical Short cannot revive a previous playback stamp');
    const exact=f.api.copyShortDiagnostics(card.id);
    card.v.currentSrc='blob:still-same-route-new-source';
    assert.equal(f.api.shortDiagnosticsEpochIsCurrent(card.id,exact.stamp),false,
        'Callback revalidates current media even before an observer has emitted its reset');
}
console.log('Opt-in diagnostics snapshot: bounded allowlist, local replay, zero identifiers or caption payload');
