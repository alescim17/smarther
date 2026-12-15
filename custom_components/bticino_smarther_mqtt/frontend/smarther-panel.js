/** Automatic Smarther sidebar panel. Local assets; no startup service calls. */
const SOURCE = "bticino_mqtt_legacy_bridge";
const INFO_COMMAND = "bticino_smarther_mqtt/panel_info";
const SETPOINT_DELAY_MS = 2000;
const SETPOINT_CONFIRM_MS = 20000;
const ENTITY_DOMAINS = {
  climate: "climate", program: "select", humidity: "sensor", heating: "sensor",
  active_program: "sensor", boost_end: "sensor", last_message: "sensor",
  boost_30: "button", boost_60: "button", boost_90: "button", cancel_boost: "button",
};
const TEXT = {
  en: {
    climate: "Climate", temperature: "Temperature", apply: "Apply", mode: "Mode",
    off: "Off", heat: "Heat", auto: "Auto", program: "Program", boost: "Boost",
    cancel: "Cancel", cancelLabel: "Cancel Boost and resume the schedule",
    humidity: "Humidity", heating: "Heating", idle: "Idle", unknown: "Unknown",
    unavailable: "Unavailable", readOnly: "Read-only", stale: "Stale telemetry",
    fresh: "Live telemetry", noLive: "Waiting for live telemetry", retained: "Retained snapshot only", notLive: "Telemetry not live", enabled: "Enabled", telemetry: "Telemetry",
    end: "Boost ends", noBoost: "No active Boost", ago: "min ago", pending: "Sending…",
    failed: "Command refused or failed. Check telemetry and integration options.",
    manualTemperatureRequired: "No valid temperature is available for Manual mode. Set the target temperature and press “Switch to Manual”.",
    switchManual: "Switch to Manual", temperatureFailed: "Temperature command failed.", temperatureTimeout: "Command sent; no matching live setpoint received in time.", temperatureConfirmed: "Target temperature confirmed by live telemetry.", dismiss: "Dismiss",
    invalid: "Check the selected value before applying.",
    loading: "Loading thermostats…", none: "No visible thermostats. Check availability, panel visibility and your entity permissions.",
    loadFailed: "Thermostats could not be loaded.", retry: "Retry", menu: "Open sidebar",
    current: "Current temperature", target: "Target", setpoint: "Target temperature", views: "Thermostat views", statistics: "Statistics", info: "Info", decrease: "Decrease target temperature", increase: "Increase target temperature",
    boostHelp: "Choose a duration, then start Boost.", startBoost: "Start Boost", controls: "Controls", lastLive: "Last live update", day: "Last 24 hours", week: "Last 7 days", today: "today", totalWeek: "7-day total", dailyAverage: "Daily average", daysWithData: "days with data", todayPartial: "Today in progress", averageLine: "Dashed line: average", recorded: "Recorded runtime · gaps are excluded", minimum: "Minimum", maximum: "Maximum", noSample: "No data", chartInspect: "Inspect recorded readings", loadingHistory: "Loading history…", noHistory: "History is unavailable.", emptyHistory: "No recorded data for this period.",
  },
  it: {
    climate: "Clima", temperature: "Temperatura", apply: "Applica", mode: "Modalità",
    off: "Off", heat: "Manuale", auto: "Auto", program: "Programma", boost: "Boost",
    cancel: "Annulla", cancelLabel: "Annulla Boost e riprendi il programma",
    humidity: "Umidità", heating: "Riscaldamento", idle: "Inattivo", unknown: "Sconosciuto",
    unavailable: "Non disponibile", readOnly: "Sola lettura", stale: "Telemetria obsoleta",
    fresh: "Telemetria live", noLive: "In attesa di telemetria live", retained: "Solo dati retained", notLive: "Telemetria non live", enabled: "Abilitati", telemetry: "Telemetria",
    end: "Fine Boost", noBoost: "Nessun Boost attivo", ago: "min fa", pending: "Invio…",
    failed: "Comando rifiutato o non riuscito. Controlla telemetria e opzioni dell’integrazione.",
    manualTemperatureRequired: "Manca una temperatura valida per la modalità Manuale. Imposta la temperatura desiderata e premi «Passa a Manuale».",
    switchManual: "Passa a Manuale", temperatureFailed: "Comando temperatura non riuscito.", temperatureTimeout: "Comando inviato; conferma live del setpoint non ricevuta in tempo.", temperatureConfirmed: "Temperatura desiderata confermata dalla telemetria live.", dismiss: "Chiudi",
    invalid: "Controlla il valore selezionato prima di applicarlo.",
    loading: "Caricamento termostati…", none: "Nessun termostato visibile. Controlla disponibilità, visibilità pannello e permessi sulle entità.",
    loadFailed: "Impossibile caricare i termostati.", retry: "Riprova", menu: "Apri barra laterale",
    current: "Temperatura attuale", target: "Imposta", setpoint: "Temperatura desiderata", views: "Viste termostato", statistics: "Statistiche", info: "Info", decrease: "Riduci temperatura desiderata", increase: "Aumenta temperatura desiderata",
    boostHelp: "Scegli la durata, poi avvia Boost.", startBoost: "Avvia Boost", controls: "Comandi", lastLive: "Ultimo aggiornamento live", day: "Ultime 24 ore", week: "Ultimi 7 giorni", today: "oggi", totalWeek: "Totale 7 giorni", dailyAverage: "Media giornaliera", daysWithData: "giorni con dati", todayPartial: "Oggi in corso", averageLine: "Linea tratteggiata: media", recorded: "Tempo registrato · dati mancanti esclusi", minimum: "Minima", maximum: "Massima", noSample: "Nessun dato", chartInspect: "Esplora le rilevazioni registrate", loadingHistory: "Caricamento storico…", noHistory: "Storico non disponibile.", emptyHistory: "Nessun dato registrato nel periodo.",
  },
};

function words(hass) {
  return TEXT[String(hass?.language || navigator.language || "en").startsWith("it") ? "it" : "en"];
}

function commandError(error, fallback) {
  if (!["home_assistant_error", "service_validation_error"].includes(error?.code)
    || typeof error?.message !== "string" || !error.message.trim()) return fallback;
  const message = error.message.trim();
  if (message === "No usable temperature has been reported outside protection mode. Set a temperature before switching to Heat.") return "manualTemperatureRequired";
  return { message };
}

function errorText(error, t) {
  return typeof error === "string" ? t[error] : error.message;
}

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function entityMap(input = {}) {
  const result = {};
  for (const [key, domain] of Object.entries(ENTITY_DOMAINS)) {
    const id = input[key];
    if (typeof id === "string" && new RegExp(`^${domain}\\.[a-z0-9_]+$`).test(id)) result[key] = id;
  }
  return result;
}

function usable(state) {
  return Boolean(state && !["unknown", "unavailable"].includes(state.state));
}

function controlAvailable(state) {
  // A ButtonEntity is "unknown" until its first press; that is not unavailability.
  // A SelectEntity may also have choices before its current option is known.
  return Boolean(state && state.state !== "unavailable");
}

function smartherState(hass, id) {
  const state = hass?.states?.[id];
  return state?.attributes?.source === SOURCE ? state : undefined;
}

function telemetry(state, now = Date.now()) {
  if (!usable(state)) return { key: "unavailable" };
  const attributes = state?.attributes || {};
  const stamp = Date.parse(attributes.last_live_message || "");
  const limit = Number(attributes.control_max_age_seconds);
  if (!Number.isFinite(stamp)) return { key: attributes.last_message_retained ? "retained" : "noLive" };
  const age = (now - stamp) / 1000;
  return {
    key: Number.isFinite(limit) && limit > 0 && age >= -60 && age <= limit ? "fresh" : "stale",
    minutes: Math.max(0, Math.floor(age / 60)),
  };
}

function gate(hass, id) {
  const state = smartherState(hass, id);
  if (!usable(state)) return "unavailable";
  if (state.attributes.controls_enabled !== true) return "readOnly";
  return "ready";
}

function sameDevice(hass, climateId, entityId) {
  if (climateId === entityId) return true;
  const climate = hass.entities?.[climateId];
  const other = hass.entities?.[entityId];
  return Boolean(climate?.device_id && other?.device_id === climate.device_id);
}

// The bridge reports an end time, not an original duration. Keep an explicit
// 0–90 minute scale rather than guessing a 30/60/90 minute starting duration.
function boostCountdown(hass, ids, now = Date.now()) {
  const state = smartherState(hass, ids.climate), endState = hass.states[ids.boost_end];
  if (telemetry(state, now).key !== "fresh" || state.attributes.vendor_mode !== "BOOST"
    || !usable(endState) || !sameDevice(hass, ids.climate, ids.boost_end)) return null;
  const end = Date.parse(endState.state);
  if (!Number.isFinite(end)) return null;
  const minutes = Math.max(0, (end - now) / 60000);
  return { minutes, percent: Math.min(100, minutes / 90 * 100) };
}

function displayState(hass, id, unknown) {
  const state = hass.states?.[id];
  if (!usable(state)) return unknown;
  return hass.formatEntityState ? hass.formatEntityState(state) : `${state.state}${state.attributes.unit_of_measurement ? ` ${state.attributes.unit_of_measurement}` : ""}`;
}

function localDate(hass, value) {
  const date = new Date(value);
  if (!value || !Number.isFinite(date.getTime())) return words(hass).unknown;
  return new Intl.DateTimeFormat(hass.language || "en", {
    dateStyle: "short", timeStyle: "short", timeZone: hass.config?.time_zone,
  }).format(date);
}

const ICONS = {
  climate: "M8 3h8v4H8z M6 7h12v14H6z M10 11h4 M10 15h4",
  temperature: "M9 14V5a3 3 0 0 1 6 0v9a5 5 0 1 1-6 0 M12 8v10",
  humidity: "M12 2C9 7 5 10 5 15a7 7 0 0 0 14 0c0-5-4-8-7-13 M8 16a4 4 0 0 0 4 4",
  boost: "M13 2c2 6-3 6-1 10 1-2 3-3 4-5 5 6 4 14-4 15C3 21 3 14 7 9c-1 6 3 5 3 2 0-4 3-5 3-9",
  program: "M4 5h16v16H4z M8 2v6 M16 2v6 M4 10h16 M8 14h3 M8 17h7",
  statistics: "M4 21V11h4v10 M10 21V4h4v17 M16 21V8h4v13",
  info: "M12 8v.1 M12 11v6 M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0",
  plus: "M12 5v14 M5 12h14", minus: "M5 12h14", check: "M5 12l4 4L19 6", warning: "M12 3 2 21h20L12 3z M12 9v5 M12 17v.1",
};
function svgNode(tag, attributes = {}, text) {
  const node = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, String(value));
  if (text !== undefined) node.textContent = text;
  return node;
}
function icon(name) {
  const svg = svgNode("svg", { viewBox: "0 0 24 24", "aria-hidden": "true", class: "icon" });
  svg.append(svgNode("path", { d: ICONS[name] || ICONS.climate, fill: "none", stroke: "currentColor", "stroke-width": 1.6, "stroke-linecap": "round", "stroke-linejoin": "round" }));
  return svg;
}
function number(value) {
  return ["number", "string"].includes(typeof value) && String(value).trim() !== "" && Number.isFinite(Number(value)) ? Number(value) : null;
}
function sameTemperature(a, b) {
  const x = number(a), y = number(b);
  return x !== null && y !== null && Math.abs(x - y) < 1e-6;
}
// Keep the panel's Manual adjustment above an observed protection target.
// The HA climate entity supplies the display unit, grid and installation limits.
function manualMinimum(attr) {
  const min = number(attr.min_temp), step = number(attr.target_temp_step) || 0.1;
  const protection = number(attr.heating_protection_c);
  if (min === null || protection === null || step <= 0) return min;
  const floor = attr.temperature_unit === "°F" ? protection * 1.8 + 32 : protection;
  if (floor < min) return min;
  return Math.round((min + (Math.floor((floor - min) / step + 1e-6) + 1) * step) * 1000) / 1000;
}
function changedTemperature(value, attr) {
  const target = number(value), reported = number(attr.temperature), min = manualMinimum(attr), max = number(attr.max_temp);
  const step = number(attr.target_temp_step) || 0.1;
  if (target === null || reported === null || min === null || max === null || step <= 0
    || target < min || target > max || sameTemperature(target, reported)) return null;
  const steps = (target - min) / step;
  return Math.abs(steps - Math.round(steps)) < 1e-6 ? target : null;
}
function isManual(state) {
  return state?.state === "heat" && state.attributes?.vendor_mode === "MANUAL";
}
function canAdjustDirectly(state) {
  const attr = state?.attributes || {};
  return isManual(state) || (attr.has_heating_target === true
    && number(attr.heating_protection_c) !== null
    && ((state.state === "auto" && attr.vendor_mode === "AUTOMATIC")
      || (state.state === "off" && attr.vendor_mode === "PROTECTION")));
}
function hasNewSetpoint(state, request) {
  const attr = state?.attributes || {};
  const observed = Date.parse(attr.last_live_manual_target || "");
  const before = Date.parse(request.before || "");
  return isManual(state) && Number.isFinite(observed)
    && (!Number.isFinite(before) || observed > before)
    && sameTemperature(attr.temperature, request.value);
}
function historyRows(rows = []) {
  return rows.map((row) => ({
    time: typeof row.lu === "number" ? row.lu * 1000 : Date.parse(row.last_updated || row.last_changed),
    state: row.s ?? row.state, attributes: row.a || row.attributes || {},
  })).filter((row) => Number.isFinite(row.time)).sort((a, b) => a.time - b.time);
}
function historyChartPoints(rows, start, end, humidity) {
  const points = [];
  for (const row of historyRows(rows)) {
    if (row.time > end) break;
    let value = ["unknown", "unavailable"].includes(row.state) ? null : number(humidity ? row.state : row.attributes.current_temperature);
    if (humidity && value !== null && (value < 0 || value > 100)) value = null;
    // Keep the last carry-in state at the left edge, but retain the
    // actual recorded timestamp for inspection. Never create measurements.
    const point = { time: Math.max(start, row.time), recordedAt: row.time, value };
    if (points.at(-1)?.time === point.time) points[points.length - 1] = point;
    else points.push(point);
  }
  return points;
}
function historyScale(min, max, humidity) {
  const span = Math.max(max - min, humidity ? 4 : 1);
  const middle = (min + max) / 2;
  const lower = humidity ? Math.max(0, middle - span * .62) : middle - span * .62;
  const upper = humidity ? Math.min(100, middle + span * .62) : middle + span * .62;
  const rawStep = (upper - lower) / 3;
  const magnitude = 10 ** Math.floor(Math.log10(rawStep));
  const step = ([1, 2, 2.5, 5, 10].find(value => value * magnitude >= rawStep) || 10) * magnitude;
  const low = humidity ? Math.max(0, Math.floor(lower / step) * step) : Math.floor(lower / step) * step;
  const high = humidity ? Math.min(100, Math.ceil(upper / step) * step) : Math.ceil(upper / step) * step;
  const ticks = [];
  for (let i = Math.ceil(low / step - 1e-8); i <= Math.floor(high / step + 1e-8); i++) {
    // Math.ceil near zero can return -0; numeric axes must display plain 0.
    ticks.push(Math.round(i * step * 1e6) / 1e6 || 0);
  }
  return { low, high, ticks };
}
function nearestHistoryIndex(points, time) {
  if (time >= points.at(-1).time) return points.length - 1;
  let lo = 0, hi = points.length - 1;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (points[mid].time < time) lo = mid + 1; else hi = mid;
  }
  if (lo === 0 || points[lo].time === time) return lo;
  // A reported gap stays a gap until the next known reading.
  if (points[lo - 1].value === null) return lo - 1;
  return time - points[lo - 1].time <= points[lo].time - time ? lo - 1 : lo;
}
function dayKey(time, zone) {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(time);
  return ["year", "month", "day"].map((part) => parts.find((p) => p.type === part).value).join("-");
}
// Seven local calendar dates, including today. A fixed 168-hour lookback
// can omit the first hour of the oldest day after a fall-back transition.
function statisticsStart(end, zone) {
  const oldest = new Date(dayKey(end, zone) + "T12:00:00Z");
  oldest.setUTCDate(oldest.getUTCDate() - 6);
  const key = oldest.toISOString().slice(0, 10);
  let low = end - 8 * 86400000, high = end;
  while (high - low > 1) {
    const middle = Math.floor((low + high) / 2);
    if (dayKey(middle, zone) < key) low = middle; else high = middle;
  }
  return high;
}
function recordedHeating(rows, end, zone = "UTC") {
  const today = dayKey(end, zone);
  const days = Array.from({ length: 7 }, (_, index) => {
    const date = new Date(today + "T12:00:00Z");
    date.setUTCDate(date.getUTCDate() - 6 + index);
    return { day: date.toISOString().slice(0, 10), heating: 0, known: 0 };
  });
  const samples = historyRows(rows);
  for (let i = 0; i < samples.length; i++) {
    const sample = samples[i];
    const live = Date.parse(sample.attributes.last_live_message || "");
    const limit = number(sample.attributes.control_max_age_seconds);
    const action = sample.attributes.hvac_action;
    if (["unknown", "unavailable"].includes(sample.state) || !["heating", "idle", "off"].includes(action)
      || !Number.isFinite(live) || !limit || limit <= 0) continue;
    let start = Math.max(sample.time, live);
    const stop = Math.min(samples[i + 1]?.time ?? end, end, live + limit * 1000);
    while (start < stop) {
      const key = dayKey(start, zone);
      let boundary = stop;
      if (dayKey(stop - 1, zone) !== key) {
        let low = start, high = stop;
        while (high - low > 1) {
          const middle = Math.floor((low + high) / 2);
          if (dayKey(middle, zone) === key) low = middle; else high = middle;
        }
        boundary = high;
      }
      const day = days.find((item) => item.day === key);
      if (day) {
        day.known += boundary - start;
        if (action === "heating") day.heating += boundary - start;
      }
      start = boundary;
    }
  }
  return days;
}

function heatingSummary(days) {
  const known = days.filter(day => day.known > 0);
  const total = known.reduce((sum, day) => sum + day.heating, 0);
  return { count: known.length, total, average: known.length ? total / known.length : null };
}
function formatRuntime(milliseconds) {
  const minutes = Math.round(milliseconds / 60000);
  return minutes >= 60 ? `${Math.floor(minutes / 60)} h ${minutes % 60} min` : `${minutes} min`;
}
// Compact, unambiguous labels fit the seven narrow chart columns.
function formatBarRuntime(milliseconds) {
  const minutes = Math.round(milliseconds / 60000);
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60), remainder = minutes % 60;
  return remainder ? `${hours}h${String(remainder).padStart(2, "0")}m` : `${hours}h`;
}

const FACE_STYLE = `
  :host { display:block; min-width:0; color:var(--primary-text-color,#242a30); font-family:var(--ha-font-family,Roboto,sans-serif); }
  * { box-sizing:border-box; }
  .shell { background:var(--card-background-color,#fff); border:1px solid var(--divider-color,#e6e8eb); border-radius:20px; box-shadow:0 4px 18px #00000007; overflow:hidden; --accent:#ee943d; }
  .head { display:flex; align-items:center; gap:12px; padding:19px 22px 0; }
  .brand { width:25px; height:25px; color:var(--accent); }
  h2 { font-size:16px; font-weight:600; margin:0; overflow-wrap:anywhere; letter-spacing:.1px; flex:1; }
  .mode-label { font-size:10px; letter-spacing:1px; text-transform:uppercase; color:var(--secondary-text-color,#7a8189); }
  .body { display:grid; grid-template-columns:minmax(0,1fr) 6px 92px; min-height:326px; padding:14px 12px 10px 20px; gap:12px; }
  .view { min-width:0; display:flex; flex-direction:column; justify-content:center; align-items:center; padding:0 4px 5px; }
  .dial { width:100%; max-width:300px; position:relative; aspect-ratio:260/230; }
  .dial svg { display:block; width:100%; height:100%; }
  .dial-face { position:absolute; inset:0; display:flex; align-items:center; flex-direction:column; justify-content:center; padding-top:10px; pointer-events:none; }
  .eyebrow { text-transform:uppercase; font-size:10px; letter-spacing:1.3px; color:var(--secondary-text-color,#8a9097); }
  .temperature { display:flex; align-items:flex-start; font-size:64px; font-weight:300; line-height:1.12; letter-spacing:-3px; margin:8px 0 4px; font-variant-numeric:tabular-nums; }
  .temperature small { font-size:23px; letter-spacing:0; padding:9px 0 0 5px; }
  .activity { display:flex; align-items:center; gap:5px; color:var(--accent); font-size:11px; }
  .activity .icon { width:14px; height:14px; }
  .target { display:flex; align-items:center; justify-content:center; gap:10px; margin-top:-24px; position:relative; }
  button,input,select { font:inherit; color:inherit; }
  button { cursor:pointer; border:0; background:none; }
  button:disabled { opacity:.38; cursor:default; }
  button:focus-visible,input:focus-visible,select:focus-visible { outline:2px solid var(--accent); outline-offset:2px; }
  .round { display:grid; place-items:center; width:36px; height:36px; border:1px solid var(--divider-color,#e4e7eb); border-radius:50%; background:var(--card-background-color,#fff); }
  .round .icon { width:15px; height:15px; }
  .target-value { text-align:center; position:relative; border-radius:8px; }
  .target-value[data-pending] { opacity:.76; }
  .target-value[data-confirmed] { background:rgba(95,164,108,.18); box-shadow:0 0 0 3px rgba(95,164,108,.12); }
  .temperature-warning { display:inline-grid; place-items:center; vertical-align:middle; width:24px; height:24px; padding:3px; margin:-8px 0 -7px 2px; color:var(--error-color,#c54d4d); }
  .temperature-warning .icon { width:16px; height:16px; }
  .temperature-detail { width:100%; margin-top:6px; padding:8px; border:1px solid var(--divider-color,#e4e7eb); border-radius:9px; font-size:11px; text-align:center; color:var(--secondary-text-color,#777); }
  .temperature-detail button { color:var(--primary-color,#3478c5); padding:7px; }
  .temperature-a11y { position:absolute; width:1px; height:1px; padding:0; margin:-1px; overflow:hidden; clip:rect(0,0,0,0); white-space:nowrap; border:0; }
  .target-value label { display:block; font-size:9px; letter-spacing:1px; text-transform:uppercase; color:var(--secondary-text-color,#8a9097); margin-bottom:2px; }
  .target-value input { width:65px; padding:0; border:0; text-align:center; background:transparent; font-size:20px; font-weight:500; appearance:textfield; }
  input::-webkit-inner-spin-button,input::-webkit-outer-spin-button { -webkit-appearance:none; margin:0; }
  .target-value span { font-size:12px; }
  .apply { margin-top:9px; min-height:32px; border-radius:16px; padding:5px 18px; font-size:11px; background:var(--accent); color:#fff; }
  .apply:disabled { opacity:.4; }
  .temperature-apply[hidden],.temperature-warning[hidden],.temperature-detail[hidden],.temperature-retry[hidden] { display:none; }
  .modes { display:flex; flex-wrap:wrap; gap:5px; margin-top:10px; justify-content:center; }
  .modes button { border-radius:16px; padding:7px 11px; font-size:10px; color:var(--secondary-text-color,#737b83); }
  .modes button[aria-pressed=true] { background:#ee943d18; color:#bc6b20; font-weight:600; }
  .boost-track { border-radius:4px; background:var(--divider-color,#f0f1f3); margin:12px 0; position:relative; overflow:hidden; }
  .boost-fill { position:absolute; bottom:0; left:0; width:100%; background:#e53935; border-radius:4px; }
  .rail { display:flex; flex-direction:column; justify-content:space-evenly; border-left:1px solid var(--divider-color,#f0f1f3); padding-left:8px; }
  .rail button { display:flex; flex-direction:column; justify-content:center; align-items:center; gap:4px; min-height:48px; border-radius:11px; padding:6px 2px; color:var(--secondary-text-color,#8a919b); position:relative; }
  .rail button .icon { width:22px; height:22px; }
  .rail button span { font-size:9px; line-height:1.1; }
  .rail button[aria-pressed=true] { background:var(--secondary-background-color,#f7f8fa); color:var(--accent); }
  .rail button[data-view=humidity] { --tab:#75aeca; }
  .rail button[data-view=temperature] { --tab:#ee943d; }
  .rail button[data-view=statistics] { --tab:#87ad88; }
  .rail button[data-view=program] { --tab:#8c91b1; }
  .rail button .icon { color:var(--tab,currentColor); }
  .rail .badge { position:absolute; top:1px; right:8px; padding:2px 4px; background:#e57953; color:white; font-size:8px; border-radius:6px; }
  .footer { display:flex; flex-wrap:wrap; justify-content:space-between; gap:9px; padding:12px 20px; border-top:1px solid var(--divider-color,#f0f1f3); font-size:10px; color:var(--secondary-text-color,#7d858e); }
  .metric,.live { display:flex; align-items:center; gap:5px; }
  .metric .icon { width:14px; height:14px; color:#7daec3; }
  .dot { width:5px; height:5px; border-radius:50%; background:#cba060; flex-shrink:0; }
  .dot.fresh { background:#8bad83; }
  .blocked { color:var(--secondary-text-color,#8a9097); font-size:11px; text-align:center; margin:10px 0 0; }
  .view-title { width:100%; display:flex; align-items:center; justify-content:space-between; gap:8px; margin:8px 0 12px; }
  h3 { margin:0; font-weight:500; font-size:14px; }
  .period { font-size:9px; color:var(--secondary-text-color,#8a9097); }
  .chart { width:100%; min-height:140px; }
  .chart svg { width:100%; height:auto; display:block; }
  .history-chart { touch-action:pan-y; cursor:crosshair; }
  .history-chart:focus-visible { outline:2px solid var(--primary-color,#3478c5); outline-offset:2px; border-radius:4px; }
  .history-readout { font-size:11px; font-variant-numeric:tabular-nums; white-space:nowrap; }
  .history-readout[data-selected] { color:var(--primary-text-color,#333); font-weight:600; }
  .history-summary { align-items:flex-start; }
  .history-summary .history-extreme { padding:2px 0; min-width:0; text-align:left; font-size:10px; color:var(--secondary-text-color,#8a9097); }
  .history-summary .history-extreme:last-child { text-align:right; }
  .history-extreme small { display:block; font-size:10px; margin-top:3px; font-variant-numeric:tabular-nums; }
  .summary { width:100%; display:flex; justify-content:space-between; gap:8px; margin-top:12px; }
  .summary div { font-size:10px; color:var(--secondary-text-color,#8a9097); }
  .summary strong { display:block; color:var(--primary-text-color,#333); font-size:15px; font-weight:500; margin-top:4px; }
  .heating-summary { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); text-align:center; }
  .heating-summary strong { overflow-wrap:anywhere; font-variant-numeric:tabular-nums; }
  .empty { font-size:11px; color:var(--secondary-text-color,#8a9097); text-align:center; padding:28px 8px; line-height:1.6; }
  .big { font-size:42px; font-weight:300; letter-spacing:-1px; margin:10px 0 4px; }
  .big small { font-size:15px; letter-spacing:0; color:var(--secondary-text-color,#8a9097); }
  .options { display:flex; flex-wrap:wrap; gap:8px; justify-content:center; margin:20px 0 10px; }
  .options button { border:1px solid var(--divider-color,#e5e7eb); border-radius:12px; padding:12px 15px; font-size:13px; }
  .options button[aria-pressed=true] { border-color:var(--accent); color:#c17a35; background:#ee943d10; }
  select { width:100%; max-width:240px; padding:12px; border-radius:10px; border:1px solid var(--divider-color,#e4e7eb); background:var(--card-background-color,#fff); margin:20px 0 10px; }
  .secondary { min-height:36px; margin-top:8px; font-size:11px; color:var(--secondary-text-color,#8a9097); }
  dl { width:100%; font-size:11px; line-height:1.6; margin:15px 0; }
  dt { color:var(--secondary-text-color,#8a9097); margin-top:10px; } dd { margin:2px 0 0; overflow-wrap:anywhere; }
  .error { color:var(--error-color,#c54d4d); padding:10px; font-size:11px; line-height:1.5; }
  @media(max-width:430px) { .head { padding:16px 16px 0; } .body { grid-template-columns:minmax(0,1fr) 5px 66px; gap:8px; padding:9px 8px 7px 12px; min-height:318px; } .rail { padding-left:4px; } .rail button span { font-size:8px; } .rail button .icon { width:20px; height:20px; } .temperature { font-size:49px; } .temperature small { font-size:17px; padding-top:7px; } .target { gap:7px; margin-top:-12px; } .target-value input { font-size:18px; width:55px; } .round { width:30px; height:30px; } .modes button { padding:7px 8px; } .footer { padding:11px 14px; gap:6px; } .view-title { flex-direction:column; align-items:flex-start; } .summary strong { font-size:13px; } }
`;

class SmartherThermostat extends HTMLElement {
  constructor() {
    super(); this.attachShadow({ mode: "open" }); this._view = "climate"; this._boostMinutes = 30; this._history = {}; this._historyLoading = new Set();
  }
  setConfig(config) {
    this._resetTemperature();
    this._clearHistoryInspection();
    this._pendingMode = undefined;
    this._device = config.device;
    this._ids = entityMap(config.device.entities);
    this._signature = undefined;
    this._render();
  }
  set hass(hass) { this._hass = hass; this._render(); }
  connectedCallback() {
    this._timer = window.setInterval(() => { this._render(); if (["temperature", "humidity", "statistics"].includes(this._view)) this._loadHistory(); }, 15000);
    this._visibilityListener = () => {
      if (document.hidden) { this._resetTemperature(); this._clearHistoryInspection(); }
      this._render(true);
    };
    document.addEventListener("visibilitychange", this._visibilityListener);
    this._historyOutsideListener = event => {
      if (!this._historyInspecting) return;
      const path = event.composedPath();
      if (!path.includes(this._historyChartNode) && !path.includes(this._historySummaryNode)) this._clearHistoryInspection();
    };
    document.addEventListener("pointerdown", this._historyOutsideListener);
    this._render();
  }
  disconnectedCallback() {
    window.clearInterval(this._timer);
    if (this._visibilityListener) document.removeEventListener("visibilitychange", this._visibilityListener);
    if (this._historyOutsideListener) document.removeEventListener("pointerdown", this._historyOutsideListener);
    this._visibilityListener = undefined;
    this._historyOutsideListener = undefined;
    this._clearHistoryInspection();
    this._resetTemperature();
  }
  _button(text, action, className = "") {
    const button = element("button", text, className); button.type = "button";
    button.addEventListener("click", action); return button;
  }
  _activate(view) { this._clearHistoryInspection(); this._resetTemperature(); this._view = view; this._error = undefined; this._render(true); if (["temperature", "humidity", "statistics"].includes(view)) this._loadHistory(); }
  _clearHistoryInspection() {
    this._historyClearSelection?.();
    this._historyInspecting = false;
  }
  _cancelTemperatureTimer() {
    if (this._temperatureTimer !== undefined) window.clearTimeout(this._temperatureTimer);
    this._temperatureTimer = undefined;
  }
  _cancelConfirmationTimer() {
    if (this._confirmationTimer !== undefined) window.clearTimeout(this._confirmationTimer);
    this._confirmationTimer = undefined;
  }
  _clearTemperatureHighlight() {
    if (this._highlightTimer !== undefined) window.clearTimeout(this._highlightTimer);
    this._highlightTimer = undefined;
    this._highlightAnimation?.cancel();
    this._highlightAnimation = undefined;
    this._highlightPending = false;
    this.shadowRoot?.querySelector(".target-value")?.removeAttribute("data-confirmed");
  }
  _resetTemperature() {
    this._cancelTemperatureTimer();
    this._cancelConfirmationTimer();
    this._clearTemperatureHighlight();
    this._draft = undefined;
    this._draftMode = undefined;
    this._temperatureRequest = undefined;
    this._temperatureWarning = undefined;
    this._temperatureDetail = false;
  }
  _editTemperature(value, schedule = false) {
    if (this._busy || this._temperatureRequest || this._view !== "climate"
      || gate(this._hass, this._ids.climate) !== "ready" || document.hidden) return;
    this._cancelTemperatureTimer();
    this._clearTemperatureHighlight();
    this._temperatureWarning = undefined;
    this._temperatureDetail = false;
    this._draft = value;
    this._draftMode = smartherState(this._hass, this._ids.climate)?.attributes.vendor_mode;
    if (schedule) this._scheduleTemperature("adjust");
  }
  _scheduleTemperature(source = "manual") {
    this._cancelTemperatureTimer();
    const state = smartherState(this._hass, this._ids.climate), attr = state?.attributes || {};
    if (this._busy || this._temperatureRequest || this._view !== "climate" || !this.isConnected || document.hidden
      || gate(this._hass, this._ids.climate) !== "ready"
      || !(source === "adjust" ? canAdjustDirectly(state) : isManual(state))
      || this._draftMode !== attr.vendor_mode || changedTemperature(this._draft, attr) === null) return;
    const initial = attr.temperature;
    this._temperatureTimer = window.setTimeout(() => {
      this._temperatureTimer = undefined;
      const current = smartherState(this._hass, this._ids.climate);
      if (!sameTemperature(current?.attributes.temperature, initial)) {
        this._resetTemperature();
        this._render(true);
        return;
      }
      return this._submitTemperature(source);
    }, SETPOINT_DELAY_MS);
  }
  _submitTemperature(source = "explicit") {
    this._cancelTemperatureTimer();
    const state = smartherState(this._hass, this._ids.climate), attr = state?.attributes || {};
    const next = changedTemperature(this._draft, attr);
    if (!this.isConnected || document.hidden || this._view !== "climate" || this._busy || this._temperatureRequest
      || gate(this._hass, this._ids.climate) !== "ready" || next === null
      || this._draftMode !== attr.vendor_mode || (source === "manual" && !isManual(state))
      || (source === "adjust" && !canAdjustDirectly(state))) return;
    return this._command("climate", "set_temperature", this._ids.climate, { temperature: next });
  }
  _reconcileTemperature(state, status) {
    if (status !== "ready" || this._view !== "climate" || document.hidden) {
      this._resetTemperature();
      return;
    }
    const attr = state?.attributes || {}, request = this._temperatureRequest;
    if (attr.vendor_mode !== this._pendingMode?.from) this._pendingMode = undefined;
    if (request) {
      // A different reported mode cancels an automatic adjustment; an
      // explicit switch can legitimately transition from its old mode to Manual.
      if (attr.vendor_mode !== request.mode && !isManual(state)) { this._resetTemperature(); return; }
      if (request.sent && hasNewSetpoint(state, request)) {
        this._resetTemperature();
        this._highlightPending = true;
      }
      return;
    }
    if (this._draft !== undefined && this._draftMode !== attr.vendor_mode) { this._resetTemperature(); return; }
    if (sameTemperature(this._draft, attr.temperature)) {
      this._cancelTemperatureTimer();
      this._draft = undefined;
      this._draftMode = undefined;
    }
  }
  _showTemperatureHighlight(center, announcement) {
    if (!this._highlightPending) return;
    this._highlightPending = false;
    announcement.textContent = words(this._hass).temperatureConfirmed;
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches || typeof center.animate !== "function") {
      // No animation with reduced motion, only a brief stationary highlight.
      center.setAttribute("data-confirmed", "");
      this._highlightTimer = window.setTimeout(() => { center.removeAttribute("data-confirmed"); this._highlightTimer = undefined; }, 1000);
    } else {
      this._highlightAnimation = center.animate([
        { backgroundColor: "rgba(95,164,108,.20)", boxShadow: "0 0 0 3px rgba(95,164,108,.14)" },
        { backgroundColor: "transparent", boxShadow: "0 0 0 3px transparent" },
      ], { duration: 1000, easing: "ease-out" });
    }
  }
  _updateBoostTrack(track, countdown) {
    if (!track) return;
    const t = words(this._hass), label = this._hass.language?.startsWith("it") ? "Boost · minuti residui · scala 0–90 min" : "Boost · remaining minutes · scale 0–90 min";
    const empty = smartherState(this._hass, this._ids.climate)?.attributes.vendor_mode === "BOOST" ? t.unknown : t.noBoost;
    track.setAttribute("role", "progressbar");
    track.setAttribute("aria-label", label);
    track.setAttribute("title", countdown ? `${label}: ${Math.ceil(countdown.minutes)}` : empty);
    track.setAttribute("aria-valuemin", "0"); track.setAttribute("aria-valuemax", "90");
    track.setAttribute("aria-valuetext", countdown ? `${Math.ceil(countdown.minutes)} min` : empty);
    track.setAttribute("aria-valuenow", String(Math.min(90, countdown?.minutes || 0)));
    const fill = element("div", undefined, "boost-fill");
    fill.setAttribute("style", `height:${countdown?.percent || 0}%`);
    track.replaceChildren(fill);
  }
  _render(force = false) {
    if (!this._hass || !this._ids || !this.isConnected) return;
    const state = smartherState(this._hass, this._ids.climate);
    const status = gate(this._hass, this._ids.climate);
    const countdown = boostCountdown(this._hass, this._ids);
    // Update the countdown even while a focused field preserves its draft.
    this._updateBoostTrack(this.shadowRoot.querySelector(".boost-track"), countdown);
    this._reconcileTemperature(state, status);
    // Keep the same SVG and its pointer capture/focus while inspecting.
    // The existing history refresh/cache continues; redraw after dismissal.
    if (!force && this._historyInspecting && ["temperature", "humidity"].includes(this._view)) return;
    if (force) this._clearHistoryInspection();
    const signature = JSON.stringify([this._hass.language, this._view, this._draft, this._boostMinutes, this._busy, this._error,
      this._temperatureRequest, this._temperatureWarning, this._temperatureDetail,
      this._historyVersion, status, Math.floor(Date.now() / 15000), ...Object.values(this._ids).map(id => this._hass.states[id])]);
    if (!force && (signature === this._signature || (status === "ready" && !this._busy
      && ["INPUT", "SELECT"].includes(this.shadowRoot.activeElement?.tagName)))) {
      if (this._view === "climate") this._syncTemperatureUI();
      return;
    }
    this._signature = signature;
    this._historyClearSelection = undefined;
    this._historyChartNode = undefined;
    this._historySummaryNode = undefined;
    const t = words(this._hass), shell = element("article", undefined, "shell");
    const head = element("div", undefined, "head"), brand = icon("climate"); brand.classList.add("brand");
    head.append(brand, element("h2", this._device.title), element("span", t[state?.state] || t.unavailable, "mode-label"));
    const body = element("div", undefined, "body"), view = element("div", undefined, "view");
    const track = element("div", undefined, "boost-track"); this._updateBoostTrack(track, countdown);
    const rail = element("nav", undefined, "rail"); rail.setAttribute("aria-label", t.views);
    for (const name of ["climate", "temperature", "humidity", "program", "boost", "statistics", "info"]) {
      // Climate is the return action on the active chart's shortcut, matching
      // the original card without an extra permanent toolbar row.
      if (name === "climate") continue;
      const selected = this._view === name;
      const button = this._button(undefined, () => this._activate(selected ? "climate" : name));
      button.dataset.view = name; button.setAttribute("aria-pressed", String(selected));
      button.setAttribute("aria-label", selected ? `${t.climate}: ${t[name]}` : t[name]);
      button.append(icon(selected ? "climate" : name), element("span", selected ? t.climate : t[name]));
      if (name === "boost" && countdown) {
        button.append(element("span", String(Math.ceil(countdown.minutes)), "badge"));
      }
      rail.append(button);
    }
    const panelId = `view-${this._device.entry_id.replace(/[^a-z0-9]/gi, "")}`;
    view.id = panelId; view.setAttribute("role", "region"); view.setAttribute("aria-label", t[this._view]);
    for (const button of rail.children) button.setAttribute("aria-controls", panelId);
    if (this._view === "climate") this._dial(view, state, status);
    else if (this._view === "boost") this._boost(view, state, status);
    else if (this._view === "program") this._program(view, status);
    else if (this._view === "info") this._info(view, state, status);
    else this._chart(view);
    if (this._error) { const error = element("div", errorText(this._error, t), "error"); error.setAttribute("role", "alert"); view.append(error); }
    body.append(view, track, rail);
    const footer = element("div", undefined, "footer"), humidity = element("span", undefined, "metric");
    humidity.append(icon("humidity"), document.createTextNode(this._sensor("humidity")));
    const live = telemetry(state), notice = element("span", undefined, "live");
    notice.append(element("span", undefined, `dot${live.key === "fresh" ? " fresh" : ""}`), document.createTextNode(
      `${status === "readOnly" ? t.readOnly : live.key === "retained" ? t.notLive : t[live.key]}${live.minutes !== undefined ? ` · ${live.minutes} ${t.ago}` : ""}`));
    footer.append(humidity, notice); shell.append(head, body, footer);
    this._rendering = true;
    try { this.shadowRoot.replaceChildren(element("style", FACE_STYLE), shell); }
    finally { this._rendering = false; }
    if (this._view === "climate") this._syncTemperatureUI();
  }
  _syncTemperatureUI() {
    const root = this.shadowRoot, input = root.querySelector("input"), apply = root.querySelector(".temperature-apply");
    if (!input || !apply) return;
    const state = smartherState(this._hass, this._ids.climate), attr = state?.attributes || {};
    const ready = gate(this._hass, this._ids.climate) === "ready";
    const locked = !ready || this._busy || Boolean(this._temperatureRequest);
    const center = root.querySelector(".target-value"), warning = root.querySelector(".temperature-warning");
    const detail = root.querySelector(".temperature-detail"), retry = root.querySelector(".temperature-retry");
    const announcement = root.querySelector(".temperature-a11y"), t = words(this._hass);
    if (!this._temperatureRequest && sameTemperature(this._draft, attr.temperature)) {
      this._cancelTemperatureTimer();
      this._draft = undefined;
      this._draftMode = undefined;
    }
    if (this._draft === undefined && number(input.value) !== number(attr.temperature)) input.value = number(attr.temperature) ?? "";
    const min = manualMinimum(attr), max = number(attr.max_temp);
    input.min = min ?? ""; input.max = max ?? ""; input.step = attr.target_temp_step || 0.1;
    input.disabled = locked;
    const value = number(input.value);
    const blocked = locked || value === null || min === null || max === null || min > max;
    const revert = this._draft !== undefined && value === min && number(attr.temperature) !== null
      && number(attr.temperature) < min;
    root.querySelector(".temperature-minus").disabled = blocked || (value <= min && !revert);
    root.querySelector(".temperature-plus").disabled = blocked || value >= max;
    const changed = ready && changedTemperature(this._draft, attr) !== null && this._draftMode === attr.vendor_mode;
    apply.hidden = locked || !changed || isManual(state) || Boolean(this._temperatureWarning);
    apply.disabled = apply.hidden;
    if (this._temperatureRequest) center.setAttribute("data-pending", "");
    else center.removeAttribute("data-pending");
    warning.hidden = !this._temperatureWarning;
    warning.disabled = !ready || this._busy;
    warning.setAttribute("aria-expanded", String(Boolean(this._temperatureWarning && this._temperatureDetail)));
    const message = this._temperatureWarning ? errorText(this._temperatureWarning, t) : "";
    warning.setAttribute("aria-label", message || t.failed);
    warning.setAttribute("title", message);
    root.querySelector(".temperature-warning-text").textContent = message;
    detail.hidden = !this._temperatureWarning || !this._temperatureDetail;
    retry.hidden = !changed;
    retry.disabled = locked || !changed;
    retry.textContent = isManual(state) ? t.retry : t.switchManual;
    if (message && announcement.textContent !== message) announcement.textContent = message;
    else if (!message && !this._highlightPending && announcement.textContent !== t.temperatureConfirmed) announcement.textContent = "";
    this._showTemperatureHighlight(center, announcement);
  }
  _sensor(key) { return sameDevice(this._hass, this._ids.climate, this._ids[key]) ? displayState(this._hass, this._ids[key], words(this._hass).unknown) : words(this._hass).unknown; }
  _format(value, digits = 1) { return number(value) === null ? "—" : new Intl.NumberFormat(this._hass.language, { maximumFractionDigits: digits }).format(Number(value)); }
  _dial(view, state, status) {
    const t = words(this._hass), attr = state?.attributes || {}, unit = this._hass.config?.unit_system?.temperature || "°C";
    const dial = element("div", undefined, "dial"), svg = svgNode("svg", { viewBox: "0 0 260 230", "aria-hidden": "true" });
    const point = (angle, radius = 99) => [130 + radius * Math.cos(angle * Math.PI / 180), 124 + radius * Math.sin(angle * Math.PI / 180)];
    const arc = (angle) => { const a = point(140), b = point(angle); return `M${a[0]} ${a[1]} A99 99 0 ${angle - 140 > 180 ? 1 : 0} 1 ${b[0]} ${b[1]}`; };
    for (let i = 0; i <= 20; i++) { const a = point(140 + i * 13, 110), b = point(140 + i * 13, 114); svg.append(svgNode("path", { d: `M${a} L${b}`, stroke: "var(--divider-color,#e8eaed)", "stroke-width": 1 })); }
    svg.append(svgNode("path", { d: arc(400), fill: "none", stroke: "var(--divider-color,#eff0f2)", "stroke-width": 10, "stroke-linecap": "round" }));
    const target = number(this._draft ?? attr.temperature), min = number(attr.min_temp), max = number(attr.max_temp);
    if (usable(state) && target !== null && min !== null && max !== null && max > min) {
      const angle = 140 + 260 * Math.max(0.001, Math.min(1, (target - min) / (max - min)));
      const color = state.state === "off" ? "#a5adb5" : attr.hvac_action === "heating" ? "#ee943d" : "#d6b76e";
      svg.append(svgNode("path", { d: arc(angle), fill: "none", stroke: color, "stroke-width": 10, "stroke-linecap": "round" }));
      const marker = point(angle); svg.append(svgNode("circle", { cx: marker[0], cy: marker[1], r: 7, fill: "var(--card-background-color,#fff)", stroke: color, "stroke-width": 3 }));
    }
    const face = element("div", undefined, "dial-face"), temperature = element("div", this._format(usable(state) ? attr.current_temperature : null), "temperature");
    temperature.append(element("small", unit));
    const action = attr.hvac_action, activity = element("span", undefined, "activity");
    activity.append(icon("boost"), document.createTextNode(usable(state) ? t[action] || t.unknown : t.unavailable));
    face.append(element("span", t.current, "eyebrow"), temperature, activity); dial.append(svg, face); view.append(dial);
    const targetRow = element("div", undefined, "target");
    const adjust = (amount) => {
      const value = number(this._draft ?? this._hass.states[this._ids.climate]?.attributes.temperature);
      const attributes = this._hass.states[this._ids.climate]?.attributes || {};
      if (value === null || this._busy || this._temperatureRequest || gate(this._hass, this._ids.climate) !== "ready") return;
      const step = number(attributes.target_temp_step) || 0.1, min = manualMinimum(attributes), max = number(attributes.max_temp);
      if (min === null || max === null || min > max || step <= 0) return;
      if (amount < 0 && value <= min) {
        // Undo the first step out of protection without sending its setpoint.
        if (this._draft !== undefined && value === min && number(attributes.temperature) < min) {
          this._resetTemperature();
          this._render(true);
        }
        return;
      }
      if (amount > 0 && value >= max) return;
      // Move to the next valid step even after an off-step manual edit.
      const steps = (value - min) / step;
      const next = amount > 0 ? Math.floor(steps + 1e-6) + 1 : Math.ceil(steps - 1e-6) - 1;
      this._editTemperature(Math.round(Math.max(min, Math.min(max, min + next * step)) * 1000) / 1000, true);
      this._render(true);
    };
    const minus = this._button(undefined, () => adjust(-1), "round temperature-minus"), plus = this._button(undefined, () => adjust(1), "round temperature-plus");
    minus.append(icon("minus")); plus.append(icon("plus")); minus.setAttribute("aria-label", t.decrease); plus.setAttribute("aria-label", t.increase);
    minus.disabled = plus.disabled = status !== "ready" || this._busy || target === null;
    const center = element("div", undefined, "target-value"), input = element("input");
    input.type = "number"; input.value = target ?? "";
    input.disabled = status !== "ready" || this._busy; input.setAttribute("aria-label", t.setpoint);
    // Typing alone never starts a timer: a partially entered number may
    // already be valid. Enter commits in Manual; blur starts the quiet delay.
    input.addEventListener("input", () => { this._editTemperature(input.value); this._syncTemperatureUI(); });
    input.addEventListener("blur", () => {
      if (!this._rendering && this.shadowRoot.querySelector("input") === input && !this._temperatureWarning) this._scheduleTemperature();
    });
    input.addEventListener("keydown", (event) => {
      if (event.key === "Enter") { event.preventDefault(); return this._submitTemperature("manual"); }
    });
    const label = element("label", t.target);
    const warning = this._button(undefined, () => { this._temperatureDetail = !this._temperatureDetail; this._syncTemperatureUI(); }, "temperature-warning");
    warning.append(icon("warning")); warning.hidden = true;
    label.append(warning);
    const announcement = element("span", undefined, "temperature-a11y");
    announcement.setAttribute("role", "status"); announcement.setAttribute("aria-live", "polite");
    center.append(label, input, element("span", unit), announcement); targetRow.append(minus, center, plus); view.append(targetRow);
    const apply = this._button(t.switchManual, () => this._submitTemperature(), "apply temperature-apply");
    apply.hidden = true; apply.disabled = true; view.append(apply);
    const detail = element("div", undefined, "temperature-detail");
    detail.hidden = true;
    const retry = this._button(t.retry, () => this._submitTemperature(), "temperature-retry");
    const dismiss = this._button(t.dismiss, () => { this._resetTemperature(); this._render(true); });
    detail.append(element("div", "", "temperature-warning-text"), retry, dismiss); view.append(detail);
    const modes = element("div", undefined, "modes");
    for (const mode of ["off", "heat", "auto"]) {
      const button = this._button(t[mode], () => {
        if (mode === "heat") {
          if (this._temperatureRequest) return;
          // A chosen target takes precedence over resuming an old one.
          if (this._draft !== undefined) return this._submitTemperature();
          if (isManual(smartherState(this._hass, this._ids.climate))) return;
        }
        return this._command("climate", "set_hvac_mode", this._ids.climate, { hvac_mode: mode });
      });
      button.setAttribute("aria-pressed", String(state?.state === mode));
      button.disabled = status !== "ready" || this._busy || !attr.hvac_modes?.includes(mode)
        || (mode === "heat" && Boolean(this._temperatureRequest));
      modes.append(button);
    }
    view.append(modes);
  }
  _boost(view, state, status) {
    const t = words(this._hass); view.append(element("h3", "Boost"), element("p", t.boostHelp, "blocked"));
    const choices = element("div", undefined, "options");
    for (const minutes of [30, 60, 90]) { const button = this._button(`${minutes} min`, () => { this._boostMinutes = minutes; this._render(true); }); button.setAttribute("aria-pressed", String(minutes === this._boostMinutes)); choices.append(button); }
    const start = this._button(this._busy ? t.pending : t.startBoost, () => this._command("button", "press", this._ids[`boost_${this._boostMinutes}`]), "apply");
    start.disabled = status !== "ready" || this._busy || !controlAvailable(this._hass.states[this._ids[`boost_${this._boostMinutes}`]]);
    const cancel = this._button(t.cancelLabel, () => this._command("button", "press", this._ids.cancel_boost), "secondary");
    cancel.disabled = status !== "ready" || this._busy || state?.attributes.vendor_mode !== "BOOST" || !controlAvailable(this._hass.states[this._ids.cancel_boost]);
    view.append(choices, start, cancel, element("p", state?.attributes.vendor_mode === "BOOST" ? `${t.end}: ${this._sensor("boost_end")}` : t.noBoost, "blocked"));
  }
  _program(view, status) {
    const t = words(this._hass), state = this._hass.states[this._ids.program];
    view.append(element("h3", t.program), element("div", this._sensor("active_program"), "big"));
    if (!controlAvailable(state) || !sameDevice(this._hass, this._ids.climate, this._ids.program)) { view.append(element("p", t.unavailable, "blocked")); return; }
    const select = element("select"); select.setAttribute("aria-label", t.program);
    for (const value of state.attributes.options || []) select.append(new Option(value, value)); select.value = state.state;
    select.disabled = status !== "ready" || this._busy;
    const apply = this._button(this._busy ? t.pending : t.apply, () => this._command("select", "select_option", this._ids.program, { option: select.value }), "apply");
    apply.disabled = status !== "ready" || this._busy; view.append(select, apply);
  }
  _info(view, state, status) {
    const t = words(this._hass), details = element("dl"); view.append(element("h3", t.info));
    for (const [label, value] of [[t.mode, t[state?.state] || t.unavailable], [t.controls, status === "ready" ? t.enabled : t[status]], [t.telemetry, t[telemetry(state).key]],
      [t.lastLive, localDate(this._hass, state?.attributes.last_live_message)], [t.end, state?.attributes.vendor_mode === "BOOST" ? this._sensor("boost_end") : t.noBoost]]) details.append(element("dt", label), element("dd", value));
    view.append(details);
  }
  async _loadHistory(force = false) {
    const kind = this._view === "statistics" ? "statistics" : "chart";
    if (!this._hass || !this._ids || this._historyLoading.has(kind) || (!force && Date.now() - (this._history[kind]?.fetched || 0) < 60000)) return;
    this._historyLoading.add(kind);
    const end = Date.now(), start = kind === "statistics"
      ? statisticsStart(end, this._hass.config?.time_zone || "UTC") : end - 86400000;
    try {
      const ids = [this._ids.climate, ...(kind === "chart" && this._ids.humidity ? [this._ids.humidity] : [])];
      const data = await this._hass.callWS({ type: "history/history_during_period", start_time: new Date(start).toISOString(), end_time: new Date(end).toISOString(),
        entity_ids: ids, include_start_time_state: true, significant_changes_only: false, minimal_response: false, no_attributes: false });
      this._history[kind] = { data, start, end, fetched: Date.now() };
    } catch { this._history[kind] = { error: true, fetched: Date.now() }; }
    finally { this._historyLoading.delete(kind); this._historyVersion = (this._historyVersion || 0) + 1; this._render(); }
  }
  _chart(view) {
    const t = words(this._hass), stats = this._view === "statistics", cached = this._history[stats ? "statistics" : "chart"];
    const title = element("div", undefined, "view-title");
    const period = element("span", stats ? t.week : t.day, stats ? "period" : "period history-readout");
    title.append(element("h3", stats ? t.heating : t[this._view]), period); view.append(title);
    if (!cached || cached.error) {
      view.append(element("div", !cached ? t.loadingHistory : t.noHistory, "empty"));
      if (cached?.error) view.append(this._button(t.retry, () => this._loadHistory(true), "secondary")); return;
    }
    if (stats) { this._statistics(view, cached); return; }
    const humidity = this._view === "humidity";
    const id = humidity ? this._ids.humidity : this._ids.climate;
    const unit = humidity ? "%" : this._hass.config?.unit_system?.temperature || "°C";
    const points = historyChartPoints(cached.data?.[id], cached.start, cached.end, humidity);
    let minIndex = -1, maxIndex = -1;
    points.forEach((point, index) => {
      if (point.value === null) return;
      if (minIndex < 0 || point.value < points[minIndex].value) minIndex = index;
      if (maxIndex < 0 || point.value > points[maxIndex].value) maxIndex = index;
    });
    if (minIndex < 0 || !(cached.end > cached.start)) { view.append(element("div", t.emptyHistory, "empty")); return; }
    const { low, high, ticks } = historyScale(points[minIndex].value, points[maxIndex].value, humidity);
    const chart = element("div", undefined, "chart"), color = humidity ? "#76acc8" : "#e9a04f";
    const width = 320, height = 180, left = 43, right = 308, top = 14, bottom = 148;
    const x = time => left + (time - cached.start) / (cached.end - cached.start) * (right - left);
    const y = value => bottom - (value - low) / (high - low) * (bottom - top);
    const svg = svgNode("svg", { viewBox: `0 0 ${width} ${height}`, class: "history-chart", tabindex: 0,
      role: "slider", "aria-label": `${t[this._view]} · ${t.day} · ${t.chartInspect}`,
      "aria-valuemin": 0, "aria-valuemax": points.length - 1, "aria-orientation": "horizontal" });
    const textColor = "var(--secondary-text-color,#9098a0)";
    const zone = this._hass.config?.time_zone;
    const clock = new Intl.DateTimeFormat(this._hass.language, { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: zone });
    const stamp = new Intl.DateTimeFormat(this._hass.language, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: zone, timeZoneName: "shortOffset" });
    const reading = point => point.value === null ? t.noSample : `${this._format(point.value)} ${unit}`;
    for (const tick of ticks) {
      const yy = y(tick);
      svg.append(svgNode("line", { x1: left, y1: yy, x2: right, y2: yy, stroke: "var(--divider-color,#eef0f2)", "stroke-width": 1 }));
      svg.append(svgNode("text", { x: left - 6, y: yy + 4, "text-anchor": "end", fill: textColor, "font-size": 12, "data-part": "y-tick" }, `${this._format(tick)}${humidity ? "%" : "°"}`));
    }
    let segment = [];
    const flush = () => {
      if (segment.length > 1) {
        const coords = segment.map(point => `${x(point.time)},${y(point.value)}`).join(" ");
        svg.append(svgNode("polygon", { points: `${x(segment[0].time)},${bottom} ${coords} ${x(segment.at(-1).time)},${bottom}`, fill: color, "fill-opacity": .12 }));
        svg.append(svgNode("polyline", { points: coords, fill: "none", stroke: color, "stroke-width": 2.2, "stroke-linejoin": "round" }));
      } else if (segment.length) {
        svg.append(svgNode("circle", { cx: x(segment[0].time), cy: y(segment[0].value), r: 3, fill: color }));
      }
      segment = [];
    };
    for (const point of points) {
      if (point.value === null) flush(); else segment.push(point);
    }
    flush();
    for (let i = 0; i < 4; i++) {
      const time = cached.start + (cached.end - cached.start) * i / 3;
      svg.append(svgNode("text", { x: x(time), y: 170, "text-anchor": i === 0 ? "start" : i === 3 ? "end" : "middle",
        fill: textColor, "font-size": 12, "data-part": "x-tick" }, clock.format(time)));
    }
    for (const index of new Set([minIndex, maxIndex])) {
      const point = points[index];
      svg.append(svgNode("circle", { cx: x(point.time), cy: y(point.value), r: 3.3, fill: "var(--card-background-color,#fff)",
        stroke: color, "stroke-width": 1.6, "data-part": "extreme" }));
    }
    const cursor = svgNode("g", { display: "none", "pointer-events": "none", "aria-hidden": "true", "data-part": "cursor" });
    const guide = svgNode("line", { y1: top, y2: bottom, stroke: textColor, "stroke-width": 1, "stroke-dasharray": "3 3" });
    const dot = svgNode("circle", { r: 4.5, fill: color, stroke: "var(--card-background-color,#fff)", "stroke-width": 2 });
    cursor.append(guide, dot); svg.append(cursor);
    chart.append(svg); view.append(chart);
    const summary = element("div", undefined, "summary history-summary");
    this._historyChartNode = svg;
    this._historySummaryNode = summary;
    let selected = -1, activePointer = null;
    const setAccessibleValue = index => {
      const point = points[index];
      svg.setAttribute("aria-valuenow", index);
      svg.setAttribute("aria-valuetext", `${reading(point)} · ${stamp.format(point.recordedAt)}`);
    };
    const show = index => {
      selected = index;
      this._historyInspecting = true;
      const point = points[index], xx = x(point.time);
      cursor.removeAttribute("display");
      guide.setAttribute("x1", xx); guide.setAttribute("x2", xx);
      if (point.value === null) dot.setAttribute("display", "none");
      else {
        dot.removeAttribute("display");
        dot.setAttribute("cx", xx); dot.setAttribute("cy", y(point.value));
      }
      period.textContent = `${reading(point)} · ${clock.format(point.recordedAt)}`;
      period.setAttribute("data-selected", "");
      period.setAttribute("title", stamp.format(point.recordedAt));
      setAccessibleValue(index);
    };
    const releasePointer = () => {
      const pointer = activePointer;
      activePointer = null;
      if (pointer !== null && svg.hasPointerCapture?.(pointer)) svg.releasePointerCapture(pointer);
    };
    const clear = () => {
      releasePointer();
      selected = -1;
      this._historyInspecting = false;
      cursor.setAttribute("display", "none");
      period.textContent = t.day;
      period.removeAttribute("data-selected"); period.removeAttribute("title");
      setAccessibleValue(points.length - 1);
    };
    this._historyClearSelection = clear;
    setAccessibleValue(points.length - 1);
    const inspect = (event, clamp = false) => {
      const bounds = svg.getBoundingClientRect();
      if (!bounds.width || !bounds.height) return;
      const xx = (event.clientX - bounds.left) * width / bounds.width;
      const yy = (event.clientY - bounds.top) * height / bounds.height;
      if (!clamp && (xx < left || xx > right || yy < top || yy > bottom)) { clear(); return; }
      const time = cached.start + Math.max(0, Math.min(1, (xx - left) / (right - left))) * (cached.end - cached.start);
      show(nearestHistoryIndex(points, time));
    };
    svg.addEventListener("pointermove", event => {
      if (activePointer !== null) {
        if (event.pointerId === activePointer) inspect(event, true);
      } else if (event.pointerType !== "touch") inspect(event);
    });
    svg.addEventListener("pointerdown", event => {
      if (event.isPrimary === false || activePointer !== null || event.button > 0) return;
      const bounds = svg.getBoundingClientRect();
      if (!bounds.width || !bounds.height) return;
      const xx = (event.clientX - bounds.left) * width / bounds.width;
      const yy = (event.clientY - bounds.top) * height / bounds.height;
      if (xx < left || xx > right || yy < top || yy > bottom) { clear(); return; }
      svg.focus?.({ preventScroll: true });
      if (event.pointerType === "touch" || event.pointerType === "pen") {
        activePointer = event.pointerId;
        try { svg.setPointerCapture?.(activePointer); } catch { /* pointer may have ended */ }
      }
      inspect(event, activePointer !== null);
    });
    svg.addEventListener("pointerup", event => { if (event.pointerId === activePointer) releasePointer(); });
    svg.addEventListener("pointercancel", event => { if (event.pointerId === activePointer) clear(); });
    svg.addEventListener("lostpointercapture", event => { if (event.pointerId === activePointer) clear(); });
    svg.addEventListener("pointerleave", event => { if (activePointer === null && event.pointerType === "mouse") clear(); });
    svg.addEventListener("focus", () => { if (selected < 0) show(points.length - 1); });
    svg.addEventListener("blur", clear);
    svg.addEventListener("keydown", event => {
      if (event.key === "Escape") { event.preventDefault(); clear(); return; }
      let next = selected < 0 ? points.length - 1 : selected;
      if (event.key === "ArrowLeft" || event.key === "ArrowDown") next--;
      else if (event.key === "ArrowRight" || event.key === "ArrowUp") next++;
      else if (event.key === "Home") next = 0;
      else if (event.key === "End") next = points.length - 1;
      else return;
      event.preventDefault();
      show(Math.max(0, Math.min(points.length - 1, next)));
    });
    for (const [name, index] of [[t.minimum, minIndex], [t.maximum, maxIndex]]) {
      const point = points[index];
      const item = this._button(name, () => show(index), "history-extreme");
      item.append(element("strong", reading(point)), element("small", clock.format(point.recordedAt)));
      item.setAttribute("aria-label", `${name} · ${reading(point)} · ${stamp.format(point.recordedAt)}`);
      item.setAttribute("title", stamp.format(point.recordedAt));
      item.addEventListener("blur", clear);
      summary.append(item);
    }
    view.append(summary);
  }
  _statistics(view, cached) {
    const t = words(this._hass), days = recordedHeating(cached.data?.[this._ids.climate] || [], cached.end, this._hass.config?.time_zone || "UTC");
    const { count, total, average } = heatingSummary(days);
    if (!count) { view.append(element("div", t.emptyHistory, "empty")); return; }
    const today = days[6], big = element("div", today.known ? String(Math.round(today.heating / 60000)) : "—", "big"); big.append(element("small", ` min · ${t.today}`)); view.append(big);
    const summary = element("div", undefined, "summary heating-summary");
    for (const [label, value] of [[t.totalWeek, total], [t.dailyAverage, average]]) {
      const item = element("div", label);
      item.append(element("strong", formatRuntime(value))); summary.append(item);
    }
    view.append(summary, element("p", `${count}/7 ${t.daysWithData} · ${t.todayPartial}`, "blocked"));
    const svg = svgNode("svg", { viewBox: "0 0 300 140", style: "width:100%;height:auto", role: "img", "aria-label": t.recorded });
    const max = Math.max(60 * 60000, ...days.map(d => d.heating));
    const averageY = 100 - average / max * 75;
    svg.append(svgNode("line", { x1: 5, y1: averageY, x2: 295, y2: averageY, stroke: "var(--secondary-text-color,#889099)", "stroke-dasharray": "4 3", "stroke-opacity": 0.55 }));
    days.forEach((day, index) => {
      const x = 8 + index * 42, height = day.heating / max * 75;
      svg.append(svgNode("rect", { x, y: 100 - Math.max(2, height), width: 24, height: Math.max(2, height), rx: 4, fill: day.known ? "#9cb798" : "var(--divider-color,#e8ebed)" }));
      // Keep the text above its bar and clear of the horizontal mean line.
      // The 9px labels occupy approximately 9px above the baseline; leave
      // additional clearance for descenders and the dashed stroke.
      let labelY = 92 - height;
      if (averageY >= labelY - 11 && averageY <= labelY + 4) {
        labelY = Math.min(labelY, averageY - 4);
      }
      svg.append(svgNode("text", { x: x + 12, y: labelY, "text-anchor": "middle", "font-size": 9, fill: "var(--secondary-text-color,#889099)" }, day.known ? formatBarRuntime(day.heating) : "—"));
      svg.append(svgNode("text", { x: x + 12, y: 122, "text-anchor": "middle", "font-size": 9, fill: "var(--secondary-text-color,#889099)" }, new Intl.DateTimeFormat(this._hass.language, { weekday: "short", timeZone: "UTC" }).format(new Date(day.day + "T12:00:00Z"))));
    }); view.append(svg, element("p", `${t.recorded} · ${t.averageLine}`, "blocked"));
  }
  async _command(domain, service, entityId, data = {}) {
    const climate = this._hass.states[this._ids.climate], attr = climate?.attributes || {}, target = this._hass.states[entityId];
    const temperatureCommand = domain === "climate" && service === "set_temperature";
    if (this._busy || (temperatureCommand && this._temperatureRequest)) return;
    if (temperatureCommand) this._cancelTemperatureTimer(); else this._resetTemperature();
    if (service === "set_hvac_mode" && this._pendingMode && this._pendingMode.mode === data.hvac_mode
      && this._pendingMode.from === attr.vendor_mode && Date.now() < this._pendingMode.until) {
      this._render(true);
      return;
    }
    let valid = false;
    if (domain === "climate" && entityId === this._ids.climate) {
      if (service === "set_temperature") valid = Number.isFinite(data.temperature) && changedTemperature(data.temperature, attr) !== null;
      if (service === "set_hvac_mode") valid = attr.hvac_modes?.includes(data.hvac_mode);
    } else if (domain === "select" && service === "select_option" && entityId === this._ids.program) valid = target?.attributes.options?.includes(data.option);
    else if (domain === "button" && service === "press") {
      valid = ["boost_30", "boost_60", "boost_90", "cancel_boost"].some(key => this._ids[key] === entityId);
      if (entityId === this._ids.cancel_boost) valid = attr.vendor_mode === "BOOST" && usable(this._hass.states[this._ids.active_program]) && sameDevice(this._hass, this._ids.climate, this._ids.active_program);
    }
    if (this._busy || gate(this._hass, this._ids.climate) !== "ready" || !entityId?.startsWith(`${domain}.`)
      || !valid || !controlAvailable(target) || !sameDevice(this._hass, this._ids.climate, entityId)) {
      if (temperatureCommand) this._temperatureWarning = "temperatureFailed"; else this._error = "failed";
      this._render(true); return;
    }
    this._pendingMode = service === "set_hvac_mode"
      ? { mode: data.hvac_mode, from: attr.vendor_mode, until: Date.now() + SETPOINT_CONFIRM_MS }
      : undefined;
    let request;
    if (temperatureCommand) {
      this._clearTemperatureHighlight();
      this._draft = data.temperature;
      this._draftMode = attr.vendor_mode;
      this._temperatureWarning = undefined;
      this._temperatureDetail = false;
      request = { value: data.temperature, before: attr.last_live_manual_target, mode: attr.vendor_mode, sent: false };
      this._temperatureRequest = request;
    }
    this._busy = true;
    this._error = undefined; this._render(true);
    try {
      await this._hass.callService(domain, service, { ...data, entity_id: entityId });
      if (request && this._temperatureRequest === request) {
        request.sent = true;
        this._confirmationTimer = window.setTimeout(() => {
          if (this._temperatureRequest !== request) return;
          this._confirmationTimer = undefined;
          this._temperatureRequest = undefined;
          this._draftMode = smartherState(this._hass, this._ids.climate)?.attributes.vendor_mode;
          this._temperatureWarning = "temperatureTimeout";
          this._render(true);
        }, SETPOINT_CONFIRM_MS);
      }
    } catch (error) {
      this._pendingMode = undefined;
      if (request && this._temperatureRequest === request) {
        this._temperatureRequest = undefined;
        this._draftMode = smartherState(this._hass, this._ids.climate)?.attributes.vendor_mode;
        this._temperatureWarning = commandError(error, "temperatureFailed");
      } else if (!temperatureCommand) this._error = commandError(error, "failed");
    } finally { this._busy = false; this._render(true); }
  }
}

const PANEL_STYLE = `
  :host { display:block; height:100%; overflow:auto; color:var(--primary-text-color); background:var(--primary-background-color,#fafafa); font-family:var(--ha-font-family,Roboto,sans-serif); }
  header { display:flex; align-items:center; gap:16px; padding:12px 16px; background:var(--card-background-color,#fff); border-bottom:1px solid var(--divider-color,#ddd); }
  h1 { margin:0; font-size:20px; font-weight:500; }
  header button { border:0; background:transparent; color:inherit; font-size:24px; width:44px; height:44px; cursor:pointer; }
  main { padding:16px; display:grid; grid-template-columns:repeat(auto-fit,minmax(min(100%,430px),1fr)); gap:16px; align-items:start; max-width:1380px; margin:auto; }
  section { min-width:0; max-width:660px; }
  .notice { grid-column:1/-1; padding:16px; }
  .retry { padding:12px; cursor:pointer; }
`;

class SmartherPanel extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: "open" });
    this._cards = [];
  }

  set hass(hass) {
    const languageChanged = this._hass?.language !== hass.language;
    const registryChanged = this._hass?.entities !== hass.entities;
    this._hass = hass;
    for (const card of this._cards) card.hass = hass;
    if (languageChanged && this._entries) this._render();
    if (this.isConnected && (registryChanged || !this._entries)) this._load();
  }

  connectedCallback() {
    // Poll presentation metadata only; no subscriptions or private HA stores.
    // Also refreshes hidden/renamed entities and per-device visibility changes.
    this._timer = window.setInterval(() => this._load(), 30000);
    this._load();
  }

  disconnectedCallback() {
    window.clearInterval(this._timer);
  }

  async _load() {
    if (!this._hass || !this.isConnected || this._loading) return;
    this._loading = true;
    if (!this._entries) this._render();
    try {
      const result = await this._hass.callWS({ type: INFO_COMMAND });
      if (!this.isConnected) return;
      this._error = false;
      this._entries = result.entries.filter((entry) => entityMap(entry.entities).climate);
    } catch {
      this._error = true;
    } finally {
      this._loading = false;
      if (this.isConnected) this._render();
    }
  }

  _render() {
    if (!this._hass || !this.isConnected) return;
    const signature = JSON.stringify([this._hass.language, this._entries, this._error]);
    if (signature === this._signature) return;
    this._signature = signature;
    const t = words(this._hass);
    const header = element("header");
    const menu = element("button", "☰");
    menu.type = "button";
    menu.setAttribute("aria-label", t.menu);
    menu.onclick = () => this.dispatchEvent(new CustomEvent("hass-toggle-menu", { bubbles: true, composed: true }));
    header.append(menu, element("h1", "Smarther"));
    const main = element("main");
    this._cards = [];
    this.shadowRoot.replaceChildren(element("style", PANEL_STYLE), header, main);
    if (this._error || !this._entries?.length) {
      const notice = element("div", this._error ? t.loadFailed : this._entries ? t.none : t.loading, "notice");
      notice.setAttribute("role", "status");
      if (this._error) {
        const retry = element("button", t.retry, "retry");
        retry.onclick = () => this._load();
        notice.append(retry);
      }
      main.append(notice);
      return;
    }
    for (const device of this._entries) {
      const ids = entityMap(device.entities);
      const section = element("section");
      section.setAttribute("aria-label", device.title);
      main.append(section);
      const widget = document.createElement("smarther-thermostat");
      widget.setConfig({ device: { ...device, entities: ids } });
      widget.hass = this._hass;
      section.append(widget);
      this._cards.push(widget);
    }
  }

}

if (!customElements.get("smarther-thermostat")) customElements.define("smarther-thermostat", SmartherThermostat);
if (!customElements.get("smarther-panel")) customElements.define("smarther-panel", SmartherPanel);
