// DOM-boundary safety and history tests; browser layout is verified separately.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

class Element {
  constructor(tag) { this.tag = tag; this.tagName=String(tag).toUpperCase(); this.children = []; this.listeners = {}; this.isConnected = true; this.dataset={}; this.classList={add(){}}; }
  append(...nodes) { this.children.push(...nodes); }
  replaceChildren(...nodes) { this.children = nodes; this.activeElement = null; }
  animate(frames, options) { this.animations = (this.animations || 0) + 1; this.animationOptions = options; return {cancel(){}}; }
  setAttribute(key, value) { this[key] = value; }
  removeAttribute(key) { delete this[key]; }
  addEventListener(name, handler) { this.listeners[name] = handler; }
  attachShadow() { return this.shadowRoot = new Element('shadow'); }
  dispatchEvent(event) { this.lastEvent = event; }
  checkValidity() { return true; }
  querySelector(tag) { return find(this,n=>tag.startsWith('.') ? (n.className||'').split(' ').includes(tag.slice(1)) : n.tag===tag); }
}
function runtime(helpers) {
  const registry = new Map();
  const timers = new Map(), timeouts = new Map(), documentListeners = {};
  let clock = 0, serial = 0;
  const advance = async milliseconds => {
    const end = clock + milliseconds;
    while (true) {
      const due = [...timeouts.entries()].filter(([,t]) => t.at <= end).sort((a,b) => a[1].at-b[1].at)[0];
      if (!due) break;
      clock = due[1].at; timeouts.delete(due[0]); await due[1].fn();
    }
    clock = end;
  };
  const context = {
    HTMLElement: Element,
    document: { createElement: (tag) => registry.has(tag) ? new (registry.get(tag))() : new Element(tag), createElementNS: (_,tag)=>new Element(tag), createTextNode: text=>({textContent:text}), hidden:false, addEventListener:(name,fn)=>{documentListeners[name]=fn;}, removeEventListener:(name,fn)=>{if(documentListeners[name]===fn)delete documentListeners[name];} },
    customElements: { get: (name) => registry.get(name), define: (name, value) => registry.set(name, value) },
    navigator: { language: 'en' },
    window: { setInterval: (fn, delay) => { timers.set(fn, delay); return fn; }, clearInterval: (id) => timers.delete(id),
      setTimeout:(fn,delay)=>{const id=++serial; timeouts.set(id,{fn,at:clock+delay});return id;}, clearTimeout:id=>timeouts.delete(id), matchMedia:()=>({matches:false}),
      ...(helpers ? { loadCardHelpers: async () => helpers } : {}) },
    Option: class { constructor(text, value) { this.text = text; this.value = value; } },
    CustomEvent: class { constructor(type, options) { this.type = type; Object.assign(this, options); } },
  };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(__dirname,
    '../custom_components/bticino_smarther_mqtt/frontend/smarther-panel.js'), 'utf8'), context);
  return { registry, timers, timeouts, advance, documentListeners, context };
}
async function main() {
  const ids = { climate: 'climate.renamed', program: 'select.renamed', humidity: 'sensor.humidity', boost_end: 'sensor.boost_end', boost_30: 'button.boost', boost_60: 'button.boost_60', cancel_boost: 'button.cancel', active_program: 'sensor.active' };
  const device = { entry_id: 'synthetic', title: 'Synthetic', entities: ids };
  const now = Date.now();
  const states = {
    [ids.climate]: { state: 'heat', attributes: { source: 'bticino_mqtt_legacy_bridge', controls_enabled: true,
      last_live_message: new Date(now).toISOString(), control_max_age_seconds: 1200, current_temperature: 20.5, temperature: 21,
      min_temp: 8, max_temp: 30, hvac_action: 'heating', hvac_modes: ['heat','off','auto'] } },
    [ids.program]: { state: '1', attributes: { options: ['1','2'] } },
    [ids.humidity]: { state: '45', attributes: { unit_of_measurement: '%' } },
    [ids.boost_30]: { state: 'unknown', attributes: {} },
    [ids.boost_60]: { state: 'unknown', attributes: {} },
    [ids.cancel_boost]: { state: 'unknown', attributes: {} },
    [ids.active_program]: { state: '1', attributes: {} },
  };
  const calls = [], queries = [];
  const hass = { language: 'en', states, entities: Object.fromEntries(Object.values(ids).map(id => [id,{device_id:'synthetic'}])),
    config: { unit_system: { temperature: '°C' }, time_zone: 'Europe/Rome' },
    callWS: async (msg) => {
      queries.push(msg);
      if (msg.type === 'bticino_smarther_mqtt/panel_info') return { entries: [device] };
      assert.equal(msg.type, 'history/history_during_period');
      assert.ok(msg.entity_ids.every(id=>Object.values(ids).includes(id)));
      return { [ids.climate]: [
        {lu:(now-3600000)/1000,s:'heat',a:{current_temperature:20}},
        {lu:(now-3000000)/1000,s:'heat',a:{current_temperature:21}},
        {lu:(now-2000000)/1000,s:'unavailable',a:{}},
        {lu:(now-1000000)/1000,s:'heat',a:{current_temperature:22}}],
        [ids.humidity]: [{lu:now/1000,s:'unknown',a:{}}] };
    },
    callService: async (...args) => calls.push(args),
  };
  const {registry,timers,timeouts,advance,documentListeners,context}=runtime();
  assert.equal(vm.runInContext('JSON.stringify(Object.keys(TEXT.en).sort())',context),vm.runInContext('JSON.stringify(Object.keys(TEXT.it).sort())',context));
  const panel = new (registry.get('smarther-panel'))();
  panel._hass = hass;
  await panel._load();
  assert.equal(panel._cards.length,1,'One complete thermostat per device');
  const widget=panel._cards[0];
  assert.equal(widget._view,'climate');
  assert.equal(calls.length,0,'Dial rendering sends no services');
  states[ids.climate].attributes.vendor_mode='BOOST';
  states[ids.boost_end]={state:new Date(now+90*60000).toISOString(),attributes:{}};
  context.boostHass=hass;context.boostIds=ids;context.boostNow=now;
  assert.equal(vm.runInContext('boostCountdown(boostHass,boostIds,boostNow).percent',context),100);
  // Refresh live telemetry so the passage of time remains a valid live sample.
  states[ids.climate].attributes.last_live_message=new Date(now+45*60000).toISOString();
  assert.equal(vm.runInContext('boostCountdown(boostHass,boostIds,boostNow+45*60000).percent',context),50);
  states[ids.climate].attributes.last_live_message=new Date(now).toISOString();
  states[ids.boost_end].state=new Date(now+45*60000).toISOString();
  widget._render(true);
  let track=find(widget.shadowRoot,n=>n.className==='boost-track');
  assert.equal(track['aria-valuemax'],'90');
  assert.ok(Number.parseFloat(track.children[0].style.split(':')[1])>49);
  widget.shadowRoot.activeElement={tagName:'INPUT'};
  states[ids.boost_end].state=new Date(now+9*60000).toISOString();
  widget._render();
  assert.ok(Number.parseFloat(track.children[0].style.split(':')[1])<11,'Countdown updates while target field has focus');
  widget.shadowRoot.activeElement=null;
  hass.entities[ids.boost_end].device_id='other';
  assert.equal(vm.runInContext('boostCountdown(boostHass,boostIds,boostNow)',context),null,'No cross-device countdown');
  hass.entities[ids.boost_end].device_id='synthetic';
  states[ids.boost_end].state='unavailable';
  assert.equal(vm.runInContext('boostCountdown(boostHass,boostIds,boostNow)',context),null);
  states[ids.boost_end].state=new Date(now+45*60000).toISOString();
  assert.equal(vm.runInContext('boostCountdown(boostHass,boostIds,boostNow+21*60000)',context),null,'Do not animate stale telemetry');
  states[ids.boost_end].state=new Date(now-60000).toISOString();
  assert.equal(vm.runInContext('boostCountdown(boostHass,boostIds,boostNow).percent',context),0);
  states[ids.climate].attributes.vendor_mode='MANUAL';
  assert.equal(vm.runInContext('boostCountdown(boostHass,boostIds,boostNow)',context),null,'Cancelled Boost empties the bar');
  const oldCards=panel._cards;
  await panel._load();assert.equal(panel._cards,oldCards,'Metadata refresh preserves editing');
  widget._activate('temperature');await new Promise(resolve=>setImmediate(resolve));
  assert.equal(calls.length,0,'Chart navigation is read-only');
  assert.ok(widget._history.chart.data);
  widget._activate('humidity');await new Promise(resolve=>setImmediate(resolve));
  assert.equal(queries.filter(q=>q.type==='history/history_during_period').length,1,'Temperature/humidity share bounded history cache');
  assert.ok(textContent(widget.shadowRoot).includes('No recorded data'),'Unknown humidity is not zero');
  // Inspectable charts: real sample times, numeric axes, gaps and extrema.
  const chartStart = Date.parse('2026-12-12T08:00:00Z'), chartEnd = chartStart+86400000;
  const row = (hours,value) => ({lu:(chartStart+hours*3600000)/1000,s:value===null?'unavailable':'heat',a:{current_temperature:value}});
  const fixture=[row(-2,17),row(-1,19.5),row(2,18.5),row(8,null),row(14,21.3),row(20,19.8),row(25,99)];
  const humidityRow=(hours,state)=>({lu:(chartStart+hours*3600000)/1000,s:state,a:{}});
  widget._history.chart={start:chartStart,end:chartEnd,fetched:Date.now(),data:{
    [ids.climate]:fixture,[ids.humidity]:[humidityRow(1,'0'),humidityRow(4,'unknown'),humidityRow(9,'100'),humidityRow(16,'95.5')]
  }};
  const queryCount=queries.length;
  widget._activate('temperature');
  const graph=()=>find(widget.shadowRoot,n=>n.class==='history-chart');
  const readout=()=>widget.shadowRoot.querySelector('.history-readout');
  const cursor=()=>find(graph(),n=>n['data-part']==='cursor');
  const collect=(node,predicate)=>[...(predicate(node)?[node]:[]),...(node.children||[]).flatMap(child=>collect(child,predicate))];
  const pointEvent=(hours,extra={})=>({clientX:10+(43+hours/24*265)/2,clientY:20+80/2,pointerType:'mouse',pointerId:1,button:0,...extra});
  const bindBounds=()=>{graph().getBoundingClientRect=()=>({left:10,top:20,width:160,height:90});};
  bindBounds();
  assert.equal(queries.length,queryCount,'No extra history request for chart inspection');
  assert.equal(readout().textContent,'Last 24 hours');
  assert.equal(cursor().display,'none');
  assert.equal(collect(graph(),n=>n['data-part']==='x-tick').length,4);
  const yTicks=collect(graph(),n=>n['data-part']==='y-tick');
  assert.ok(yTicks.length>=3&&yTicks.length<=5);
  assert.ok(yTicks.every(n=>n.textContent.endsWith('°')));
  assert.equal(collect(graph(),n=>n['data-part']==='extreme').length,2);
  assert.equal(collect(graph(),n=>n.tag==='polyline').length,2,'Unavailable splits line segments');
  const extremes=collect(widget.shadowRoot,n=>n.className==='history-extreme');
  assert.ok(textContent(extremes[0]).includes('18.5 °C'));
  assert.ok(textContent(extremes[1]).includes('21.3 °C'));
  assert.ok(textContent(extremes[0]).includes('11:00'),'Extremum time is HA timezone');
  graph().listeners.pointermove(pointEvent(3));
  assert.equal(readout().textContent,'18.5 °C · 11:00','Snap to the actual recorded sample');
  assert.equal(cursor().display,undefined);
  graph().listeners.pointermove(pointEvent(0));
  assert.equal(readout().textContent,'19.5 °C · 08:00','Carry-in retains original recorded timestamp');
  graph().listeners.pointermove(pointEvent(12));
  assert.equal(readout().textContent,'No data · 17:00','Gap is not interpolated');
  assert.equal(cursor().children[1].display,'none');
  const oldGraph=graph(); widget._historyVersion=(widget._historyVersion||0)+1;widget._render();
  assert.equal(graph(),oldGraph,'Telemetry/history redraw does not interrupt inspection');
  graph().listeners.pointerleave({pointerType:'mouse'});
  assert.equal(readout().textContent,'Last 24 hours');
  assert.equal(cursor().display,'none');
  widget._render(); assert.ok(graph()!==oldGraph,'Refresh after dismissal');
  bindBounds();
  graph().listeners.pointerdown(pointEvent(14,{pointerType:'touch',pointerId:7}));
  graph().listeners.pointermove(pointEvent(20,{pointerType:'touch',pointerId:7}));
  graph().listeners.pointerup({pointerId:7});
  assert.equal(readout().textContent,'19.8 °C · 05:00','Touch selection stays readable after release');
  graph().listeners.blur();assert.equal(cursor().display,'none');
  graph().listeners.focus();
  graph().listeners.keydown({key:'Home',preventDefault(){}});
  assert.equal(readout().textContent,'19.5 °C · 08:00');
  graph().listeners.keydown({key:'ArrowRight',preventDefault(){}});
  assert.equal(readout().textContent,'18.5 °C · 11:00');
  graph().listeners.keydown({key:'Escape',preventDefault(){}});
  assert.equal(cursor().display,'none');
  collect(widget.shadowRoot,n=>n.className==='history-extreme')[1].listeners.click();
  assert.equal(readout().textContent,'21.3 °C · 23:00','Tap maximum selects its sample');
  widget._activate('humidity'); bindBounds();
  assert.equal(readout().textContent,'Last 24 hours','View change clears cursor');
  assert.ok(collect(graph(),n=>n['data-part']==='y-tick').every(n=>n.textContent.endsWith('%')));
  assert.ok(collect(graph(),n=>n['data-part']==='y-tick').some(n=>n.textContent==='0%'),'Zero humidity axis tick is not negative zero');
  assert.ok(collect(graph(),n=>n['data-part']==='y-tick').every(n=>n.textContent!=='-0%'));
  graph().listeners.pointermove(pointEvent(1));
  assert.equal(readout().textContent,'0 % · 10:00','Real zero humidity is not missing');
  graph().listeners.pointermove(pointEvent(9));
  assert.equal(readout().textContent,'100 % · 18:00');
  graph().listeners.pointerdown(pointEvent(16,{pointerType:'touch',pointerId:8}));
  graph().listeners.pointercancel({pointerId:8});
  assert.equal(readout().textContent,'Last 24 hours','Vertical scroll / touch cancel clears selection');
  for(const [low,high,humidity] of [[19,19,false],[-4.5,-4.5,false],[0,0,true],[100,100,true],[0,100,true],[95.5,96,true]]) {
    const scale=vm.runInContext(`historyScale(${low},${high},${humidity})`,context);
    assert.ok(scale.high>scale.low && scale.low<=low && scale.high>=high);
    assert.ok(scale.ticks.length>=3&&scale.ticks.length<=5,'Readable tick count');
    assert.ok(scale.ticks.every(tick=>!Object.is(tick,-0)),'Normalize negative zero on numeric axes');
    if(humidity)assert.ok(scale.low>=0&&scale.high<=100,'Humidity axis stays physical');
  }
  assert.equal(vm.runInContext('nearestHistoryIndex([{time:0,value:null},{time:10,value:22}],20)',context),1,'After the final known sample, do not snap back to an earlier gap');
  assert.equal(vm.runInContext('nearestHistoryIndex([{time:0,value:22},{time:10,value:null}],20)',context),1,'A final reported gap is still missing');
  assert.equal(vm.runInContext('nearestHistoryIndex([{time:0,value:22},{time:10,value:null},{time:20,value:23}],19)',context),1,'Do not cross an explicitly missing interval before its end');
  assert.equal(calls.length,0,'History chart interactions never send thermostat services');
  assert.equal(queries.length,queryCount,'Both interactive views reuse the same cache');
  widget._activate('boost');
  find(widget.shadowRoot,n=>n.textContent==='60 min').listeners.click();
  assert.equal(widget._boostMinutes,60);assert.equal(calls.length,0,'Duration choice alone is not a command');
  widget._activate('program');assert.equal(calls.length,0);
  await widget._command('climate','set_temperature',ids.climate,{temperature:null});
  assert.equal(calls.length,0,'Blank temperature rejected');
  await widget._command('climate','set_temperature',ids.climate,{temperature:22});
  assert.equal(calls.length,1);assert.equal(states[ids.climate].attributes.temperature,21,'No optimistic state');
  states[ids.climate].attributes.controls_enabled=false;
  await widget._command('button','press',ids.boost_30);
  states[ids.climate].attributes.controls_enabled=true;
  states[ids.climate].attributes.last_live_message='2000-01-01T00:00:00Z';
  await widget._command('button','press',ids.boost_30);
  states[ids.climate].attributes.last_live_message=null;
  states[ids.climate].attributes.last_message_retained=true;
  await widget._command('button','press',ids.boost_30);
  states[ids.climate].state='unavailable';await widget._command('button','press',ids.boost_30);
  states[ids.climate].state='heat';states[ids.climate].attributes.last_live_message=new Date().toISOString();
  hass.entities[ids.boost_30].device_id='other';await widget._command('button','press',ids.boost_30);
  assert.equal(calls.length,3,'Stale and retained states allow controls; readonly/unavailable/cross-device states block them');
  await widget._command('select','select_option',ids.program,{option:'missing'});
  await widget._command('button','press',ids.cancel_boost);
  assert.equal(calls.length,3,'Invalid option and inactive cancel rejected');
  widget._history={};const originalWS=hass.callWS;
  hass.callWS=async()=>{throw Error('History unavailable');};
  widget._activate('temperature');await new Promise(resolve=>setImmediate(resolve));
  assert.ok(textContent(widget.shadowRoot).includes('History is unavailable'));
  widget._activate('climate');assert.equal(calls.length,3,'Missing Recorder does not block the thermostat or call services');
  hass.callWS=originalWS;
  panel.connectedCallback();widget.connectedCallback();
  await new Promise(resolve=>setImmediate(resolve));
  assert.ok([...timers.values()].includes(30000)&&[...timers.values()].includes(15000));
  panel.disconnectedCallback();widget.disconnectedCallback();assert.equal(timers.size,0);
  // Real metadata can return multiple entries with renamed, disjoint entities.
  const ids2=Object.fromEntries(Object.entries(ids).map(([key,id])=>[key,id+'_second']));
  for(const [key,id] of Object.entries(ids2)) {
    states[id]=JSON.parse(JSON.stringify(states[ids[key]]));
    hass.entities[id]={device_id:'second'};
  }
  hass.callWS=async()=>({entries:[device,{entry_id:'second',title:'Second thermostat',entities:ids2}]});
  await panel._load();
  assert.equal(panel._cards.length,2,'Every visible Smarther gets its own card');
  assert.equal(panel._cards[0]._ids.climate,ids.climate);
  assert.equal(panel._cards[1]._ids.climate,ids2.climate);
  assert.ok(textContent(panel._cards[1].shadowRoot).includes('Second thermostat'));
  const second=panel._cards[1],before=calls.length;
  await second._command('climate','set_temperature',ids.climate,{temperature:23});
  assert.equal(calls.length,before,'Second card cannot control the first thermostat');
  const midnight=Date.parse('2026-10-24T22:05:00Z');
  context.statsInput=[{lu:Date.parse('2026-10-24T21:55:00Z')/1000,s:'heat',a:{hvac_action:'heating',last_live_message:'2026-10-24T21:55:00Z',control_max_age_seconds:1200}}];
  context.statsEnd=midnight;
  let days=vm.runInContext('recordedHeating(statsInput,statsEnd,"Europe/Rome")',context);
  assert.equal(days[5].heating,5*60000);assert.equal(days[6].heating,5*60000,'Local-midnight split');
  context.statsEnd=Date.parse('2026-10-25T06:00:00Z');
  days=vm.runInContext('recordedHeating(statsInput,statsEnd,"Europe/Rome")',context);
  assert.equal(days.reduce((sum,day)=>sum+day.heating,0),20*60000,'Never extrapolate stale heating across recording gaps');
  context.statsInput=[{lu:Date.parse('2026-10-25T00:55:00Z')/1000,s:'heat',a:{hvac_action:'heating',last_live_message:'2026-10-25T00:55:00Z',control_max_age_seconds:1200}}];
  context.statsEnd=Date.parse('2026-10-25T01:05:00Z');
  assert.equal(vm.runInContext('recordedHeating(statsInput,statsEnd,"Europe/Rome").reduce((n,d)=>n+d.heating,0)',context),10*60000,'Repeated DST hour must not double elapsed minutes');
  context.statsInput[0].s='unavailable';
  assert.equal(vm.runInContext('recordedHeating(statsInput,statsEnd,"Europe/Rome").reduce((n,d)=>n+d.known,0)',context),0);
  assert.equal(vm.runInContext('number(" ")',context),null);
  // Seven calendar days, including the longer fall-back day.
  assert.equal(vm.runInContext('statisticsStart(Date.parse("2026-10-25T22:59:59Z"),"Europe/Rome")',context),Date.parse('2026-10-18T22:00:00Z'));
  assert.equal(vm.runInContext('statisticsStart(Date.parse("2026-03-29T21:59:59Z"),"Europe/Rome")',context),Date.parse('2026-03-22T23:00:00Z'));
  assert.equal(vm.runInContext('JSON.stringify(heatingSummary([{known:60000,heating:0},{known:0,heating:0},{known:7200000,heating:7200000}]))',context),JSON.stringify({count:2,total:7200000,average:3600000}));
  assert.equal(vm.runInContext('heatingSummary([{known:0,heating:0}]).average',context),null);
  const statsView=new Element('div');
  widget._statistics(statsView,{end:midnight,data:{[ids.climate]:[
    {lu:Date.parse('2026-10-24T21:55:00Z')/1000,s:'heat',a:{hvac_action:'heating',last_live_message:'2026-10-24T21:55:00Z',control_max_age_seconds:1200}}
  ]}});
  const renderedStats=textContent(statsView);
  for (const label of ['5 min · today','7-day total','10 min','Daily average','2/7 days with data','Today in progress']) assert.ok(renderedStats.includes(label),label);
  assert.ok(find(statsView,n=>n.tag==='line'&&n['stroke-dasharray']),'Average reference line');
  // Daily bars use minutes below one hour and compact hours/minutes above.
  for (const [minutes,label] of [[0,'0 min'],[59,'59 min'],[60,'1h'],[61,'1h01m'],[95,'1h35m'],[400,'6h40m'],[500,'8h20m'],[1440,'24h']]) {
    assert.equal(vm.runInContext(`formatBarRuntime(${minutes} * 60000)`,context),label);
  }
  const compactStats = new Element('div');
  const weekStart = Date.parse('2026-12-07T10:00:00Z');
  const dailyMinutes = [500,400,60,95,0,null,0];
  const sampleDays = dailyMinutes.flatMap((minutes,index)=>{
    if (minutes===null) return [];
    const stamp=weekStart+index*86400000;
    return [{lu:stamp/1000,s:'heat',a:{
      hvac_action:minutes===0?'idle':'heating',
      last_live_message:new Date(stamp).toISOString(),
      control_max_age_seconds:Math.max(1,minutes)*60,
    }}];
  });
  widget._statistics(compactStats,{end:Date.parse('2026-12-13T21:00:00Z'),data:{[ids.climate]:sampleDays}});
  const meanLine=find(compactStats,n=>n.tag==='line'&&n['stroke-dasharray']);
  const meanY=Number(meanLine.y1);
  ['8h20m','6h40m','1h','1h35m','0 min','—','0 min'].forEach((label,index)=>{
    const node=find(compactStats,n=>n.tag==='text'&&n.x===String(20+index*42)&&n.y!=='122');
    assert.equal(node.textContent,label,'Daily bar '+index);
    const y=Number(node.y);
    assert.ok(meanY-y>=4-1e-6||y-meanY>11,'Daily label clears mean line');
  });
  assert.ok(Number(find(compactStats,n=>n.tag==='text'&&n.textContent==='1h35m').y)<92-95/500*75,'Overlapping label is lifted');
  assert.ok(textContent(compactStats).includes('0 min · today'),'Today total stays in minutes');
  // Debounced Manual changes, explicit mode switches and live-only feedback.
  widget._activate('climate');
  widget.connectedCallback();
  const getInput=()=>widget.shadowRoot.querySelector('input');
  const getApply=()=>widget.shadowRoot.querySelector('.temperature-apply');
  const getWarning=()=>widget.shadowRoot.querySelector('.temperature-warning');
  const getCenter=()=>widget.shadowRoot.querySelector('.target-value');
  const getDetail=()=>widget.shadowRoot.querySelector('.temperature-detail');
  const pressEnter=()=>getInput().listeners.keydown({key:'Enter',preventDefault(){}});
  const blur=()=>getInput().listeners.blur();
  const type=value=>{const input=getInput(); input.value=value; widget.shadowRoot.activeElement=input; input.listeners.input(); assert.equal(getInput(),input,'Typing keeps the field');};
  const plus=()=>find(widget.shadowRoot,n=>n['aria-label']==='Increase target temperature');
  const minus=()=>find(widget.shadowRoot,n=>n['aria-label']==='Decrease target temperature');
  const attr=states[ids.climate].attributes;
  attr.vendor_mode='MANUAL'; attr.temperature=21; attr.last_live_manual_target='2026-10-25T01:00:00Z';
  widget._render(true);
  let count=calls.length;
  assert.equal(getApply().hidden,true); assert.equal(getWarning().hidden,true);
  assert.equal(widget.shadowRoot.querySelector('.temperature-apply-slot'),undefined,'No reserved row');
  await pressEnter(); await advance(2000); assert.equal(calls.length,count);
  plus().listeners.click(); await advance(1000); plus().listeners.click(); await advance(1999);
  assert.equal(calls.length,count,'Each touch restarts the delay');
  assert.equal(Number(getInput().value),21.2); assert.equal(getApply().hidden,true);
  await advance(1); assert.equal(calls.length,++count); assert.equal(calls.at(-1)[2].temperature,21.2);
  assert.equal(Number(getInput().value),21.2,'Keep requested value while waiting');
  assert.equal(attr.temperature,21,'No optimistic reported state');
  assert.equal(getCenter().animations,undefined,'Service success is not confirmation');
  assert.equal(getInput().disabled,true);
  await pressEnter(); assert.equal(calls.length,count,'No duplicate pending submit');
  attr.last_live_message='2026-10-25T01:01:00Z'; attr.temperature=21.2; widget._render();
  assert.equal(getCenter().animations,undefined,'A changed merged value without a new live setpoint marker is not confirmation');
  attr.last_live_manual_target=null; widget._render();
  assert.equal(getCenter().animations,undefined,'Retained setpoint does not confirm');
  attr.last_live_manual_target='2026-10-25T01:02:00Z'; widget._render();
  assert.equal(getCenter().animations,1); assert.equal(getCenter().animationOptions.duration,1000);
  assert.equal(getInput().disabled,false); assert.equal(getApply().hidden,true);
  widget._render(true); assert.equal(getCenter().animations,undefined,'Do not repeat the highlight on re-render');
  await advance(20000); assert.equal(getWarning().hidden,true,'Confirmed request cancels timeout');

  plus().listeners.click(); minus().listeners.click(); await advance(2000);
  assert.equal(calls.length,count,'Revert cancels the unsent command');
  type('22'); await advance(3000); assert.equal(calls.length,count,'Typing is never auto-submitted mid-number');
  for(const bad of ['', '30.1', '21.05']) {type(bad); blur(); await advance(2000); await pressEnter();}
  assert.equal(calls.length,count,'Invalid edits never send');
  type('21.25'); plus().listeners.click(); assert.equal(Number(getInput().value),21.3);
  minus().listeners.click(); assert.equal(Number(getInput().value),21.2);
  await advance(2000); assert.equal(calls.length,count,'Off-step recovery followed by revert');
  type('22'); blur(); await advance(1999); assert.equal(calls.length,count);
  await advance(1); assert.equal(calls.length,++count,'Blur commits after delay');
  await advance(20000); assert.equal(getWarning().hidden,false);
  assert.equal(getDetail().hidden,true,'No visible textual row on timeout');
  assert.equal(getCenter().animations,undefined);
  await advance(40000); assert.equal(calls.length,count,'No automatic retry');
  getWarning().listeners.click(); assert.equal(getDetail().hidden,false);
  assert.ok(textContent(getDetail()).includes('no matching live setpoint'));
  const originalService=hass.callService;
  hass.callService=async()=>{throw Error('synthetic refusal');};
  await widget.shadowRoot.querySelector('.temperature-retry').listeners.click();
  assert.equal(getWarning().hidden,false); assert.equal(Number(getInput().value),22);
  assert.equal(getWarning()['aria-label'],'Temperature command failed.');
  hass.callService=originalService;
  type('22.1'); await pressEnter(); assert.equal(calls.length,++count,'Enter commits in Manual');
  attr.temperature=22.1; attr.last_live_manual_target='2026-10-25T01:03:00Z';
  context.window.matchMedia=()=>({matches:true}); widget._render();
  assert.equal(getCenter()['data-confirmed'],'','Reduced motion uses a stationary highlight');
  assert.equal(getCenter().animations,undefined); await advance(1000); assert.equal(getCenter()['data-confirmed'],undefined);
  context.window.matchMedia=()=>({matches:false});

  // New live values before the service resolves still confirm only on success.
  type('23'); let resolveSend;
  hass.callService=(...args)=>{calls.push(args);return new Promise(resolve=>{resolveSend=resolve;});};
  const sending=pressEnter(); assert.equal(calls.length,++count);
  attr.temperature=23; attr.last_live_manual_target='2026-10-25T01:04:00Z'; widget._render();
  assert.equal(getCenter().animations,undefined);
  resolveSend();await sending;assert.equal(getCenter().animations,1);
  hass.callService=originalService;

  plus().listeners.click(); attr.vendor_mode='AUTOMATIC'; states[ids.climate].state='auto'; widget._render();
  await advance(2000); assert.equal(calls.length,count,'External mode change cancels delayed Manual send');
  for(const [mode,hvac] of [['AUTOMATIC','auto'],['PROTECTION','off'],['BOOST','heat']]) {
    attr.vendor_mode=mode; states[ids.climate].state=hvac; widget._activate('climate');
    type('24'); blur(); await advance(3000); await pressEnter();
    assert.equal(calls.length,count,'No implicit Manual switch from '+mode);
    assert.equal(getApply().hidden,false); assert.equal(getApply().textContent,'Switch to Manual');
    await getApply().listeners.click(); assert.equal(calls.length,++count);
    attr.vendor_mode='MANUAL'; states[ids.climate].state='heat'; attr.temperature=24;
    attr.last_live_manual_target=new Date(Date.parse(attr.last_live_manual_target)+60000).toISOString();
    widget._render(); assert.equal(getCenter().animations,1);
    attr.temperature=23;
  }
  widget._render(true); plus().listeners.click(); widget._activate('info'); await advance(3000);
  assert.equal(calls.length,count,'Navigation cancels delayed send');
  widget._activate('climate'); plus().listeners.click(); context.document.hidden=true;
  documentListeners.visibilitychange(); context.document.hidden=false; documentListeners.visibilitychange();
  await advance(3000); assert.equal(calls.length,count,'Backgrounding cancels delayed send');
  plus().listeners.click(); attr.controls_enabled=false; widget._render(); await advance(3000);
  assert.equal(calls.length,count,'Permission loss cancels delayed send'); assert.equal(getInput().disabled,true);
  attr.controls_enabled=true; widget._render();
  plus().listeners.click(); await widget._command('climate','set_hvac_mode',ids.climate,{hvac_mode:'off'});
  assert.equal(calls.length,++count); await advance(3000); assert.equal(calls.length,count,'Mode action cancels scheduled temperature');

  // Exercise the real mode listeners with an unsent Manual draft and an Auto setpoint.
  hass.language='it'; attr.vendor_mode='MANUAL'; attr.temperature=17; states[ids.climate].state='heat'; widget._activate('climate');
  const modeButton=label=>widget.shadowRoot.querySelector('.modes').children.find(button=>button.textContent===label);
  find(widget.shadowRoot,n=>n['aria-label']==='Aumenta temperatura desiderata').listeners.click();
  await advance(500); await modeButton('Auto').listeners.click();
  attr.vendor_mode='AUTOMATIC'; attr.temperature=13; states[ids.climate].state='auto'; widget._render(true);
  await modeButton('Manuale').listeners.click(); await advance(25000);
  assert.equal(calls.length,count+=2,'No delayed temperature or Off command follows the mode listeners');
  assert.equal(JSON.stringify(calls.slice(-2)),JSON.stringify([
    ['climate','set_hvac_mode',{hvac_mode:'auto',entity_id:ids.climate}],
    ['climate','set_hvac_mode',{hvac_mode:'heat',entity_id:ids.climate}],
  ]));
  assert.equal(states[ids.climate].state,'auto','Mode clicks preserve the reported state until telemetry arrives');
  assert.equal(attr.temperature,13,'The frontend does not choose a fallback setpoint');

  await modeButton('Manuale').listeners.click();
  assert.equal(calls.length,count,'Repeated identical mode request waits for the device');

  // A repeated mode action must cancel any adjustment started in between.
  attr.has_heating_target=true; attr.heating_protection_c=13;
  find(widget.shadowRoot,n=>n['aria-label']==='Aumenta temperatura desiderata').listeners.click();
  await modeButton('Off').listeners.click(); assert.equal(calls.length,++count);
  find(widget.shadowRoot,n=>n['aria-label']==='Aumenta temperatura desiderata').listeners.click();
  await modeButton('Off').listeners.click(); await advance(3000);
  assert.equal(calls.length,count,'Repeated Off cancels the draft without a second send');

  // Debounced +/- from Off and Auto. These use the actual listeners, including
  // redraws between clicks, an early explicit apply, and a delayed response.
  hass.language='en';
  attr.has_heating_target=true; attr.heating_protection_c=13; attr.target_temp_step=0.1;
  for (const [mode,hvac,start,expected,applyNow] of [
    ['PROTECTION','off',13,13.4,false], ['AUTOMATIC','auto',13,13.4,false],
    ['AUTOMATIC','auto',17,16.9,false], ['PROTECTION','off',13,13.4,true],
  ]) {
    attr.vendor_mode=mode; states[ids.climate].state=hvac; attr.temperature=start;
    attr.last_live_manual_target=null; widget._activate('climate');
    if(start===13) {
      assert.equal(minus().disabled,true);
      assert.equal(Number(getInput().min),13.1);
      plus().listeners.click(); minus().listeners.click(); await advance(2100);
      assert.equal(calls.length,count,'Returning to protection cancels the draft');
      for(let i=0;i<4;i++){plus().listeners.click(); widget._render(true); await advance(150);}
    } else minus().listeners.click();
    assert.equal(Number(getInput().value),expected);
    assert.equal(calls.length,count);
    if(applyNow) {
      const apply=getApply();
      await apply.listeners.click(); await apply.listeners.click();
    } else {
      await advance(1800); assert.equal(calls.length,count);
      await advance(200);
    }
    assert.equal(calls.length,++count);
    assert.equal(JSON.stringify(calls.at(-1)),JSON.stringify(
      ['climate','set_temperature',{temperature:expected,entity_id:ids.climate}]));
    assert.equal(modeButton('Heat')['aria-pressed'],'false');
    await modeButton('Heat').listeners.click(); plus().listeners.click();
    widget._render(true); await advance(5000);
    assert.equal(calls.length,count,'Pending request cannot issue Heat or another target');
    attr.temperature=expected; attr.last_live_setpoint_message=new Date().toISOString();
    widget._render(); assert.equal(getCenter().animations,undefined);
    attr.vendor_mode='MANUAL'; states[ids.climate].state='heat'; widget._render();
    assert.equal(getCenter().animations,undefined,'Unpaired mode and target cannot confirm');
    attr.last_live_manual_target=new Date().toISOString(); widget._render();
    assert.equal(getCenter().animations,1); await advance(22000);
    assert.equal(calls.length,count); assert.equal(getWarning().hidden,true);
  }
  attr.vendor_mode='AUTOMATIC'; states[ids.climate].state='auto'; attr.temperature=14;
  widget._activate('climate');
  type('13'); blur(); await advance(3000); await modeButton('Heat').listeners.click();
  assert.equal(calls.length,count,'A draft at protection cannot fall back to resume');
  type('13.4'); blur(); await advance(3000); assert.equal(calls.length,count);
  await modeButton('Heat').listeners.click();
  assert.equal(calls.length,++count); assert.equal(calls.at(-1)[2].temperature,13.4);
  widget._activate('climate');
  minus().listeners.click(); attr.heating_protection_c=13.9; widget._render();
  await advance(3000); assert.equal(calls.length,count,'Recheck a changed protection bound');
  attr.heating_protection_c=13; widget._activate('climate');
  plus().listeners.click(); attr.has_heating_target=false; widget._render();
  await advance(3000); assert.equal(calls.length,count,'A partial report cancels a direct switch');
  attr.has_heating_target=true; widget._activate('climate');
  plus().listeners.click(); attr.temperature=15; widget._render();
  await advance(3000); assert.equal(calls.length,count,'Do not override a new schedule target');
  assert.equal(Number(getInput().value),15);
  attr.temperature=30; widget._activate('climate'); assert.equal(plus().disabled,true);
  attr.temperature=14;
  attr.heating_protection_c=null; widget._activate('climate');
  plus().listeners.click(); await advance(3000);
  assert.equal(calls.length,count,'An unknown floor needs explicit application');
  assert.equal(getApply().hidden,false);
  attr.heating_protection_c=7; attr.temperature=12.9; widget._activate('climate');
  plus().listeners.click(); await advance(2000); assert.equal(calls.length,++count);
  assert.equal(calls.at(-1)[2].temperature,13,'13 is usable on a different installation');
  attr.heating_protection_c=13; attr.temperature=13; hass.language='it';

  // The missing Manual target is actionable in the selected language.
  attr.vendor_mode='PROTECTION'; states[ids.climate].state='off'; widget._activate('climate');
  const missingTarget='No usable temperature has been reported outside protection mode. Set a temperature before switching to Heat.';
  hass.callService=async(...args)=>{calls.push(args);throw {code:'home_assistant_error',message:missingTarget};};
  await modeButton('Manuale').listeners.click(); assert.equal(calls.length,++count);
  assert.equal(calls.at(-1)[2].hvac_mode,'heat');
  let commandNotice=widget.shadowRoot.querySelector('.error');
  assert.equal(commandNotice.role,'alert');
  assert.equal(commandNotice.textContent,'Manca una temperatura valida per la modalità Manuale. Imposta la temperatura desiderata e premi «Passa a Manuale».');
  assert.equal(states[ids.climate].state,'off'); assert.equal(widget._busy,false);
  hass.language='en'; widget._render(true);
  assert.equal(widget.shadowRoot.querySelector('.error').textContent,'No valid temperature is available for Manual mode. Set the target temperature and press “Switch to Manual”.');
  hass.language='it'; widget._render(true);

  // HA service messages remain literal text, while unknown or empty errors use the fallback.
  const refusal='Command refused: <img src=x onerror=alert(1)> choose another target.';
  hass.callService=async(...args)=>{calls.push(args);throw {code:'home_assistant_error',message:refusal};};
  await modeButton('Manuale').listeners.click(); assert.equal(calls.length,++count);
  commandNotice=widget.shadowRoot.querySelector('.error');
  assert.equal(commandNotice.textContent,refusal); assert.equal(commandNotice.children.length,0,'Service text is never parsed as markup');
  for (const error of [{code:'unknown_error',message:'Internal details'}, {code:'home_assistant_error',message:'  '}]) {
    hass.callService=async(...args)=>{calls.push(args);throw error;};
    await modeButton('Manuale').listeners.click(); assert.equal(calls.length,++count);
    assert.equal(widget.shadowRoot.querySelector('.error').textContent,'Comando rifiutato o non riuscito. Controlla telemetria e opzioni dell’integrazione.');
  }

  // Explicit temperature application uses the same safe error detail and remains retryable.
  const validationRefusal='Validation error: '+refusal;
  hass.callService=async(...args)=>{calls.push(args);throw {code:'service_validation_error',message:validationRefusal};};
  type('17'); blur(); await advance(2500); assert.equal(calls.length,count);
  await getApply().listeners.click(); assert.equal(calls.length,++count);
  assert.equal(JSON.stringify(calls.at(-1)),JSON.stringify(['climate','set_temperature',{temperature:17,entity_id:ids.climate}]));
  assert.equal(getWarning()['aria-label'],validationRefusal); assert.equal(getWarning().title,validationRefusal);
  getWarning().listeners.click();
  const temperatureNotice=widget.shadowRoot.querySelector('.temperature-warning-text');
  assert.equal(temperatureNotice.textContent,validationRefusal); assert.equal(temperatureNotice.children.length,0);
  assert.equal(widget.shadowRoot.querySelector('.error'),undefined,'A new command clears the prior mode error');
  await advance(25000); assert.equal(calls.length,count,'Service refusal never schedules an automatic retry');
  hass.callService=originalService;
  await widget.shadowRoot.querySelector('.temperature-retry').listeners.click(); assert.equal(calls.length,++count);
  attr.vendor_mode='MANUAL'; states[ids.climate].state='heat'; attr.temperature=17;
  attr.last_live_manual_target=new Date(Date.parse(attr.last_live_manual_target)+60000).toISOString(); widget._render();
  assert.equal(getWarning().hidden,true); assert.equal(widget.shadowRoot.querySelector('.temperature-warning-text').textContent,'');
  hass.language='en'; widget._render(true);
  plus().listeners.click(); widget.disconnectedCallback(); await advance(3000);
  assert.equal(calls.length,count,'Disconnect cancels delayed send');
  assert.equal(timeouts.size,0,'No orphan setpoint timers');
  console.log('PASS thermostat dial, quiet debounced setpoint, explicit mode switches, live-only confirmation, errors, lifecycle cancellation, history/statistics and command gates');
}
function find(node,predicate) { if(predicate(node)) return node; for(const child of node?.children||[]) { const found=find(child,predicate); if(found) return found; } }
function textContent(node) { return String(node?.textContent||'')+(node?.children||[]).map(textContent).join(' '); }
main();
