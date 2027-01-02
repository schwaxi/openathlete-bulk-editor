'use strict';
// Plan-Sync: geplante OpenAthlete-Sessions als Garmin-Workouts (strukturiert oder als Text)
// und Rennen als Garmin-Kalender-Events über den Garmin Gateway übertragen.
//
// Quelle: OpenAthlete-API (GET /event?startDate&endDate mit training.workout.steps).
// Ziel:   Garmin Gateway (/workouts, /scheduled-workouts, /calendar-events).
// Zustand: /data/plan-sync/state.json (Hash je Session, Garmin-Workout- und Termin-IDs).
// Regeln:  Jede Session einzeln; Fehler bei einer Session stoppen die anderen nicht.
//          Was aus dem Fenster fällt, wird in Garmin entfernt. Nichts wird doppelt angelegt.

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const TZ = 'Europe/Vienna';
const gatewayBase = () => (process.env.GARMIN_GATEWAY_URL || 'http://garmin-gateway:8080').replace(/\/+$/, '');
const gatewayToken = () => process.env.GARMIN_GATEWAY_TOKEN || '';
const accountName = () => (process.env.GARMIN_ACCOUNT || 'default').trim().toLowerCase() || 'default';

const DEFAULT_SETTINGS = {
  enabled: false,
  mode: 'structured', // 'structured' | 'text'
  horizonDays: 14,
  includeRaces: true,
  raceHorizonDays: 365,
  namePrefix: 'OA',
  checkMinutes: 15,
  dailyTime: '03:00',
};

// Garmin-Workout-Sportarten (IDs aus /workout-service/workout/types)
const GS = {
  running: { sportTypeId: 1, sportTypeKey: 'running', displayOrder: 1 },
  cycling: { sportTypeId: 2, sportTypeKey: 'cycling', displayOrder: 2 },
  other: { sportTypeId: 3, sportTypeKey: 'other', displayOrder: 3 },
  swimming: { sportTypeId: 4, sportTypeKey: 'swimming', displayOrder: 3 },
  strength_training: { sportTypeId: 5, sportTypeKey: 'strength_training', displayOrder: 5 },
  cardio_training: { sportTypeId: 6, sportTypeKey: 'cardio_training', displayOrder: 6 },
  yoga: { sportTypeId: 7, sportTypeKey: 'yoga', displayOrder: 7 },
  pilates: { sportTypeId: 8, sportTypeKey: 'pilates', displayOrder: 8 },
  mobility: { sportTypeId: 11, sportTypeKey: 'mobility', displayOrder: 11 },
};

const NO_TARGET = { workoutTargetTypeId: 1, workoutTargetTypeKey: 'no.target', displayOrder: 1 };

// OpenAthlete-Sportart → Garmin-Workout-Sportart
const SPORT_MAP = {
  RUNNING: 'running', TRAIL_RUNNING: 'running', VIRTUAL_RUN: 'running',
  CYCLING: 'cycling', VIRTUAL_RIDE: 'cycling', GRAVEL_RIDE: 'cycling', MOUNTAIN_BIKE_RIDE: 'cycling',
  E_BIKE_RIDE: 'cycling', E_MOUNTAIN_BIKE_RIDE: 'cycling', VELOMOBILE: 'cycling',
  SWIMMING: 'swimming',
  STRENGTH: 'strength_training', WEIGHT_TRAINING: 'strength_training', CROSSFIT: 'strength_training',
  YOGA: 'yoga', PILATES: 'pilates', MOBILITY: 'mobility',
  // alles Übrige (WORKOUT, ROWING, HIIT, …) → Cardio
};

// Renn-Sportart → Garmin-Event-Typ (Garmin lehnt "triathlon" mit 500 ab, "multi_sport" geht)
const RACE_TYPE_MAP = {
  TRIATHLON: 'multi_sport', DUATHLON: 'multi_sport', AQUATHLON: 'multi_sport', AQUABIKE: 'multi_sport',
  RUNNING: 'running', TRAIL_RUNNING: 'running', VIRTUAL_RUN: 'running',
  CYCLING: 'cycling', VIRTUAL_RIDE: 'cycling', GRAVEL_RIDE: 'cycling', MOUNTAIN_BIKE_RIDE: 'cycling',
  SWIMMING: 'swimming',
};

// Prozentziele: Metrik → Art des Ziels und Umrechnungsfaktor der Metrik
const PERCENT_METRICS = {
  FTP_CYCLING: 'power', FTP_RUNNING: 'power', CRITICAL_POWER_CYCLING: 'power', CRITICAL_POWER_RUNNING: 'power',
  HR_MAX: 'heart_rate', HR_THRESHOLD: 'heart_rate', HR_RESERVE: 'heart_rate',
  VMA: 'pace', PACE_THRESHOLD: 'pace',
};

const STEP_TYPE = {
  WARMUP: { stepTypeId: 1, stepTypeKey: 'warmup', displayOrder: 1 },
  COOLDOWN: { stepTypeId: 2, stepTypeKey: 'cooldown', displayOrder: 2 },
  INTERVAL_ACTIVE: { stepTypeId: 3, stepTypeKey: 'interval', displayOrder: 3 },
  STEADY: { stepTypeId: 3, stepTypeKey: 'interval', displayOrder: 3 },
  INTERVAL_REST: { stepTypeId: 4, stepTypeKey: 'recovery', displayOrder: 4 },
  FREE: { stepTypeId: 7, stepTypeKey: 'other', displayOrder: 7 },
};
const REPEAT_TYPE = { stepTypeId: 6, stepTypeKey: 'repeat', displayOrder: 6 };

const TARGET_TYPE = {
  power: { workoutTargetTypeId: 2, workoutTargetTypeKey: 'power.zone' },
  cadence: { workoutTargetTypeId: 3, workoutTargetTypeKey: 'cadence' },
  heart_rate: { workoutTargetTypeId: 4, workoutTargetTypeKey: 'heart.rate.zone' },
  pace: { workoutTargetTypeId: 6, workoutTargetTypeKey: 'pace.zone' },
};

const sha = (v) => crypto.createHash('sha256').update(typeof v === 'string' ? v : JSON.stringify(v)).digest('hex').slice(0, 20);
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const round = (v, d = 0) => Math.round(v * 10 ** d) / 10 ** d;
const isoDay = (d) => d.toISOString().slice(0, 10);
const addDays = (day, n) => {
  const d = new Date(`${day}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return isoDay(d);
};
const zonedDay = (iso, tz = TZ) => {
  try {
    return new Intl.DateTimeFormat('sv-SE', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(iso));
  } catch {
    return String(iso || '').slice(0, 10);
  }
};
const zonedTime = (iso, tz = TZ) => {
  try {
    return new Intl.DateTimeFormat('de-AT', { timeZone: tz, hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(iso));
  } catch {
    return '09:00';
  }
};
const todayInTz = (tz = TZ) => zonedDay(new Date().toISOString(), tz);

function paceToSpeed(secPerKm) {
  return 1000 / secPerKm;
}
function speedToPace(speed) {
  const t = Math.round(1000 / speed);
  return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`;
}
function parsePace(str) {
  const m = /^(\d{1,2}):([0-5]\d)$/.exec(String(str || ''));
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

class PlanSyncError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

function createPlanSync({ dataDir, apiFetch, apiError }) {
  const dir = path.join(dataDir, 'plan-sync');
  const settingsFile = path.join(dir, 'settings.json');
  const stateFile = path.join(dir, 'state.json');
  const authFile = path.join(dataDir, 'plan-sync-auth.json');
  fs.mkdirSync(dir, { recursive: true });

  // ----------------------------------------------------------------- Inhalt von Dateien
  function readJson(file, fallback) {
    try {
      return JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
      return fallback;
    }
  }
  function writeJson(file, value, mode) {
    fs.writeFileSync(file, JSON.stringify(value, null, 2));
    if (mode) {
      try { fs.chmodSync(file, mode); } catch { /* egal */ }
    }
  }
  function loadSettings() {
    const s = readJson(settingsFile, {});
    const raw = s && typeof s === 'object' ? s : {};
    // Nur bekannte Felder übernehmen (alte Optionen wie swimGaugeAsSwim verschwinden)
    const out = {
      enabled: raw.enabled === true,
      mode: raw.mode === 'text' ? 'text' : 'structured',
      horizonDays: clamp(Math.round(Number(raw.horizonDays) || DEFAULT_SETTINGS.horizonDays), 1, 60),
      includeRaces: raw.includeRaces !== false,
      raceHorizonDays: clamp(Math.round(Number(raw.raceHorizonDays) || DEFAULT_SETTINGS.raceHorizonDays), 1, 365),
      namePrefix: raw.namePrefix === undefined || raw.namePrefix === null ? DEFAULT_SETTINGS.namePrefix : String(raw.namePrefix).trim().slice(0, 30),
      checkMinutes: clamp(Math.round(Number(raw.checkMinutes) || DEFAULT_SETTINGS.checkMinutes), 5, 240),
      dailyTime: /^\d{2}:\d{2}$/.test(String(raw.dailyTime || '')) ? raw.dailyTime : DEFAULT_SETTINGS.dailyTime,
    };
    return out;
  }
  function saveSettings(input) {
    const cur = loadSettings();
    const next = { ...cur };
    if (input && typeof input === 'object') {
      for (const k of Object.keys(DEFAULT_SETTINGS)) {
        if (k in input) next[k] = input[k];
      }
    }
    writeJson(settingsFile, next);
    return loadSettings();
  }
  const loadState = () => {
    const s = readJson(stateFile, null);
    return {
      workouts: s && s.workouts && typeof s.workouts === 'object' ? s.workouts : {},
      races: s && s.races && typeof s.races === 'object' ? s.races : {},
      lastRun: s && s.lastRun ? s.lastRun : null,
      lastResult: s && s.lastResult ? s.lastResult : null,
    };
  };
  const saveState = (s) => writeJson(stateFile, s);

  // ----------------------------------------------------------------- OpenAthlete-Anmeldung
  let access = null; // { token, exp }
  function storedAuth() {
    const a = readJson(authFile, null);
    return a && a.refreshToken ? a : null;
  }
  function saveLogin(accessToken, refreshToken, email) {
    access = accessToken ? { token: accessToken, exp: Date.now() + 50 * 60 * 1000 } : null;
    if (refreshToken) writeJson(authFile, { refreshToken, email: email || '', savedAt: new Date().toISOString() }, 0o600);
  }
  async function oaToken(force = false) {
    if (!force && access && access.exp > Date.now() + 60000) return access.token;
    const stored = storedAuth();
    if (!stored) throw new PlanSyncError('auth', 'Nicht mit OpenAthlete verbunden. Bitte im Side-Tool anmelden.');
    const r = await apiFetch('POST', '/auth/refresh-token', { body: { refreshToken: stored.refreshToken } });
    if (!r.ok || !r.data || !r.data.accessToken) throw new PlanSyncError('auth', 'OpenAthlete-Anmeldung abgelaufen. Bitte im Side-Tool neu anmelden.');
    if (r.data.refreshToken && r.data.refreshToken !== stored.refreshToken) {
      writeJson(authFile, { refreshToken: r.data.refreshToken, email: stored.email || '', savedAt: new Date().toISOString() }, 0o600);
    }
    access = { token: r.data.accessToken, exp: Date.now() + 50 * 60 * 1000 };
    return access.token;
  }
  async function oaGet(urlPath) {
    let token = await oaToken();
    let r = await apiFetch('GET', urlPath, { token });
    if (r.status === 401) {
      access = null;
      token = await oaToken();
      r = await apiFetch('GET', urlPath, { token });
    }
    if (!r.ok) throw new PlanSyncError('oa', apiError(r));
    return r.data;
  }

  // ----------------------------------------------------------------- Garmin Gateway
  async function gateway(method, urlPath, { params, body } = {}) {
    const base = gatewayBase();
    const token = gatewayToken();
    if (!token) throw new PlanSyncError('gateway', 'GARMIN_GATEWAY_TOKEN ist nicht gesetzt.');
    const url = new URL(`${base}/v1/accounts/${encodeURIComponent(accountName())}${urlPath}`);
    for (const [k, v] of Object.entries(params || {})) {
      if (v !== undefined && v !== null) url.searchParams.set(k, String(v));
    }
    let res;
    try {
      res = await fetch(url, {
        method,
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/json',
          ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(body !== undefined ? 120000 : 60000),
      });
    } catch (e) {
      throw new PlanSyncError('gateway', `Garmin Gateway nicht erreichbar (${base}: ${e.message})`);
    }
    const text = await res.text();
    if (!res.ok) {
      let detail = '';
      try {
        const j = JSON.parse(text);
        if (typeof j.detail === 'string') detail = j.detail;
      } catch { /* kein JSON */ }
      if (res.status === 401 || res.status === 403) throw new PlanSyncError('gateway', detail || `Gateway lehnt das Token ab (${res.status}).`);
      if (res.status === 400 || res.status === 422) throw new PlanSyncError('denied', detail || `Gateway lehnt die Anfrage ab (${res.status}).`);
      throw new PlanSyncError('gateway', detail || `Garmin Gateway antwortet mit Fehler ${res.status}.`);
    }
    if (!text) return null;
    try { return JSON.parse(text); } catch { return null; }
  }

  // ----------------------------------------------------------------- Ziele & Schritte lesen
  function rawRange(t) {
    const lo = t.targetMin ?? t.targetValue ?? null;
    const hi = t.targetMin != null ? t.targetMax : null;
    return [lo, hi];
  }
  function targetToRange(t, ctx) {
    if (!t || typeof t !== 'object') return null;
    let [lo, hi] = rawRange(t);
    if (lo == null || !Number.isFinite(Number(lo))) return null;
    lo = Number(lo);
    hi = hi != null && Number.isFinite(Number(hi)) ? Number(hi) : null;

    // Prozent eines Messwerts (FTP, VMA, HFmax …) → absolute Grenzen
    if (t.metricType && PERCENT_METRICS[t.metricType]) {
      const kind = PERCENT_METRICS[t.metricType];
      const base = ctx.metrics.get(t.metricType);
      if (!base) return null;
      let factor = 1;
      if (kind === 'pace') factor = 1 / 3.6; // VMA/Pace-Schwelle liegen als km/h vor → m/s
      lo = base * factor * lo;
      hi = hi != null ? base * factor * hi : null;
      return { kind, lo, hi };
    }
    switch (t.targetType) {
      case 'PACE': return { kind: 'pace', lo, hi }; // gespeichert in m/s
      case 'HEARTRATE': return { kind: 'heart_rate', lo, hi };
      case 'POWER': return { kind: 'power', lo, hi };
      case 'CADENCE': return { kind: 'cadence', lo, hi };
      case 'ZONE': return zoneRange(t, ctx);
      default: return null; // RPE, OPEN, WEIGHT → nur Text
    }
  }
  function zoneRange(t, ctx) {
    if (t.targetValue == null) return null;
    const z = ctx.zones.find((x) => x.trainingZoneId === t.targetValue || x.zoneId === t.targetValue);
    if (!z) return null;
    const kind = z.type === 'HEARTRATE' ? 'heart_rate' : z.type === 'POWER' ? 'power' : null;
    if (!kind) return null; // Pace-Zonen: Einheit nicht sicher → nur Text
    const vals = Array.isArray(z.values) ? z.values : Array.isArray(z.ranges) ? z.ranges : [];
    const pick = vals.find((v) => Array.isArray(v.sports) && v.sports.includes(ctx.sport)) || vals[0];
    if (!pick || pick.min == null) return null;
    return { kind, lo: Number(pick.min), hi: pick.max != null ? Number(pick.max) : null };
  }
  function targetLines(targets) {
    const out = [];
    for (const t of targets || []) {
      const [lo, hi] = rawRange(t);
      const range = lo != null ? (hi != null ? `${round(lo, 2)}–${round(hi, 2)}` : `${round(lo, 2)}`) : '';
      if (t.metricType && PERCENT_METRICS[t.metricType]) {
        out.push(`${range} % ${t.metricType}`);
      } else if (t.targetType === 'PACE') {
        const a = lo > 0 ? speedToPace(lo) : null;
        const b = hi > 0 ? speedToPace(hi) : null;
        out.push(a && b ? `${b}–${a}/km` : a ? `${a}/km` : 'Pace');
      } else if (t.targetType === 'HEARTRATE') {
        out.push(`${lo}${hi != null ? `–${hi}` : ''} bpm`);
      } else if (t.targetType === 'POWER') {
        out.push(`${lo}${hi != null ? `–${hi}` : ''} W`);
      } else if (t.targetType === 'CADENCE') {
        out.push(`${lo}${hi != null ? `–${hi}` : ''} rpm`);
      } else if (t.targetType === 'RPE') {
        out.push(`RPE ${round(lo, 1)}`);
      } else if (t.targetType === 'ZONE') {
        const z = ctxZoneNameCache.get(t.targetValue);
        out.push(z || 'Zone');
      }
    }
    return out;
  }
  const ctxZoneNameCache = new Map();

  // Textbeschreibung einer Session aus den gespeicherten Schritten
  function describeDuration(s) {
    if (s.durationType === 'TIME' && s.durationValue) {
      const sec = Math.round(s.durationValue);
      if (sec >= 3600) return `${Math.floor(sec / 3600)}h${String(Math.floor((sec % 3600) / 60)).padStart(2, '0')}`;
      if (sec >= 60) return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;
      return `${sec}s`;
    }
    if (s.durationType === 'DISTANCE' && s.durationValue) {
      const m = Math.round(s.durationValue);
      return m >= 1000 && m % 100 === 0 ? `${m / 1000}km` : `${m}m`;
    }
    if (s.durationType === 'CALORIES') return `${Math.round(s.durationValue || 0)} kcal`;
    if (s.durationType === 'REPS') return `${Math.round(s.durationValue || 0)} Wdh`;
    return 'Lap';
  }
  const STEP_WORD = { WARMUP: 'warmup', COOLDOWN: 'cooldown', INTERVAL_ACTIVE: 'work', STEADY: 'steady', INTERVAL_REST: 'recovery', FREE: 'frei', REPEAT: 'repeat' };
  function describeSteps(steps, ctx, indent = '') {
    const lines = [];
    for (const s of steps || []) {
      const block = s.repeatBlock;
      if (s.stepType === 'REPEAT' && block && Array.isArray(block.childSteps)) {
        lines.push(`${indent}${block.repetitions}× (`);
        lines.push(...describeSteps(block.childSteps, ctx, `${indent}  `));
        lines.push(`${indent})`);
        continue;
      }
      const parts = [STEP_WORD[s.stepType] || String(s.stepType || '').toLowerCase(), describeDuration(s)];
      const t = targetLines(s.targets, ctx);
      if (t.length) parts.push('@ ' + t.join(', '));
      const label = [s.name, s.notes].filter(Boolean).join(': ');
      lines.push(`${indent}${parts.join(' ')}${label ? ` – ${label}` : ''}`);
    }
    return lines;
  }

  // ----------------------------------------------------------------- Schritte → Garmin
  function garminEndCondition(s) {
    const v = s.durationValue != null ? Number(s.durationValue) : null;
    switch (s.durationType) {
      case 'TIME': return { conditionTypeId: 2, conditionTypeKey: 'time', value: v };
      case 'DISTANCE': return { conditionTypeId: 3, conditionTypeKey: 'distance', value: v };
      case 'CALORIES': return { conditionTypeId: 4, conditionTypeKey: 'calories', value: v };
      default: return { conditionTypeId: 1, conditionTypeKey: 'lap.button', value: null };
    }
  }
  function garminTarget(range, order) {
    const type = TARGET_TYPE[range.kind];
    if (!type) return null;
    let a = Number(range.lo);
    let b = range.hi != null ? Number(range.hi) : a;
    if (!Number.isFinite(a)) return null;
    if (!Number.isFinite(b)) b = a;
    // Pace: Garmin erwartet kleinere Geschwindigkeit zuerst
    if (range.kind === 'pace') {
      if (a > b) [a, b] = [b, a];
      if (a <= 0) return null;
    } else if (a > b) {
      [a, b] = [b, a];
    }
    return {
      targetType: { ...type, displayOrder: order },
      targetValueOne: round(a, 4),
      targetValueTwo: round(b, 4),
    };
  }
  function buildStep(oaStep, order, ctx) {
    if (!oaStep || !oaStep.stepType) return null;
    if (oaStep.stepType === 'REPEAT') {
      const block = oaStep.repeatBlock;
      const reps = block && Number(block.repetitions);
      const children = (block && Array.isArray(block.childSteps) ? block.childSteps : []).map((c) => buildStep(c, ctx.nextOrder(), ctx)).filter(Boolean);
      if (!Number.isFinite(reps) || reps < 1 || !children.length) return null;
      const node = {
        type: 'RepeatGroupDTO',
        stepOrder: order,
        stepType: { ...REPEAT_TYPE },
        numberOfIterations: Math.round(reps),
        smartRepeat: false,
        endCondition: { conditionTypeId: 7, conditionTypeKey: 'iterations', displayOrder: 7, displayable: false },
        endConditionValue: Math.round(reps),
        workoutSteps: children,
      };
      return node;
    }
    const ec = garminEndCondition(oaStep);
    const node = {
      type: 'ExecutableStepDTO',
      stepOrder: order,
      stepType: STEP_TYPE[oaStep.stepType] || STEP_TYPE.FREE,
      endCondition: { conditionTypeId: ec.conditionTypeId, conditionTypeKey: ec.conditionTypeKey, displayOrder: ec.conditionTypeId, displayable: true },
      targetType: { ...NO_TARGET },
    };
    if (ec.value != null && Number.isFinite(ec.value) && ec.value > 0) node.endConditionValue = round(ec.value, 2);
    const ranges = (oaStep.targets || []).map((t) => targetToRange(t, ctx)).filter(Boolean);
    const primary = ranges[0] ? garminTarget(ranges[0], 1) : null;
    if (primary) Object.assign(node, { targetType: primary.targetType, targetValueOne: primary.targetValueOne, targetValueTwo: primary.targetValueTwo });
    const second = ranges.find((r) => r !== ranges[0] && r.kind !== ranges[0].kind);
    const secondary = second ? garminTarget(second, 2) : null;
    if (secondary) {
      Object.assign(node, {
        secondaryTargetType: secondary.targetType,
        secondaryTargetValueOne: secondary.targetValueOne,
        secondaryTargetValueTwo: secondary.secondaryTargetValueTwo ?? secondary.targetValueTwo,
      });
    }
    const text = [oaStep.name, oaStep.notes].filter(Boolean).join(' – ');
    if (text) node.description = text.slice(0, 300);
    return node;
  }

  // ----------------------------------------------------------------- Session → Workout-JSON
  function garminSportFor(session) {
    const sport = session.sport || '';
    return SPORT_MAP[sport] || 'cardio_training';
  }
  function estimateSeconds(steps) {
    let total = 0;
    for (const s of steps || []) {
      if (s.stepType === 'REPEAT') {
        const reps = Number(s.repeatBlock && s.repeatBlock.repetitions) || 1;
        total += reps * estimateSeconds((s.repeatBlock && s.repeatBlock.childSteps) || []);
        continue;
      }
      const v = Number(s.durationValue) || 0;
      if (s.durationType === 'TIME') total += v;
      else if (s.durationType === 'DISTANCE') {
        const speeds = (s.targets || []).filter((t) => t.targetType === 'PACE').map((t) => Number(t.targetMin ?? t.targetValue));
        const sp = speeds.find((x) => Number.isFinite(x) && x > 0.5) || 3.0;
        total += v / sp;
      } else total += 60; // Lap-Button: grobe Schätzung
    }
    return Math.round(total);
  }
  // Namenszusatz: wird hinten in eckigen Klammern angehängt, z. B. „Pendeln morgens (Z2) [OA]“.
  // Leer = kein Zusatz. Ein versehentlicher Doppelpunkt am Ende („OA:“) wird entfernt.
  function withAffix(tag, name) {
    const p = String(tag || '').trim().replace(/[:\-\s]+$/, '');
    const n = String(name || '').trim();
    if (!p) return n.slice(0, 70);
    const suffix = ` [${p}]`;
    const room = Math.max(1, 70 - suffix.length);
    return n.slice(0, room).trimEnd() + suffix;
  }

  function buildWorkout(session, settings, ctx) {
    const gs = garminSportFor(session);
    const sportType = { ...GS[gs] };
    const name = withAffix(settings.namePrefix, session.name || 'Training');
    const steps = Array.isArray(session.steps) ? session.steps : [];
    const baseDesc = String(session.description || '').trim();
    const stepText = steps.length ? describeSteps(steps, ctx).join('\n') : '';
    const descParts = [baseDesc];
    if (stepText) descParts.push(`Ablauf:\n${stepText}`);
    let description = descParts.filter(Boolean).join('\n\n').slice(0, 1900);

    const plannedSeconds = Number(session.goalDuration) > 0 ? Math.round(Number(session.goalDuration)) : estimateSeconds(steps) || (Number(session.plannedMinutes || 0) * 60);
    let est = estimateSeconds(steps) || plannedSeconds || 45 * 60;
    let workoutSteps;
    let usedMode = settings.mode;
    if (settings.mode === 'structured' && steps.length) {
      ctx.order = 0;
      const built = [];
      for (const s of steps) {
        const order = ctx.nextOrder();
        const node = buildStep(s, order, ctx);
        if (node) built.push(node);
      }
      if (built.length) {
        workoutSteps = built;
        est = estimateSeconds(steps) || est;
      }
    }
    if (!workoutSteps) {
      // Text-Variante (oder Rückfall, wenn kein strukturierter Schritt übrig bleibt):
      // ein Block über die geplante Dauer, der Plan steht in der Beschreibung.
      usedMode = 'text';
      const secs = clamp(Math.round(plannedSeconds || 45 * 60), 60, 6 * 3600);
      workoutSteps = [{
        type: 'ExecutableStepDTO',
        stepOrder: 1,
        stepType: STEP_TYPE.INTERVAL_ACTIVE,
        endCondition: { conditionTypeId: 2, conditionTypeKey: 'time', displayOrder: 2, displayable: true },
        endConditionValue: secs,
        targetType: { ...NO_TARGET },
      }];
      est = secs;
      if (!description) description = session.name || '';
    }
    return {
      payload: {
        workoutName: name,
        description,
        sportType,
        estimatedDurationInSecs: clamp(Math.round(est), 60, 24 * 3600),
        workoutSegments: [{ segmentOrder: 1, sportType: { ...sportType }, workoutSteps }],
      },
      mode: usedMode,
      estSeconds: Math.round(est),
    };
  }

  // ----------------------------------------------------------------- Rennen → Kalender-Event
  function buildRace(race, settings) {
    const date = race.date;
    const sport = race.sport || '';
    const raceName = withAffix(settings.namePrefix, race.name || 'Rennen');
    const payload = {
      eventName: raceName,
      date,
      eventType: RACE_TYPE_MAP[sport] || 'multi_sport',
      eventPrivacy: { label: 'PRIVATE', isShareable: false, isDiscoverable: false },
      race: true,
      location: String(race.location || ''),
      note: String(race.description || '').slice(0, 1900),
      eventTimeLocal: { startTimeHhMm: race.time || '09:00', timeZoneId: TZ },
      name: raceName,
    };
    if (race.goalDistance > 0) {
      payload.completionTarget = { value: round(race.goalDistance / 1000, 2), unit: 'kilometer', unitType: 'distance' };
    } else if (race.goalDuration > 0) {
      payload.completionTarget = { value: Math.round(race.goalDuration), unit: 'second', unitType: 'time' };
    }
    return payload;
  }

  // ----------------------------------------------------------------- Plan aus OpenAthlete lesen
  async function fetchPlan(settings) {
    const today = todayInTz();
    const horizonEnd = addDays(today, settings.horizonDays);
    const raceEnd = addDays(today, settings.includeRaces ? Math.min(settings.raceHorizonDays, 364) : settings.horizonDays);
    const to = raceEnd > horizonEnd ? raceEnd : horizonEnd;
    const raw = await oaGet(`/event?startDate=${encodeURIComponent(`${today}T00:00:00.000Z`)}&endDate=${encodeURIComponent(`${addDays(to, 1)}T00:00:00.000Z`)}`);
    const events = Array.isArray(raw) ? raw : [];

    // Messwerte und Zonen (für Prozent- und Zonenziele); Fehler sind nicht schlimm
    const metrics = new Map();
    try {
      const m = await oaGet('/metric/latest');
      const list = Array.isArray(m) ? m : Array.isArray(m?.metrics) ? m.metrics : m && typeof m === 'object' ? Object.values(m) : [];
      for (const x of list) {
        if (x && x.type && x.value != null && Number.isFinite(Number(x.value))) metrics.set(x.type, Number(x.value));
      }
    } catch { /* ohne Messwerte bleiben Prozentziele ohne Ziel */ }
    let zones = [];
    try {
      let athleteId = null;
      try {
        const me = await oaGet('/athlete/me');
        athleteId = me?.athleteId ?? me?.id ?? me?.athlete?.athleteId ?? null;
      } catch { /* egal */ }
      if (!athleteId) {
        for (const e of events) {
          const id = e?.athleteId ?? e?.training?.athleteId ?? e?.competition?.athleteId;
          if (id) { athleteId = id; break; }
        }
      }
      if (athleteId) {
        const z = await oaGet(`/training-zone/athlete/${athleteId}`);
        zones = Array.isArray(z) ? z : [];
      }
    } catch { /* ohne Zonen bleiben Zonenziele ohne Ziel */ }
    ctxZoneNameCache.clear();
    for (const z of zones) {
      ctxZoneNameCache.set(z.trainingZoneId ?? z.zoneId, z.name || 'Zone');
    }

    const workouts = [];
    const races = [];
    for (const ev of events) {
      const day = zonedDay(ev.startDate || ev.date);
      if (ev.type === 'TRAINING') {
        // Die REST-API liefert die Trainingsfelder flach am Event (sport, description, goalDuration, workout);
        // die MCP-Form steckt sie unter training. Beides akzeptieren.
        const t = ev.training || ev;
        if (day < today || day > horizonEnd) continue;
        if (t.doneAt || t.relatedActivity) continue; // schon erledigt → nichts mehr planen
        let steps = Array.isArray(t.workout?.steps) ? t.workout.steps : [];
        if (!steps.length) {
          // Falls die Liste die Schritte einmal nicht mitliefert, Details holen
          try {
            const d = await oaGet(`/event/${ev.eventId}`);
            const t2 = d?.training || d || {};
            if (Array.isArray(t2.workout?.steps) && t2.workout.steps.length) steps = t2.workout.steps;
          } catch { /* ohne Schritte bleibt die Textvariante */ }
        }
        workouts.push({
          sourceId: String(ev.eventId),
          date: day,
          start: ev.startDate || null,
          name: ev.name || t.name || 'Training',
          sport: t.sport || ev.sport || null,
          description: t.description || ev.description || '',
          goalDuration: t.goalDuration || null,
          plannedMinutes: t.goalDuration ? Math.round(t.goalDuration / 60) : null,
          steps,
        });
      } else if (ev.type === 'COMPETITION' && settings.includeRaces) {
        const c = ev.competition || ev;
        if (day < today || day > raceEnd) continue;
        const tooFar = day > addDays(today, 364);
        races.push({
          sourceId: String(ev.eventId),
          date: day,
          time: ev.startDate ? zonedTime(ev.startDate) : '09:00',
          name: ev.name || c.name || 'Rennen',
          sport: c.sport || ev.sport || null,
          description: c.description || ev.description || '',
          location: c.locationName || c.location || '',
          goalDistance: c.goalDistance || null,
          goalDuration: c.goalDuration || null,
          tooFar,
        });
      }
    }
    workouts.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
    return { today, horizonEnd, workouts, races, metrics, zones };
  }

  function makeCtx(plan, session) {
    let order = 0;
    return {
      metrics: plan.metrics,
      zones: plan.zones,
      sport: session ? session.sport : null,
      nextOrder() {
        order += 1;
        return order;
      },
    };
  }

  // ----------------------------------------------------------------- Abgleich planen
  async function computePlan(settings) {
    const plan = await fetchPlan(settings);
    const desiredWorkouts = new Map();
    const desiredRaces = new Map();
    const warnings = [];
    for (const s of plan.workouts) {
      const ctx = makeCtx(plan, s);
      const built = buildWorkout(s, settings, ctx);
      desiredWorkouts.set(s.sourceId, {
        sourceId: s.sourceId,
        date: s.date,
        name: built.payload.workoutName,
        sport: s.sport,
        garminSport: built.payload.sportType.sportTypeKey,
        mode: built.mode,
        estSeconds: built.estSeconds,
        payload: built.payload,
        hash: sha({ p: built.payload, date: s.date, mode: built.mode }),
      });
      if (settings.mode === 'structured' && built.mode === 'text' && s.steps.length === 0) {
        warnings.push(`${s.date} ${s.name}: keine strukturierten Schritte in OpenAthlete → als Text gesendet.`);
      }
    }
    for (const r of plan.races) {
      if (r.tooFar) {
        warnings.push(`${r.date} ${r.name}: Garmin nimmt Rennen erst ein Jahr vorher an → wird noch nicht angelegt.`);
        continue;
      }
      const payload = buildRace(r, settings);
      desiredRaces.set(r.sourceId, {
        sourceId: r.sourceId,
        date: r.date,
        name: payload.eventName,
        payload,
        hash: sha({ e: payload }),
      });
    }
    return { plan, desiredWorkouts, desiredRaces, warnings };
  }

  function diffPlan(state, desiredWorkouts, desiredRaces) {
    const actions = [];
    for (const [id, w] of desiredWorkouts) {
      const prev = state.workouts[id];
      if (!prev || !prev.workoutId) {
        actions.push({ type: 'create-workout', id, name: w.name, date: w.date, sport: w.garminSport, mode: w.mode });
      } else if (prev.hash !== w.hash || prev.mode !== w.mode) {
        actions.push({ type: 'update-workout', id, name: w.name, date: w.date, workoutId: prev.workoutId, mode: w.mode });
      } else if (prev.date !== w.date) {
        actions.push({ type: 'move-workout', id, name: w.name, date: w.date, from: prev.date, workoutId: prev.workoutId });
      } else if (prev.scheduleId == null) {
        actions.push({ type: 'schedule-workout', id, name: w.name, date: w.date, workoutId: prev.workoutId });
      }
    }
    for (const [id, prev] of Object.entries(state.workouts)) {
      if (!desiredWorkouts.has(id)) actions.push({ type: 'delete-workout', id, name: prev.name || '', date: prev.date || '', workoutId: prev.workoutId });
    }
    for (const [id, r] of desiredRaces) {
      const prev = state.races[id];
      if (!prev || !prev.eventId) actions.push({ type: 'create-race', id, name: r.name, date: r.date });
      else if (prev.hash !== r.hash || prev.date !== r.date) actions.push({ type: 'update-race', id, name: r.name, date: r.date, eventId: prev.eventId });
    }
    for (const [id, prev] of Object.entries(state.races)) {
      if (!desiredRaces.has(id)) actions.push({ type: 'delete-race', id, name: prev.name || '', date: prev.date || '', eventId: prev.eventId });
    }
    return actions;
  }

  // ----------------------------------------------------------------- Abgleich ausführen
  let running = false;

  async function executeAction(act, desired, state) {
    if (act.type === 'create-workout') {
      const w = desired.get(act.id);
      const res = await gateway('POST', '/workouts', { body: w.payload });
      const workoutId = res && res.workoutId;
      if (!workoutId) throw new PlanSyncError('garmin', 'Garmin hat keine Workout-ID zurückgegeben.');
      state.workouts[act.id] = { hash: w.hash, mode: w.mode, date: w.date, name: w.name, workoutId, scheduleId: null, updatedAt: new Date().toISOString() };
      saveState(state);
      const sch = await gateway('POST', `/workouts/${workoutId}/schedule`, { body: { date: w.date } });
      state.workouts[act.id].scheduleId = sch?.workoutScheduleId ?? null;
      saveState(state);
      return `angelegt (#${workoutId})`;
    }
    if (act.type === 'update-workout') {
      const w = desired.get(act.id);
      const prev = state.workouts[act.id];
      await gateway('PUT', `/workouts/${prev.workoutId}`, { body: w.payload });
      prev.hash = w.hash; prev.mode = w.mode; prev.name = w.name; prev.updatedAt = new Date().toISOString();
      saveState(state);
      if (prev.date !== w.date) {
        if (prev.scheduleId != null) await gateway('DELETE', `/scheduled-workouts/${prev.scheduleId}`);
        const sch = await gateway('POST', `/workouts/${prev.workoutId}/schedule`, { body: { date: w.date } });
        prev.date = w.date;
        prev.scheduleId = sch?.workoutScheduleId ?? null;
        saveState(state);
        return `geändert (#${prev.workoutId}, auf ${w.date} verschoben)`;
      }
      return `geändert (#${prev.workoutId})`;
    }
    if (act.type === 'move-workout') {
      const w = desired.get(act.id);
      const prev = state.workouts[act.id];
      if (prev.scheduleId != null) await gateway('DELETE', `/scheduled-workouts/${prev.scheduleId}`);
      const sch = await gateway('POST', `/workouts/${prev.workoutId}/schedule`, { body: { date: w.date } });
      prev.date = w.date;
      prev.scheduleId = sch?.workoutScheduleId ?? null;
      saveState(state);
      return `verschoben auf ${w.date} (#${prev.workoutId})`;
    }
    if (act.type === 'schedule-workout') {
      const w = desired.get(act.id);
      const prev = state.workouts[act.id];
      const sch = await gateway('POST', `/workouts/${prev.workoutId}/schedule`, { body: { date: w.date } });
      prev.scheduleId = sch?.workoutScheduleId ?? null;
      saveState(state);
      return `geplant (#${prev.workoutId})`;
    }
    if (act.type === 'delete-workout') {
      const prev = state.workouts[act.id];
      if (prev && prev.scheduleId != null) {
        try { await gateway('DELETE', `/scheduled-workouts/${prev.scheduleId}`); } catch { /* Termin schon weg */ }
      }
      if (prev && prev.workoutId) {
        try { await gateway('DELETE', `/workouts/${prev.workoutId}`); } catch (e) {
          if (e.code !== 'denied') throw e; // schon gelöscht → Zustand trotzdem aufräumen
        }
      }
      delete state.workouts[act.id];
      saveState(state);
      return 'entfernt';
    }
    if (act.type === 'create-race' || act.type === 'update-race') {
      const r = desired.get(act.id);
      const prev = state.races[act.id];
      if (prev && prev.eventId) {
        try { await gateway('DELETE', `/calendar-events/${prev.eventId}`); } catch { /* schon weg */ }
      }
      const res = await gateway('POST', '/calendar-events', { body: r.payload });
      state.races[act.id] = { hash: r.hash, date: r.date, name: r.name, eventId: res && res.id, updatedAt: new Date().toISOString() };
      saveState(state);
      return `${act.type === 'create-race' ? 'angelegt' : 'aktualisiert'} (#${res && res.id})`;
    }
    if (act.type === 'delete-race') {
      const prev = state.races[act.id];
      if (prev && prev.eventId) {
        try { await gateway('DELETE', `/calendar-events/${prev.eventId}`); } catch (e) {
          if (e.code !== 'denied') throw e;
        }
      }
      delete state.races[act.id];
      saveState(state);
      return 'entfernt';
    }
    return 'unbekannt';
  }

  async function runSync({ reason = 'manuell', dryRun = false } = {}) {
    if (running) return { busy: true, error: 'Es läuft bereits ein Abgleich.' };
    running = true;
    const startedAt = new Date().toISOString();
    const settings = loadSettings();
    const report = { reason, dryRun, startedAt, mode: settings.mode, horizonDays: settings.horizonDays, actions: [], warnings: [], errors: [], finishedAt: null };
    try {
      const { desiredWorkouts, desiredRaces, warnings, plan } = await computePlan(settings);
      report.warnings = warnings;
      report.today = plan.today;
      report.window = { from: plan.today, to: plan.horizonEnd };
      report.plannedSessions = plan.workouts.length;
      report.races = desiredRaces.size;
      const state = loadState();
      const getDesired = { get: (id) => desiredWorkouts.get(id) || desiredRaces.get(id) };
      const actions = diffPlan(state, desiredWorkouts, desiredRaces);
      if (dryRun) {
        report.actions = actions.map((a) => ({ ...a, result: 'würde ausgeführt' }));
      } else {
        for (const act of actions) {
          try {
            const result = await executeAction(act, getDesired, state);
            report.actions.push({ ...act, ok: true, result });
          } catch (e) {
            report.actions.push({ ...act, ok: false, result: e.message });
            report.errors.push(`${act.date || ''} ${act.name || act.id}: ${e.message}`.trim());
            if (e.code === 'auth' || e.code === 'gateway') break; // ohne Anmeldung/Gateway nicht weiterversuchen
          }
        }
        state.lastRun = startedAt;
        state.lastResult = { startedAt, finishedAt: new Date().toISOString(), reason, ok: report.errors.length === 0, actions: report.actions.length, errors: report.errors.slice(0, 5) };
        saveState(state);
      }
      report.finishedAt = new Date().toISOString();
      return report;
    } catch (e) {
      report.errors.push(e.message || String(e));
      report.finishedAt = new Date().toISOString();
      if (!dryRun) {
        const state = loadState();
        state.lastRun = startedAt;
        state.lastResult = { startedAt, finishedAt: report.finishedAt, reason, ok: false, actions: 0, errors: report.errors.slice(0, 5) };
        saveState(state);
      }
      return report;
    } finally {
      running = false;
    }
  }

  // ----------------------------------------------------------------- Scheduler
  let timer = null;
  let lastCheck = 0;
  let lastDaily = '';
  function scheduleNext(delayMs, fn) {
    if (timer) clearTimeout(timer);
    timer = setTimeout(async () => {
      try { await fn(); } catch (e) { console.error('Plan-Sync:', e.message); }
      arm();
    }, delayMs);
    if (timer.unref) timer.unref();
  }
  function startScheduler() {
    const tick = async () => {
      // Anmeldung warm halten: solange der Container läuft, bleibt die gespeicherte
      // OpenAthlete-Anmeldung gültig (Refresh-Token wird regelmäßig erneuert).
      if (storedAuth()) {
        try { await oaToken(); } catch { /* Ablauf wird beim nächsten Zugriff gemeldet */ }
      }
      const s = loadSettings();
      if (!s.enabled) return;
      const now = new Date();
      const hhmm = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
      const today = todayInTz();
      const dailyDue = hhmm >= s.dailyTime && lastDaily !== today;
      const periodicDue = Date.now() - lastCheck >= s.checkMinutes * 60 * 1000;
      if (!dailyDue && !periodicDue) return;
      if (!storedAuth()) return; // ohne OpenAthlete-Anmeldung nichts tun
      lastCheck = Date.now();
      if (dailyDue) lastDaily = today;
      const res = await runSync({ reason: dailyDue ? 'täglich' : 'alle ' + s.checkMinutes + ' min' });
      if (res && !res.busy) console.log(`Plan-Sync (${res.reason}): ${res.actions.length} Aktion(en), ${res.errors.length} Fehler`);
    };
    const arm = () => scheduleNext(60000, tick);
    arm();
  }

  // ----------------------------------------------------------------- Status
  function status() {
    const settings = loadSettings();
    const state = loadState();
    const auth = storedAuth();
    return {
      settings,
      auth: auth ? { connected: true, email: auth.email || '', savedAt: auth.savedAt || null } : { connected: false },
      busy: running,
      lastRun: state.lastRun,
      lastResult: state.lastResult,
      trackedWorkouts: Object.keys(state.workouts).length,
      trackedRaces: Object.keys(state.races).length,
      upcomingWorkouts: Object.values(state.workouts).filter((w) => w.date >= todayInTz()).sort((a, b) => (a.date < b.date ? -1 : 1)).map((w) => ({ date: w.date, name: w.name, mode: w.mode, workoutId: w.workoutId, scheduleId: w.scheduleId })),
      trackedRaceList: Object.values(state.races).sort((a, b) => (a.date < b.date ? -1 : 1)).map((r) => ({ date: r.date, name: r.name, eventId: r.eventId })),
      gatewayConfigured: !!gatewayToken(),
    };
  }

  return { status, loadSettings, saveSettings, runSync, startScheduler, saveLogin, oaToken };
}

module.exports = { createPlanSync };
