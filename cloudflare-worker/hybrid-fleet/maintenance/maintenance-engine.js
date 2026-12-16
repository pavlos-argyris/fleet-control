(function (root) {
  'use strict';

  const MAX_CATEGORIES = 100;
  const MAX_TIERS = 20;
  const MAX_KM = 2_000_000_000;
  const DEFAULT_WARN_KM = 500;
  const DEFAULT_URGENT_KM = 200;
  const DEFAULT_STALE_DAYS = 7;

  const LEGACY_DEFAULT_IDS = new Set(['filter', 'brakes', 'tyres', 'spark']);

  const BUILTIN_CATEGORIES = [
    {
      id: 'oil',
      name: 'Λάδια',
      builtIn: true,
      enabled: true,
      archived: false,
      terms: ['αλλαγή λαδιών', 'αλλαγη λαδιων', 'λάδι', 'λαδι', 'λιπαντικ', 'oil'],
      tiers: []
    },
    {
      id: 'major',
      name: 'Μεγάλο service',
      builtIn: true,
      enabled: true,
      archived: false,
      terms: ['μεγάλο service', 'μεγαλο service', 'μεγάλο σέρβις', 'μεγαλο σερβις', 'major service'],
      tiers: []
    }
  ];

  const DEFAULT_CENTRAL_CONFIG = {
    schemaVersion: 1,
    defaultHomeSort: 'alpha',
    mileageCheckStaleDays: DEFAULT_STALE_DAYS,
    categories: BUILTIN_CATEGORIES.map(c => ({ ...c, terms: [...c.terms], tiers: [] }))
  };

  function foldText(value) {
    return String(value ?? '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[\s\u00a0]+/gu, ' ')
      .trim();
  }

  function isOilTask(value) {
    const text = foldText(value);
    if (!text) return false;
    if (/(?:φιλτρ\S*\s+(?:λαδι|oil)|\boil\s+filter\b)/u.test(text)) return false;
    return /\b(?:ladi|oil|yamalube)\b|λαδι|λιπαντικ/u.test(text);
  }

  function parseDate(value) {
    if (value == null) return '';
    let s = String(value).trim();
    if (!s) return '';
    if (/^\d{4}-\d{2}-\d{2}T/.test(s)) s = s.slice(0, 10);
    const gr = s.match(/^(\d{1,2})[\/.](\d{1,2})[\/.](\d{4})$/);
    if (gr) s = gr[3] + '-' + gr[2].padStart(2, '0') + '-' + gr[1].padStart(2, '0');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return '';
    const d = new Date(s + 'T12:00:00Z');
    return Number.isFinite(d.getTime()) && d.toISOString().slice(0, 10) === s ? s : '';
  }

  function formatDateGr(ymd) {
    const clean = parseDate(ymd);
    if (!clean) return '';
    const [y, m, d] = clean.split('-');
    return `${d}/${m}/${y}`;
  }

  function athensToday(now = new Date()) {
    try {
      const parts = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Europe/Athens',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit'
      }).formatToParts(now);
      const map = Object.fromEntries(parts.map(p => [p.type, p.value]));
      if (map.year && map.month && map.day) return `${map.year}-${map.month}-${map.day}`;
    } catch {}
    return new Date(now.getTime() + 2 * 3600000).toISOString().slice(0, 10);
  }

  function diffDays(fromYmd, toYmd) {
    const a = parseDate(fromYmd);
    const b = parseDate(toYmd);
    if (!a || !b) return null;
    return Math.round((Date.parse(b + 'T12:00:00Z') - Date.parse(a + 'T12:00:00Z')) / 86400000);
  }

  const INITIAL_ENTRY_RE = /^αρχικ(?:η|ο|ες)\s+(?:ενδειξ\S*|καταχωρ\S*|εγγραφ\S*|τιμ\S*)/u;
  const ODOMETER_RESET_RE = /αλλαγ[ηή]\s+κοντ[εέ]ρ|αντικατ[αά]στασ[ηή]\s+κοντ[εέ]ρ|ν[εέ]ο\s+κοντ[εέ]ρ|μηδενισμ[οό]ς\s+(?:χλμ|κοντ[εέ]ρ|οδ[οό]μ)|odometer\s*(?:reset|replace\S*|swap|new)|cluster\s*replace\S*|speedometer\s*replace\S*/iu;

  function isNonNegInt(v) {
    return typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 && v <= MAX_KM;
  }

  function parseKm(value) {
    if (typeof value === 'number') {
      return Number.isSafeInteger(value) && value >= 0 && value <= MAX_KM ? value : null;
    }
    if (typeof value === 'string') {
      const trimmed = value.trim();
      if (!trimmed) return null;
      const n = Number(trimmed);
      return Number.isSafeInteger(n) && n >= 0 && n <= MAX_KM ? n : null;
    }
    return null;
  }

  function normalizeTierInput(raw) {
    const fromKm = raw?.fromKm === '' || raw?.fromKm == null ? 0 : Number(raw.fromKm);
    const toKm = raw?.toKm === '' || raw?.toKm === null || raw?.toKm === undefined ? null : Number(raw.toKm);
    const everyKm = raw?.everyKm === '' || raw?.everyKm == null ? 0 : Number(raw.everyKm);
    const everyDays = raw?.everyDays === '' || raw?.everyDays == null ? 0 : Number(raw.everyDays);
    const warnKm = raw?.warnKm === '' || raw?.warnKm == null ? 0 : Number(raw.warnKm);
    const warnDays = raw?.warnDays === '' || raw?.warnDays == null ? 0 : Number(raw.warnDays);
    return { fromKm, toKm, everyKm, everyDays, warnKm, warnDays };
  }

  function validateTiers(rawTiers) {
    if (!Array.isArray(rawTiers)) return { ok: false, tiers: [], errors: ['Οι κλίμακες πρέπει να είναι λίστα.'], gaps: [] };
    if (rawTiers.length > MAX_TIERS) {
      return { ok: false, tiers: [], errors: [`Μέγιστο ${MAX_TIERS} κλίμακες ανά κατηγορία.`], gaps: [] };
    }
    const errors = [];
    const normalized = rawTiers.map(normalizeTierInput);
    for (let i = 0; i < normalized.length; i++) {
      const t = normalized[i];
      if (!isNonNegInt(t.fromKm)) errors.push(`Κλίμακα ${i + 1}: μη έγκυρο «Από χλμ.».`);
      if (t.toKm !== null && !isNonNegInt(t.toKm)) errors.push(`Κλίμακα ${i + 1}: μη έγκυρο «Έως χλμ.».`);
      if (t.toKm !== null && isNonNegInt(t.fromKm) && t.toKm < t.fromKm) {
        errors.push(`Κλίμακα ${i + 1}: το «Έως χλμ.» πρέπει να είναι >= «Από χλμ.».`);
      }
      if (!isNonNegInt(t.everyKm)) errors.push(`Κλίμακα ${i + 1}: μη έγκυρος κύκλος χλμ.`);
      if (!Number.isSafeInteger(t.everyDays) || t.everyDays < 0 || t.everyDays > 36500) {
        errors.push(`Κλίμακα ${i + 1}: μη έγκυρο όριο ημερών.`);
      }
      if (!isNonNegInt(t.warnKm)) errors.push(`Κλίμακα ${i + 1}: μη έγκυρο όριο προειδοποίησης χλμ.`);
      if (!Number.isSafeInteger(t.warnDays) || t.warnDays < 0 || t.warnDays > 3650) {
        errors.push(`Κλίμακα ${i + 1}: μη έγκυρο όριο προειδοποίησης ημερών.`);
      }
    }
    if (errors.length) return { ok: false, tiers: [], errors, gaps: [] };

    const sorted = normalized.slice().sort((a, b) => a.fromKm - b.fromKm || ((a.toKm ?? Infinity) - (b.toKm ?? Infinity)));
    const gaps = [];
    for (let i = 0; i < sorted.length; i++) {
      const curr = sorted[i];
      if (curr.toKm === null && i !== sorted.length - 1) {
        errors.push('Το ανοιχτό άνω όριο επιτρέπεται μόνο στην τελευταία κλίμακα.');
      }
      if (i === 0 && curr.fromKm > 0) {
        gaps.push({ fromKm: 0, toKm: curr.fromKm - 1 });
      }
      if (i > 0) {
        const prev = sorted[i - 1];
        if (prev.toKm === null || curr.fromKm <= prev.toKm) {
          errors.push(`Επικάλυψη κλιμάκων (${prev.fromKm}–${prev.toKm ?? '∞'} και ${curr.fromKm}–${curr.toKm ?? '∞'}).`);
        } else if (curr.fromKm > prev.toKm + 1) {
          gaps.push({ fromKm: prev.toKm + 1, toKm: curr.fromKm - 1 });
        }
      }
    }
    return { ok: errors.length === 0, tiers: sorted, errors, gaps };
  }

  function normalizeCategory(raw) {
    const id = String(raw?.id || '').trim().slice(0, 80);
    const builtIn = id === 'oil' || id === 'major';
    const defaultCat = BUILTIN_CATEGORIES.find(c => c.id === id);
    const name = String(raw?.name || defaultCat?.name || '').trim().slice(0, 80);
    const termsRaw = Array.isArray(raw?.terms) ? raw.terms : (defaultCat?.terms || [name]);
    const terms = Array.from(new Set(termsRaw.map(t => String(t || '').trim().slice(0, 80)).filter(Boolean))).slice(0, 16);
    if (name && !terms.some(t => foldText(t) === foldText(name))) terms.unshift(name);
    const tierCheck = validateTiers(Array.isArray(raw?.tiers) ? raw.tiers : []);
    return {
      id,
      name,
      builtIn,
      enabled: raw?.enabled !== false,
      archived: raw?.archived === true,
      terms,
      tiers: tierCheck.ok ? tierCheck.tiers : [],
      _tierErrors: tierCheck.errors,
      _gaps: tierCheck.gaps
    };
  }

  function normalizeCentralConfig(raw) {
    const src = raw && typeof raw === 'object' ? raw : {};
    const defaultHomeSort = src.defaultHomeSort === 'priority' ? 'priority' : 'alpha';
    const staleRaw = Number(src.mileageCheckStaleDays);
    const mileageCheckStaleDays = Number.isSafeInteger(staleRaw) && staleRaw >= 1 && staleRaw <= 365
      ? staleRaw
      : DEFAULT_STALE_DAYS;
    const rawCats = Array.isArray(src.categories) ? src.categories : [];
    const byId = new Map();
    for (const builtin of BUILTIN_CATEGORIES) {
      byId.set(builtin.id, normalizeCategory(builtin));
    }
    for (const item of rawCats) {
      if (!item || typeof item !== 'object') continue;
      const id = String(item.id || '').trim();
      if (!id || LEGACY_DEFAULT_IDS.has(id)) continue;
      const norm = normalizeCategory(item);
      if (!norm.name) continue;
      byId.set(norm.id, {
        id: norm.id,
        name: norm.name,
        builtIn: norm.builtIn,
        enabled: norm.enabled,
        archived: norm.archived,
        terms: norm.terms,
        tiers: norm.tiers
      });
    }
    return {
      schemaVersion: 1,
      defaultHomeSort,
      mileageCheckStaleDays,
      categories: Array.from(byId.values()).slice(0, MAX_CATEGORIES)
    };
  }

  function validateCentralConfig(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return { ok: false, config: DEFAULT_CENTRAL_CONFIG, errors: ['Μη έγκυρες κεντρικές ρυθμίσεις.'], gapsByCategory: {} };
    }
    const errors = [];
    const defaultHomeSort = raw.defaultHomeSort === 'priority' ? 'priority' : 'alpha';
    const staleRaw = raw.mileageCheckStaleDays === undefined ? DEFAULT_STALE_DAYS : Number(raw.mileageCheckStaleDays);
    if (!Number.isSafeInteger(staleRaw) || staleRaw < 1 || staleRaw > 365) {
      errors.push('Το όριο ελέγχου χιλιομέτρων πρέπει να είναι 1 έως 365 ημέρες.');
    }
    const rawCats = Array.isArray(raw.categories) ? raw.categories : BUILTIN_CATEGORIES;
    if (rawCats.length > MAX_CATEGORIES) {
      errors.push(`Μέγιστο ${MAX_CATEGORIES} κατηγορίες συντήρησης.`);
    }
    const seenIds = new Set();
    const seenNames = new Set();
    const categories = [];
    const gapsByCategory = {};

    for (const item of rawCats) {
      if (!item || typeof item !== 'object') {
        errors.push('Μη έγκυρη κατηγορία.');
        continue;
      }
      const id = String(item.id || '').trim();
      if (!id || !/^[a-zA-Z0-9_-]{2,80}$/.test(id)) {
        errors.push('Μη έγκυρο αναγνωριστικό κατηγορίας.');
        continue;
      }
      if (seenIds.has(id)) {
        errors.push(`Διπλότυπο αναγνωριστικό κατηγορίας (${id}).`);
        continue;
      }
      seenIds.add(id);
      const name = String(item.name || '').trim();
      if (!name || name.length > 80) {
        errors.push('Το όνομα κατηγορίας πρέπει να έχει 1–80 χαρακτήρες.');
        continue;
      }
      const foldedName = foldText(name);
      if (item.archived !== true && seenNames.has(foldedName)) {
        errors.push(`Διπλότυπο όνομα κατηγορίας (${name}).`);
        continue;
      }
      if (item.archived !== true) seenNames.add(foldedName);

      const tierCheck = validateTiers(Array.isArray(item.tiers) ? item.tiers : []);
      if (!tierCheck.ok) {
        for (const err of tierCheck.errors) errors.push(`${name}: ${err}`);
      }
      if (tierCheck.gaps.length) gapsByCategory[id] = tierCheck.gaps;

      const termsRaw = Array.isArray(item.terms) ? item.terms : [name];
      const terms = Array.from(new Set(termsRaw.map(t => String(t || '').trim().slice(0, 80)).filter(Boolean))).slice(0, 16);
      if (!terms.some(t => foldText(t) === foldedName)) terms.unshift(name);

      categories.push({
        id,
        name,
        builtIn: id === 'oil' || id === 'major',
        enabled: item.enabled !== false,
        archived: item.archived === true,
        terms,
        tiers: tierCheck.tiers
      });
    }
    for (const builtin of BUILTIN_CATEGORIES) {
      if (!seenIds.has(builtin.id)) {
        categories.unshift({ ...builtin, terms: [...builtin.terms], tiers: [] });
      }
    }
    return {
      ok: errors.length === 0,
      config: { schemaVersion: 1, defaultHomeSort, mileageCheckStaleDays: staleRaw, categories },
      errors,
      gapsByCategory
    };
  }

  function validateBikeOverride(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return { ok: false, override: { overrides: {}, localCategories: [] }, errors: ['Μη έγκυρες τοπικές ρυθμίσεις.'] };
    }
    const errors = [];
    const overrides = {};
    if (raw.overrides && typeof raw.overrides === 'object' && !Array.isArray(raw.overrides)) {
      for (const [catId, entry] of Object.entries(raw.overrides)) {
        if (!/^[a-zA-Z0-9_-]{2,80}$/.test(catId)) {
          errors.push(`Μη έγκυρο ID εξαίρεσης: ${catId}`);
          continue;
        }
        if (!entry || entry.mode === 'central') continue;
        if (!['custom', 'disabled'].includes(entry.mode)) {
          errors.push(`Μη έγκυρη λειτουργία εξαίρεσης για ${catId}.`);
          continue;
        }
        if (entry.mode === 'disabled') {
          overrides[catId] = { mode: 'disabled', tiers: [] };
        } else {
          const check = validateTiers(Array.isArray(entry.tiers) ? entry.tiers : []);
          if (!check.ok) errors.push(...check.errors.map(e => `${catId}: ${e}`));
          overrides[catId] = { mode: 'custom', tiers: check.tiers };
        }
      }
    }
    const localCategories = [];
    const seen = new Set();
    for (const item of Array.isArray(raw.localCategories) ? raw.localCategories : []) {
      if (!item || typeof item !== 'object') continue;
      const id = String(item.id || '').trim();
      const name = String(item.name || '').trim();
      if (!id || !/^[a-zA-Z0-9_-]{2,80}$/.test(id) || seen.has(id) || !name || name.length > 80) {
        errors.push('Μη έγκυρη τοπική εργασία συντήρησης.');
        continue;
      }
      seen.add(id);
      const check = validateTiers(Array.isArray(item.tiers) ? item.tiers : []);
      if (!check.ok) errors.push(...check.errors.map(e => `${name}: ${e}`));
      const termsRaw = Array.isArray(item.terms) ? item.terms : [name];
      const terms = Array.from(new Set(termsRaw.map(t => String(t || '').trim().slice(0, 80)).filter(Boolean))).slice(0, 16);
      if (!terms.some(t => foldText(t) === foldText(name))) terms.unshift(name);
      localCategories.push({
        id,
        name,
        builtIn: false,
        local: true,
        enabled: item.enabled !== false,
        archived: item.archived === true,
        terms,
        tiers: check.tiers
      });
    }
    if (localCategories.length > MAX_CATEGORIES) {
      errors.push(`Μέγιστο ${MAX_CATEGORIES} τοπικές κατηγορίες.`);
    }
    return { ok: errors.length === 0, override: { overrides, localCategories }, errors };
  }

  function selectTier(tiers, currentKm) {
    if (!Array.isArray(tiers) || !tiers.length) return null;
    const km = parseKm(currentKm);
    if (km === null) return null;
    for (const tier of tiers) {
      if (km >= tier.fromKm && (tier.toKm === null || km <= tier.toKm)) return tier;
    }
    return null;
  }

  function isInitialServiceEntry(entry) {
    if (!entry || entry.type !== 'service') return false;
    if (entry.serviceLifecycle?.completion || entry.completion) return false;
    if (
      Array.isArray(entry.confirmedWork) &&
      entry.confirmedWork.some(w => Array.isArray(w?.provenance) && w.provenance.some(p => p?.source === 'invoice'))
    ) {
      return false;
    }
    const foldedNotes = foldText(entry.notes || '');
    if (foldedNotes) return INITIAL_ENTRY_RE.test(foldedNotes);
    const tasks = Array.isArray(entry.tasks)
      ? entry.tasks.map(t => (typeof t === 'string' ? foldText(t) : '')).filter(Boolean)
      : [];
    if (tasks.length > 0 && tasks.every(t => INITIAL_ENTRY_RE.test(t))) return true;
    return false;
  }

  function isConfirmedServiceEntry(entry) {
    if (!entry || entry.type !== 'service') return false;
    if (!parseDate(entry.date)) return false;
    const phase = entry.lifecycle || entry.serviceLifecycle?.phase || '';
    if (phase === 'cancelled') return false;
    if (phase === 'planned' || phase === 'in_workshop' || phase === 'received') {
      if (!entry.serviceLifecycle?.completion && !entry.completion) return false;
    }
    return true;
  }

  function entryConfirmedLabels(entry) {
    const labels = [];
    if (Array.isArray(entry.confirmedWork) && entry.confirmedWork.length) {
      for (const w of entry.confirmedWork) {
        if (typeof w?.label === 'string' && w.label.trim()) labels.push(w.label.trim());
      }
    }
    if (Array.isArray(entry.tasks)) {
      for (const t of entry.tasks) {
        if (typeof t === 'string' && t.trim()) labels.push(t.trim());
      }
    }
    return labels;
  }

  function entryMatchesCategory(entry, category) {
    if (!isConfirmedServiceEntry(entry)) return false;
    const manualFields = entry.manualFields || entry.serviceLifecycle?.manualFields || {};
    const labels = entryConfirmedLabels(entry);
    if (category.id === 'oil') {
      if (manualFields.oilChanged === true) return entry.oilChanged === true;
      if (entry.oilChanged === true) return true;
      return labels.some(isOilTask);
    }
    if (category.id === 'major') {
      if (manualFields.majorService === true) return entry.majorService === true;
      if (entry.majorService === true) return true;
      const majorTerms = category.terms?.length ? category.terms : ['μεγάλο service', 'μεγαλο service', 'major service'];
      return labels.some(label => {
        const folded = foldText(label);
        return majorTerms.some(term => folded.includes(foldText(term)));
      });
    }
    const terms = Array.isArray(category.terms) && category.terms.length ? category.terms : [category.name];
    return labels.some(label => {
      const folded = foldText(label);
      return terms.some(term => {
        const fTerm = foldText(term);
        return fTerm && folded.includes(fTerm);
      });
    });
  }

  function entryMatchesCategorySignal(entry, category) {
    if (!entry || entry.type !== 'service') return false;
    const manualFields = entry.manualFields || entry.serviceLifecycle?.manualFields || {};
    const labels = entryConfirmedLabels(entry);
    if (category.id === 'oil') {
      if (manualFields.oilChanged === true) return entry.oilChanged === true;
      if (entry.oilChanged === true) return true;
      return labels.some(isOilTask);
    }
    if (category.id === 'major') {
      if (manualFields.majorService === true) return entry.majorService === true;
      if (entry.majorService === true) return true;
      const majorTerms = category.terms?.length ? category.terms : ['μεγάλο service', 'μεγαλο service', 'major service'];
      return labels.some(label => {
        const folded = foldText(label);
        return majorTerms.some(term => folded.includes(foldText(term)));
      });
    }
    const terms = Array.isArray(category.terms) && category.terms.length ? category.terms : [category.name];
    return labels.some(label => {
      const folded = foldText(label);
      return terms.some(term => {
        const fTerm = foldText(term);
        return fTerm && folded.includes(fTerm);
      });
    });
  }

  function hasExplicitResetSignal(entry) {
    if (!entry) return false;
    if (ODOMETER_RESET_RE.test(foldText(entry.notes || ''))) return true;
    if (Array.isArray(entry.tasks) && entry.tasks.some(t => typeof t === 'string' && ODOMETER_RESET_RE.test(foldText(t)))) {
      return true;
    }
    if (Array.isArray(entry.kmAcknowledgments)) {
      for (const ack of entry.kmAcknowledgments) {
        if (ack && typeof ack.reason === 'string' && ODOMETER_RESET_RE.test(foldText(ack.reason))) return true;
      }
    }
    return false;
  }

  function findAcknowledgmentForPair(olderEntry, newerEntry) {
    const acks = Array.isArray(newerEntry?.kmAcknowledgments) ? newerEntry.kmAcknowledgments : [];
    if (!acks.length) return null;
    const olderId = String(olderEntry?.id || '');
    const newerId = String(newerEntry?.id || '');
    const olderDate = parseDate(olderEntry?.date);
    const newerDate = parseDate(newerEntry?.date);
    const olderKm = parseKm(olderEntry?.km);
    const newerKm = parseKm(newerEntry?.km);
    if (!olderId || !newerId || !olderDate || !newerDate || olderKm === null || newerKm === null) return null;
    const expectedSig = JSON.stringify([olderId, olderDate, olderKm, newerId, newerDate, newerKm]);
    for (const ack of acks) {
      if (!ack || typeof ack.signature !== 'string') continue;
      if (ack.signature === expectedSig) return ack;
      try {
        const parsed = JSON.parse(ack.signature);
        if (
          Array.isArray(parsed) &&
          parsed.length === 6 &&
          String(parsed[0]) === olderId &&
          parseDate(parsed[1]) === olderDate &&
          Number(parsed[2]) === olderKm &&
          String(parsed[3]) === newerId &&
          parseDate(parsed[4]) === newerDate &&
          Number(parsed[5]) === newerKm
        ) {
          return ack;
        }
      } catch {}
    }
    return null;
  }

  function findLatestExplicitReset(bike) {
    const history = Array.isArray(bike?.history) ? bike.history : [];
    const chronological = history
      .filter(e => {
        if (!e) return false;
        const phase = e.lifecycle || e.serviceLifecycle?.phase || '';
        if (phase === 'cancelled') return false;
        if (e.type === 'service' && isInitialServiceEntry(e)) return false;
        return Boolean(parseDate(e.date)) && parseKm(e.km) !== null;
      })
      .slice()
      .sort((a, b) =>
        parseDate(a.date).localeCompare(parseDate(b.date)) ||
        (parseKm(a.km) ?? 0) - (parseKm(b.km) ?? 0) ||
        String(a.createdAt || '').localeCompare(String(b.createdAt || '')) ||
        String(a.id || '').localeCompare(String(b.id || ''))
      );

    let runningMaxKm = null;
    let latestReset = null;
    for (const e of chronological) {
      const km = parseKm(e.km);
      const resetAck = Array.isArray(e.kmAcknowledgments) &&
        e.kmAcknowledgments.some(ack => ack && typeof ack.reason === 'string' && ODOMETER_RESET_RE.test(foldText(ack.reason)));
      if (hasExplicitResetSignal(e) && ((runningMaxKm !== null && km < runningMaxKm) || resetAck)) {
        latestReset = {
          entry: e,
          date: parseDate(e.date),
          km,
          prevMaxKm: runningMaxKm
        };
        runningMaxKm = km;
      } else {
        runningMaxKm = runningMaxKm === null ? km : Math.max(runningMaxKm, km);
      }
    }
    return latestReset;
  }

  function sortEntriesByDateDesc(entries) {
    return entries.slice().sort((a, b) =>
      parseDate(b.date).localeCompare(parseDate(a.date)) ||
      (parseKm(b.km) ?? -1) - (parseKm(a.km) ?? -1) ||
      String(b.createdAt || '').localeCompare(String(a.createdAt || '')) ||
      String(b.id || '').localeCompare(String(a.id || ''))
    );
  }

  function sortEntriesByKmDesc(entries) {
    return entries.slice().sort((a, b) =>
      (parseKm(b.km) ?? -1) - (parseKm(a.km) ?? -1) ||
      parseDate(b.date).localeCompare(parseDate(a.date)) ||
      String(b.createdAt || '').localeCompare(String(a.createdAt || '')) ||
      String(b.id || '').localeCompare(String(a.id || ''))
    );
  }

  function makeAnchor(fields) {
    return {
      entry: null,
      km: null,
      date: '',
      isBaseline: false,
      inferredFromBikeCard: false,
      kmUnusable: false,
      odometerReset: false,
      needsReview: false,
      reviewCode: '',
      reviewMessage: '',
      ...fields
    };
  }

  function hasUnconfirmedOrCancelledAt(history, category, targetKm) {
    if (targetKm === null) return false;
    return history.some(e =>
      e &&
      e.type === 'service' &&
      !isConfirmedServiceEntry(e) &&
      parseKm(e.km) === targetKm &&
      entryMatchesCategorySignal(e, category)
    );
  }

  function resolveCategoryAnchor(bike, category) {
    const history = Array.isArray(bike?.history) ? bike.history : null;
    const currentKm = parseKm(bike?.currentKm);

    if (!history) {
      if (category.id === 'oil') {
        const cardOilKm = parseKm(bike?.lastServiceKm);
        if (cardOilKm !== null && cardOilKm > 0) {
          return makeAnchor({ km: cardOilKm, date: '', inferredFromBikeCard: true });
        }
      }
      if (category.id === 'major' && bike?.hasMajorService) {
        const cardMajorKm = parseKm(bike?.lastMajorServiceKm);
        if (cardMajorKm !== null) {
          return makeAnchor({ km: cardMajorKm, date: '', inferredFromBikeCard: true });
        }
      }
      return makeAnchor({});
    }

    const matching = history.filter(entry => entryMatchesCategory(entry, category));
    const realEntries = matching.filter(entry => !isInitialServiceEntry(entry));
    const initialEntries = matching.filter(entry => isInitialServiceEntry(entry));

    if (realEntries.length === 0) {
      if (initialEntries.length > 0) {
        const sortedInit = initialEntries.slice().sort((a, b) =>
          (parseKm(b.km) ?? -1) - (parseKm(a.km) ?? -1) ||
          parseDate(b.date).localeCompare(parseDate(a.date)) ||
          String(b.createdAt || '').localeCompare(String(a.createdAt || '')) ||
          String(b.id || '').localeCompare(String(a.id || ''))
        );
        const init = sortedInit[0];
        // Never fabricate a calendar service date from an initial baseline entry.
        return makeAnchor({ entry: init, km: parseKm(init.km), date: '', isBaseline: true });
      }
      if (category.id === 'major' && bike?.hasMajorService) {
        const cardMajorKm = parseKm(bike?.lastMajorServiceKm);
        if (cardMajorKm !== null && !hasUnconfirmedOrCancelledAt(history, category, cardMajorKm)) {
          return makeAnchor({ km: cardMajorKm, date: '', inferredFromBikeCard: true });
        }
      }
      if (category.id === 'oil') {
        const cardOilKm = parseKm(bike?.lastServiceKm);
        if (cardOilKm !== null && cardOilKm > 0 && !hasUnconfirmedOrCancelledAt(history, category, cardOilKm)) {
          return makeAnchor({ km: cardOilKm, date: '', inferredFromBikeCard: true });
        }
      }
      return makeAnchor({});
    }

    let pool = realEntries;
    let odometerReset = false;
    const explicitReset = findLatestExplicitReset(bike);

    if (explicitReset) {
      const postReset = realEntries.filter(e => {
        const d = parseDate(e.date);
        const k = parseKm(e.km);
        if (d > explicitReset.date) return true;
        if (d === explicitReset.date) {
          return e.id === explicitReset.entry.id ||
            (k !== null && explicitReset.prevMaxKm !== null && k < explicitReset.prevMaxKm);
        }
        return false;
      });
      if (currentKm !== null && explicitReset.prevMaxKm !== null && currentKm >= explicitReset.prevMaxKm) {
        const chosen = sortEntriesByDateDesc(postReset.length ? postReset : realEntries)[0];
        return makeAnchor({
          entry: chosen,
          km: parseKm(chosen.km),
          date: parseDate(chosen.date),
          kmUnusable: true,
          odometerReset: true,
          needsReview: true,
          reviewCode: 'odometer_reset_mismatch',
          reviewMessage: 'Εντοπίστηκε αλλαγή/μηδενισμός κοντέρ, αλλά τα τρέχοντα χλμ. παραμένουν στην παλιά ένδειξη — απαιτείται έλεγχος.'
        });
      }
      if (postReset.length === 0) {
        const chosen = sortEntriesByDateDesc(realEntries)[0];
        return makeAnchor({
          entry: chosen,
          km: parseKm(chosen.km),
          date: parseDate(chosen.date),
          kmUnusable: true,
          odometerReset: true,
          needsReview: true,
          reviewCode: 'odometer_below_last_service',
          reviewMessage: 'Τα τρέχοντα χλμ. είναι χαμηλότερα από την τελευταία καταχωρισμένη εργασία μετά από αλλαγή κοντέρ — απαιτείται έλεγχος.'
        });
      }
      pool = postReset;
      odometerReset = true;
    } else if (currentKm !== null) {
      const above = realEntries.filter(e => {
        const k = parseKm(e.km);
        return k !== null && k > currentKm;
      });
      const within = realEntries.filter(e => {
        const k = parseKm(e.km);
        return k === null || k <= currentKm;
      });
      if (above.length > 0 && within.length === 0) {
        const chosen = sortEntriesByDateDesc(realEntries)[0];
        return makeAnchor({
          entry: chosen,
          km: parseKm(chosen.km),
          date: parseDate(chosen.date),
          kmUnusable: true,
          needsReview: true,
          reviewCode: 'odometer_below_last_service',
          reviewMessage: 'Τα τρέχοντα χλμ. είναι χαμηλότερα από τα χλμ. της τελευταίας εργασίας — απαιτείται έλεγχος οδομέτρου.'
        });
      }
      if (above.length > 0 && within.length > 0) {
        const latestAboveDate = parseDate(sortEntriesByDateDesc(above)[0]?.date);
        const afterAbove = within.filter(e => parseDate(e.date) >= latestAboveDate);
        if (afterAbove.length > 0) {
          pool = afterAbove;
          odometerReset = true;
        } else {
          const chosen = sortEntriesByDateDesc(realEntries)[0];
          return makeAnchor({
            entry: chosen,
            km: parseKm(chosen.km),
            date: parseDate(chosen.date),
            kmUnusable: true,
            needsReview: true,
            reviewCode: 'odometer_below_last_service',
            reviewMessage: 'Τα τρέχοντα χλμ. είναι χαμηλότερα από τη νεότερη καταχωρισμένη εργασία — απαιτείται έλεγχος.'
          });
        }
      }
    }

    const byDate = sortEntriesByDateDesc(pool)[0];
    const withKm = pool.filter(e => parseKm(e.km) !== null);
    const byKm = withKm.length ? sortEntriesByKmDesc(withKm)[0] : null;
    const byDateKm = parseKm(byDate?.km);
    const byKmKm = parseKm(byKm?.km);

    if (!byKm || byDate.id === byKm.id || byDateKm === null || byDateKm >= byKmKm) {
      return makeAnchor({
        entry: byDate,
        km: byDateKm,
        date: parseDate(byDate?.date),
        odometerReset
      });
    }

    // Date-vs-km inversion: parseDate(byDate.date) > parseDate(byKm.date) && byDateKm < byKmKm
    const isAcknowledged = Boolean(findAcknowledgmentForPair(byKm, byDate));
    let storedKm = null;
    if (category.id === 'oil') {
      const cardOil = parseKm(bike?.lastServiceKm);
      if (cardOil !== null) {
        if (cardOil > 0 || (byDateKm === 0 && Number(bike?.nextServiceKm) === Number(bike?.intervalKm))) {
          storedKm = cardOil;
        }
      }
    } else if (category.id === 'major' && bike?.hasMajorService) {
      storedKm = parseKm(bike?.lastMajorServiceKm);
    }

    if (storedKm !== null && storedKm === byDateKm && storedKm !== byKmKm) {
      return makeAnchor({
        entry: byDate,
        km: byDateKm,
        date: parseDate(byDate.date),
        odometerReset,
        needsReview: !isAcknowledged,
        reviewCode: isAcknowledged ? '' : 'chronology_km_date_mismatch',
        reviewMessage: isAcknowledged
          ? ''
          : `Ασυμφωνία ημερομηνίας/χιλιομέτρων (${formatDateGr(byDate.date)} · ${byDateKm.toLocaleString('el-GR')} χλμ. vs ${formatDateGr(byKm.date)} · ${byKmKm.toLocaleString('el-GR')} χλμ.) — ελέγξτε το ιστορικό.`
      });
    }

    if (storedKm !== null && storedKm === byKmKm) {
      return makeAnchor({
        entry: byKm,
        km: byKmKm,
        date: parseDate(byKm.date),
        odometerReset,
        needsReview: !isAcknowledged,
        reviewCode: isAcknowledged ? '' : 'chronology_km_date_mismatch',
        reviewMessage: isAcknowledged
          ? ''
          : `Νεότερη ημερομηνία (${formatDateGr(byDate.date)}) με χαμηλότερα χλμ. (${byDateKm.toLocaleString('el-GR')} χλμ.) από τον καταχωρισμένο κύκλο (${byKmKm.toLocaleString('el-GR')} χλμ.) — ελέγξτε την ημερομηνία στο ιστορικό.`
      });
    }

    if (byKmKm - byDateKm > 10000 && byDateKm < byKmKm * 0.5 && !isAcknowledged) {
      return makeAnchor({
        entry: byDate,
        km: byDateKm,
        date: parseDate(byDate.date),
        kmUnusable: true,
        needsReview: true,
        reviewCode: 'unresolved_km_date_conflict',
        reviewMessage: `Μεγάλη απόκλιση χιλιομέτρων μεταξύ ${formatDateGr(byKm.date)} (${byKmKm.toLocaleString('el-GR')} χλμ.) και ${formatDateGr(byDate.date)} (${byDateKm.toLocaleString('el-GR')} χλμ.) — απαιτείται έλεγχος.`
      });
    }

    return makeAnchor({
      entry: byKm,
      km: byKmKm,
      date: parseDate(byKm.date),
      odometerReset,
      needsReview: !isAcknowledged,
      reviewCode: isAcknowledged ? '' : 'chronology_km_date_mismatch',
      reviewMessage: isAcknowledged
        ? ''
        : `Νεότερη ημερομηνία (${formatDateGr(byDate.date)}) με χαμηλότερα χλμ. (${byDateKm.toLocaleString('el-GR')} χλμ.) από τα ${byKmKm.toLocaleString('el-GR')} χλμ. — ελέγξτε το ιστορικό.`
    });
  }

  function findLastCategoryEntry(bike, category) {
    const anchor = resolveCategoryAnchor(bike, category);
    if (anchor.entry) return anchor.entry;
    if (anchor.inferredFromBikeCard && anchor.km !== null) {
      return { km: anchor.km, date: '', inferredFromBikeCard: true };
    }
    return null;
  }

  function evaluateCategoryForBike(bike, category, effectiveConfig, todayAthens) {
    const currentKm = parseKm(bike?.currentKm);
    const tiers = Array.isArray(effectiveConfig.tiers) ? effectiveConfig.tiers : [];
    const source = effectiveConfig.source || 'central';
    const anchor = resolveCategoryAnchor(bike, category);
    const lastDate = parseDate(anchor.date);
    const lastKm = anchor.km;

    let activeTier = null;
    let uncovered = false;

    if (effectiveConfig.disabled) {
      return {
        id: category.id,
        name: category.name,
        builtIn: Boolean(category.builtIn),
        local: Boolean(category.local),
        legacy: Boolean(category.legacy),
        source: 'disabled',
        enabled: false,
        archived: Boolean(category.archived),
        lastDate,
        lastKm,
        activeTier: null,
        everyKm: 0,
        everyDays: 0,
        warnKm: 0,
        warnDays: 0,
        remainingKm: null,
        remainingDays: null,
        dueKm: null,
        dueDate: '',
        progressPct: 0,
        uncovered: false,
        unknown: false,
        kmStatus: null,
        daysStatus: null,
        triggerReason: 'none',
        isBaseline: Boolean(anchor.isBaseline),
        odometerReset: Boolean(anchor.odometerReset),
        needsReview: false,
        reviewCode: '',
        reviewMessage: '',
        status: 'no_limit',
        statusLabel: 'Απενεργοποιημένο'
      };
    }

    if (tiers.length > 0) {
      if (currentKm !== null) {
        activeTier = selectTier(tiers, currentKm);
        if (!activeTier) uncovered = true;
      }
    } else if (category.id === 'oil' && source === 'central' && Number(bike?.intervalKm) > 0) {
      activeTier = {
        fromKm: 0,
        toKm: null,
        everyKm: Math.round(Number(bike.intervalKm)),
        everyDays: 0,
        warnKm: DEFAULT_WARN_KM,
        warnDays: 0
      };
    } else if (
      category.id === 'major' &&
      source === 'central' &&
      (lastKm !== null || bike?.hasMajorService || (parseKm(bike?.nextMajorServiceKm) ?? 0) > 0 || (parseKm(bike?.majorServiceTargetKm) ?? 0) > 0)
    ) {
      const storedLast = parseKm(bike?.lastMajorServiceKm);
      const storedTarget = parseKm(bike?.nextMajorServiceKm) ?? parseKm(bike?.majorServiceTargetKm) ?? 0;
      const majorEveryKm = (storedLast !== null && storedTarget > storedLast) ? (storedTarget - storedLast) : 10000;
      activeTier = {
        fromKm: 0,
        toKm: null,
        everyKm: majorEveryKm,
        everyDays: 0,
        warnKm: DEFAULT_WARN_KM,
        warnDays: 0
      };
    }

    const everyKm = activeTier ? activeTier.everyKm : 0;
    const everyDays = activeTier ? activeTier.everyDays : 0;
    const warnKm = activeTier ? activeTier.warnKm : 0;
    const warnDays = activeTier ? activeTier.warnDays : 0;

    if (uncovered || (everyKm === 0 && everyDays === 0)) {
      return {
        id: category.id,
        name: category.name,
        builtIn: Boolean(category.builtIn),
        local: Boolean(category.local),
        legacy: Boolean(category.legacy),
        source,
        enabled: category.enabled !== false,
        archived: Boolean(category.archived),
        lastDate,
        lastKm,
        activeTier,
        everyKm: 0,
        everyDays: 0,
        warnKm: 0,
        warnDays: 0,
        remainingKm: null,
        remainingDays: null,
        dueKm: null,
        dueDate: '',
        progressPct: 0,
        uncovered,
        unknown: false,
        kmStatus: null,
        daysStatus: null,
        triggerReason: 'none',
        isBaseline: Boolean(anchor.isBaseline),
        odometerReset: Boolean(anchor.odometerReset),
        needsReview: false,
        reviewCode: '',
        reviewMessage: '',
        status: 'no_limit',
        statusLabel: uncovered ? 'Εκτός κλίμακας' : 'Χωρίς όριο'
      };
    }

    let kmStatus = null;
    let remainingKm = null;
    let dueKm = null;
    let kmProgress = 0;
    let needsReview = Boolean(anchor.needsReview);
    let reviewCode = anchor.reviewCode || '';
    let reviewMessage = anchor.reviewMessage || '';

    if (everyKm > 0) {
      if (anchor.kmUnusable || currentKm === null || lastKm === null) {
        kmStatus = 'unknown';
      } else if (currentKm < lastKm) {
        kmStatus = 'unknown';
        needsReview = true;
        if (!reviewCode) reviewCode = 'odometer_below_last_service';
        if (!reviewMessage) {
          reviewMessage = 'Τα τρέχοντα χλμ. είναι χαμηλότερα από την τελευταία εργασία — απαιτείται έλεγχος.';
        }
      } else {
        dueKm = lastKm + everyKm;
        remainingKm = dueKm - currentKm;
        kmProgress = Math.max(0, Math.min(100, Math.round(((currentKm - lastKm) / everyKm) * 100)));
        if (remainingKm <= 0) kmStatus = 'overdue';
        else if (warnKm > 0 && remainingKm <= warnKm) kmStatus = 'soon';
        else kmStatus = 'ok';
      }
    }

    let daysStatus = null;
    let remainingDays = null;
    let dueDate = '';
    let daysProgress = 0;
    if (everyDays > 0) {
      const today = parseDate(todayAthens) || athensToday();
      if (!lastDate || !today) {
        daysStatus = 'unknown';
      } else {
        const elapsed = diffDays(lastDate, today);
        remainingDays = everyDays - elapsed;
        daysProgress = Math.max(0, Math.min(100, Math.round((elapsed / everyDays) * 100)));
        const dueDt = new Date(Date.parse(lastDate + 'T12:00:00Z') + everyDays * 86400000);
        dueDate = dueDt.toISOString().slice(0, 10);
        if (remainingDays <= 0) daysStatus = 'overdue';
        else if (warnDays > 0 && remainingDays <= warnDays) daysStatus = 'soon';
        else daysStatus = 'ok';
      }
    }

    let status;
    if (kmStatus === 'overdue' || daysStatus === 'overdue') status = 'overdue';
    else if (kmStatus === 'soon' || daysStatus === 'soon') status = 'soon';
    else if ((everyKm > 0 && kmStatus === 'unknown') || (everyDays > 0 && daysStatus === 'unknown')) status = 'unknown';
    else status = 'ok';

    let triggerReason = 'none';
    if (status === 'overdue') {
      triggerReason = kmStatus === 'overdue' && daysStatus === 'overdue' ? 'both'
        : (daysStatus === 'overdue' ? 'days' : 'km');
    } else if (status === 'soon') {
      triggerReason = kmStatus === 'soon' && daysStatus === 'soon' ? 'both'
        : (daysStatus === 'soon' ? 'days' : 'km');
    } else if (status === 'unknown') {
      triggerReason = needsReview ? 'review' : 'unknown';
    } else if (status === 'ok') {
      triggerReason = everyKm > 0 ? 'km' : (everyDays > 0 ? 'days' : 'none');
    }

    const statusLabel = status === 'overdue' ? 'Εκπρόθεσμο'
      : status === 'soon' ? 'Πλησιάζει'
      : status === 'unknown' ? (needsReview ? 'Προς έλεγχο' : 'Άγνωστο')
      : 'Εντάξει';

    const progressPct = status === 'overdue' ? 100 : status === 'unknown' ? 0 : Math.max(kmProgress, daysProgress);

    return {
      id: category.id,
      name: category.name,
      builtIn: Boolean(category.builtIn),
      local: Boolean(category.local),
      legacy: Boolean(category.legacy),
      source,
      enabled: category.enabled !== false,
      archived: Boolean(category.archived),
      lastDate,
      lastKm,
      activeTier,
      everyKm,
      everyDays,
      warnKm,
      warnDays,
      remainingKm,
      remainingDays,
      dueKm,
      dueDate,
      progressPct,
      uncovered: false,
      unknown: status === 'unknown',
      kmStatus,
      daysStatus,
      triggerReason,
      isBaseline: Boolean(anchor.isBaseline),
      odometerReset: Boolean(anchor.odometerReset),
      needsReview,
      reviewCode,
      reviewMessage,
      status,
      statusLabel
    };
  }

  function evaluateBikeMaintenance(bike, centralConfig, bikeOverride, todayAthens) {
    const central = normalizeCentralConfig(centralConfig);
    const override = bikeOverride && typeof bikeOverride === 'object' ? bikeOverride : { overrides: {}, localCategories: [] };
    const overridesMap = override.overrides && typeof override.overrides === 'object' ? override.overrides : {};
    const localCategories = Array.isArray(override.localCategories) ? override.localCategories : [];
    const today = parseDate(todayAthens) || athensToday();

    const results = [];
    const evaluatedIds = new Set();

    for (const cat of central.categories) {
      if (cat.archived || (!cat.enabled && !cat.builtIn)) continue;
      evaluatedIds.add(cat.id);
      const ov = overridesMap[cat.id];
      if (ov?.mode === 'disabled') {
        results.push(evaluateCategoryForBike(bike, cat, { disabled: true, source: 'override', tiers: [] }, today));
      } else if (ov?.mode === 'custom') {
        results.push(evaluateCategoryForBike(bike, cat, { source: 'override', tiers: ov.tiers || [] }, today));
      } else if (!cat.enabled) {
        results.push(evaluateCategoryForBike(bike, cat, { disabled: true, source: 'central', tiers: [] }, today));
      } else {
        results.push(evaluateCategoryForBike(bike, cat, { source: 'central', tiers: cat.tiers || [] }, today));
      }
    }

    for (const localCat of localCategories) {
      if (localCat.archived || localCat.enabled === false) continue;
      evaluatedIds.add(localCat.id);
      results.push(evaluateCategoryForBike(bike, { ...localCat, local: true }, { source: 'local', tiers: localCat.tiers || [] }, today));
    }

    // Preserve any legacy per-bike plans with active non-zero limits for review without creating defaults
    for (const legacy of Array.isArray(bike?.maintenancePlans) ? bike.maintenancePlans : []) {
      if (!legacy || !legacy.id || evaluatedIds.has(legacy.id)) continue;
      const km = Math.max(0, Math.round(Number(legacy.km) || 0));
      const days = Math.max(0, Math.round(Number(legacy.days) || 0));
      if (km === 0 && days === 0) continue;
      evaluatedIds.add(legacy.id);
      const cat = {
        id: String(legacy.id),
        name: String(legacy.name || legacy.id),
        builtIn: false,
        legacy: true,
        enabled: true,
        archived: false,
        terms: Array.isArray(legacy.terms) ? legacy.terms : [String(legacy.name || '')]
      };
      const tier = {
        fromKm: 0,
        toKm: null,
        everyKm: km,
        everyDays: days,
        warnKm: km > 0 ? Math.min(DEFAULT_WARN_KM, Math.max(100, Math.round(km * 0.2))) : 0,
        warnDays: days > 0 ? Math.min(14, Math.max(3, Math.round(days * 0.15))) : 0
      };
      results.push(evaluateCategoryForBike(bike, cat, { source: 'legacy_plan', tiers: [tier] }, today));
    }

    return results;
  }

  function evaluateMileageCheck(bike, centralConfig, now = new Date()) {
    const central = normalizeCentralConfig(centralConfig);
    const thresholdDays = central.mileageCheckStaleDays;
    const lastCheckedDate = parseDate(bike?.lastCheckedAt);
    if (!lastCheckedDate) {
      return {
        unknown: true,
        stale: true,
        ageDays: null,
        thresholdDays,
        lastCheckedDate: '',
        label: 'Δεν έχει καταχωριστεί έλεγχος'
      };
    }
    const today = athensToday(now);
    const ageDays = diffDays(lastCheckedDate, today);
    const stale = ageDays !== null && ageDays >= thresholdDays;
    return {
      unknown: false,
      stale,
      ageDays,
      thresholdDays,
      lastCheckedDate,
      label: `Τελευταίος έλεγχος ${formatDateGr(lastCheckedDate)}`
    };
  }

  function severityRank(status) {
    if (status === 'overdue') return 0;
    if (status === 'urgent') return 1;
    if (status === 'soon') return 2;
    if (status === 'ok') return 3;
    if (status === 'unknown') return 4;
    return 5;
  }

  function evaluateBikeSummary(bike, centralConfig, bikeOverride, todayAthens, now = new Date()) {
    const items = evaluateBikeMaintenance(bike, centralConfig, bikeOverride, todayAthens);
    const mileageCheck = evaluateMileageCheck(bike, centralConfig, now);
    const active = items.filter(it => it.enabled && !it.archived && it.status !== 'no_limit');
    const ranked = active.slice().sort((a, b) => {
      const ra = severityRank(a.status);
      const rb = severityRank(b.status);
      if (ra !== rb) return ra - rb;
      if (a.triggerReason === 'days' && b.triggerReason === 'days') {
        const da = a.remainingDays ?? Infinity;
        const db = b.remainingDays ?? Infinity;
        if (da !== db) return da - db;
      }
      const ka = a.remainingKm ?? Infinity;
      const kb = b.remainingKm ?? Infinity;
      if (ka !== kb) return ka - kb;
      const da = a.remainingDays ?? Infinity;
      const db = b.remainingDays ?? Infinity;
      if (da !== db) return da - db;
      if (a.id === 'oil' && b.id !== 'oil') return -1;
      if (b.id === 'oil' && a.id !== 'oil') return 1;
      return a.name.localeCompare(b.name, 'el');
    });

    const primary = ranked[0] || items.find(i => i.id === 'oil') || items[0] || null;
    let statusKey = primary ? primary.status : 'unknown';
    if (statusKey === 'no_limit') statusKey = 'unknown';
    if (
      statusKey === 'soon' &&
      primary?.kmStatus === 'soon' &&
      primary?.remainingKm != null &&
      primary.remainingKm > 0 &&
      primary.remainingKm <= DEFAULT_URGENT_KM
    ) {
      statusKey = 'urgent';
    }

    const primaryNeedsReview = Boolean(primary?.needsReview);
    const reviewItem = primary?.needsReview ? primary : (active.find(it => it.needsReview) || null);
    const needsReview = Boolean(reviewItem);
    const statusLabel = statusKey === 'overdue' ? 'Εκπρόθεσμο'
      : statusKey === 'urgent' ? 'Άμεσα'
      : statusKey === 'soon' ? 'Πλησιάζει'
      : statusKey === 'ok' ? 'Εντάξει'
      : primaryNeedsReview ? 'Προς έλεγχο' : 'Δεν έχει καταχωριστεί';

    const history = Array.isArray(bike?.history) ? bike.history : [];
    const workshopPhase = history.some(e => e.type === 'service' && (e.workshopPhase === 'in_workshop' || e.serviceLifecycle?.phase === 'in_workshop'))
      ? 'in_workshop'
      : history.some(e => e.type === 'service' && (e.workshopPhase === 'received' || e.serviceLifecycle?.phase === 'received'))
        ? 'received'
        : (bike?.workshopPhase || '');

    return {
      statusKey,
      statusLabel,
      remainingKm: primary?.remainingKm ?? null,
      remainingDays: primary?.remainingDays ?? null,
      progressPct: primary?.progressPct ?? 0,
      primaryCategoryId: primary?.id || '',
      primaryCategoryName: primary?.name || '',
      primaryTriggerReason: primary?.triggerReason || 'none',
      primaryKmStatus: primary?.kmStatus || null,
      primaryDaysStatus: primary?.daysStatus || null,
      needsReview,
      primaryNeedsReview,
      reviewCode: reviewItem?.reviewCode || '',
      reviewMessage: reviewItem?.reviewMessage || '',
      items,
      mileageCheck,
      workshopPhase,
      hasWorkshop: workshopPhase === 'in_workshop' || workshopPhase === 'received'
    };
  }

  function summaryForBike(bike, centralConfig, overrides, todayAthens, now) {
    const ov = (overrides && overrides[bike.id]) || bike.maintenanceOverride;
    return Array.isArray(bike.history)
      ? evaluateBikeSummary(bike, centralConfig, ov, todayAthens, now)
      : (bike.maintenanceSummary || evaluateBikeSummary(bike, centralConfig, ov, todayAthens, now));
  }

  function summarizeFleet(bikes, centralConfig, overridesByBikeId, todayAthens, now = new Date()) {
    const list = Array.isArray(bikes) ? bikes : [];
    const overrides = overridesByBikeId || {};
    let total = 0, okCount = 0, attentionCount = 0, overdueCount = 0, unknownCount = 0, reviewCount = 0, staleMileageCount = 0;
    for (const bike of list) {
      total++;
      const summary = summaryForBike(bike, centralConfig, overrides, todayAthens, now);
      if (summary.statusKey === 'overdue') overdueCount++;
      else if (summary.statusKey === 'soon' || summary.statusKey === 'urgent') attentionCount++;
      else if (summary.statusKey === 'ok') okCount++;
      else unknownCount++;
      if (summary.needsReview) reviewCount++;
      if (summary.mileageCheck?.stale) staleMileageCount++;
    }
    return { total, okCount, attentionCount, overdueCount, unknownCount, reviewCount, staleMileageCount };
  }

  function sortBikes(bikes, sortMode, centralConfig, overridesByBikeId, todayAthens) {
    const list = (Array.isArray(bikes) ? bikes : []).slice();
    const overrides = overridesByBikeId || {};
    return list.sort((a, b) => {
      if (sortMode === 'priority') {
        const sa = summaryForBike(a, centralConfig, overrides, todayAthens);
        const sb = summaryForBike(b, centralConfig, overrides, todayAthens);
        const ra = severityRank(sa.statusKey);
        const rb = severityRank(sb.statusKey);
        if (ra !== rb) return ra - rb;
        if (sa.primaryTriggerReason === 'days' && sb.primaryTriggerReason === 'days') {
          const da = sa.remainingDays ?? Infinity;
          const db = sb.remainingDays ?? Infinity;
          if (da !== db) return da - db;
        }
        const ka = sa.remainingKm ?? Infinity;
        const kb = sb.remainingKm ?? Infinity;
        if (ka !== kb) return ka - kb;
        const da = sa.remainingDays ?? Infinity;
        const db = sb.remainingDays ?? Infinity;
        if (da !== db) return da - db;
      }
      return String(a.name || '').localeCompare(String(b.name || ''), 'el', { numeric: true }) ||
        String(a.id || '').localeCompare(String(b.id || ''));
    });
  }

  root.FleetMaintenanceEngine = Object.freeze({
    BUILTIN_CATEGORIES,
    DEFAULT_CENTRAL_CONFIG,
    LEGACY_DEFAULT_IDS,
    DEFAULT_WARN_KM,
    DEFAULT_URGENT_KM,
    DEFAULT_STALE_DAYS,
    foldText,
    isOilTask,
    parseDate,
    parseKm,
    formatDateGr,
    athensToday,
    diffDays,
    validateTiers,
    normalizeCentralConfig,
    validateCentralConfig,
    validateBikeOverride,
    selectTier,
    isInitialServiceEntry,
    isConfirmedServiceEntry,
    entryMatchesCategory,
    resolveCategoryAnchor,
    evaluateCategoryForBike,
    evaluateBikeMaintenance,
    evaluateMileageCheck,
    evaluateBikeSummary,
    summarizeFleet,
    sortBikes
  });
})(globalThis);
