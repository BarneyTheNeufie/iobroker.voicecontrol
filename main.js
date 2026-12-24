'use strict';

const utils = require('@iobroker/adapter-core');

const DEFAULT_SCAN_PREFIXES = ['alias.0.', 'shelly.', 'sonoff.', 'tuya.', 'ham.', 'hs100.'];

// Nur fest bekannte Tuya-Schaltpunkte (alles andere von Tuya wird ignoriert!)
const KNOWN_TUYA_SWITCHES = {
    'tuya.0.47577037dc4f22601f0a.20': 'Treppenhaus LED',
    'tuya.0.bf1e819bc41999286ahwyz.20': 'Wohnzimmer LED Sofa',
    'tuya.0.bf62b4f4e839758467ne9r.20': 'Wohnzimmer LED',
    'tuya.0.bfd018c5e5ad03d09b6bhj.20': 'Küchenlampe',
    'tuya.0.bfd018c5e5ad03d09b6bhj.54': 'Küchenlampe Blau',
    'tuya.0.bfd018c5e5ad03d09b6bhj.63': 'Küchenlampe Weiß',
    'tuya.0.bf434496d5412dc474bapa.20': 'Flur Deckenleuchte',
    'tuya.0.bf434496d5412dc474bapa.54': 'Flur Deckenleuchte Blau',
    'tuya.0.bf434496d5412dc474bapa.63': 'Flur Deckenleuchte Weiß',
    'tuya.0.bf31c125f5061dc553zmaq.1': 'Kleine Flurlampe',
    'tuya.0.bfc783d7fd3a1c5c55xgxr.1': 'Terrasse Außenlicht',
};

/**
 * Strenger Filter: Lässt NUR echte Ein/Aus-Schaltaktoren durch.
 * Alles Unklare (Identify, Info, Update, Cloud, Timer, Reset, unbekannte Tuya-DPs) fliegt raus.
 */
function isStrictSwitchActuator(id, obj) {
    if (!obj || !obj.common) return false;
    const c = obj.common;

    if (c.type !== 'boolean' || c.write === false) return false;

    if (
        /(accessory-information|\.identify$|\.info\.|downloadscripts|\.update$|cloud|timer|reset|reboot|ota|led_enable|button|autooff|autoon|overtemp|overpower)/i.test(
            id
        )
    ) {
        return false;
    }

    if (id.startsWith('tuya.')) {
        return Object.prototype.hasOwnProperty.call(KNOWN_TUYA_SWITCHES, id);
    }
    if (id.startsWith('shelly.')) {
        return /\.Relay\d*\.Switch$/i.test(id);
    }
    if (id.startsWith('sonoff.')) {
        return /\.POWER\d*$/i.test(id);
    }
    if (id.startsWith('ham.')) {
        return /\.Switch\.On$/i.test(id);
    }
    if (id.startsWith('hs100.')) {
        return /\.state$/i.test(id);
    }
    if (id.startsWith('alias.0.')) {
        return /\.(Switch|Relay)$/i.test(id);
    }

    return false;
}

/**
 * Erzeugt einen sauberen, sprechbaren Gerätenamen.
 */
function generateSpokenName(id, obj) {
    if (Object.prototype.hasOwnProperty.call(KNOWN_TUYA_SWITCHES, id)) {
        return KNOWN_TUYA_SWITCHES[id];
    }

    let raw = '';
    if (obj && obj.common && obj.common.name) {
        raw =
            typeof obj.common.name === 'object'
                ? obj.common.name.de || obj.common.name.en || ''
                : String(obj.common.name);
    }

    if (!raw || /^(switch|power|on|state|relay\d*|1|20)$/i.test(raw.trim())) {
        const parts = id.split('.');
        raw = parts.length >= 2 ? parts[parts.length - 2] : id;
    }

    return raw
        .replace(/[_-]+/g, ' ')
        .replace(/#[a-f0-9]+#\d+/gi, '')
        .replace(/\b(power|switch|relay\d*|on|state)\b/gi, '')
        .replace(/\s+/g, ' ')
        .trim();
}

function toBool(val, fallback = true) {
    if (typeof val === 'boolean') return val;
    if (typeof val === 'number') return val !== 0;
    const s = String(val ?? '').trim().toLowerCase();
    if (['true', '1', 'ja', 'yes', 'an', 'ein', 'on'].includes(s)) return true;
    if (['false', '0', 'nein', 'no', 'aus', 'off'].includes(s)) return false;
    return fallback;
}

function safeParseArray(val) {
    if (!val) return [];
    if (Array.isArray(val)) return val;
    try {
        const parsed = JSON.parse(String(val));
        return Array.isArray(parsed) ? parsed : [];
    } catch {
        return [];
    }
}

function detectSmartIntent(normalizedCmd) {
    const tokens = normalizedCmd.split(/\s+/);
    if (tokens.some((t) => ['aus', 'ausschalten', 'off', 'stop', 'deaktivieren', 'dunkel'].includes(t))) {
        return 'off';
    }
    if (tokens.some((t) => ['toggle', 'umschalten', 'wechsel', 'wechseln'].includes(t))) {
        return 'toggle';
    }
    if (tokens.some((t) => ['an', 'ein', 'einschalten', 'on', 'start', 'aktivieren'].includes(t))) {
        return 'on';
    }
    return 'default';
}

class VoiceControl extends utils.Adapter {
    constructor(options) {
        super({ ...options, name: 'voicecontrol' });
        this.on('ready', this.onReady.bind(this));
        this.on('stateChange', this.onStateChange.bind(this));
        this.on('message', this.onMessage.bind(this));
        this.on('unload', this.onUnload.bind(this));
    }

    async onReady() {
        await this.ensureStates();
        await this.subscribeStatesAsync('command');

        // Einmaliges automatisches Aufräumen der alten 294 Auto-Müll-Zeilen (Tannenbaum bleibt!)
        const adapterObj = await this.getForeignObjectAsync(`system.adapter.${this.namespace}`);
        if (adapterObj && adapterObj.native && adapterObj.native.cleanupDoneV022 !== true) {
            const currentRules = Array.isArray(adapterObj.native.commandRules)
                ? adapterObj.native.commandRules
                : [];
            const cleanedRules = currentRules.filter(
                (r) => r && !String(r.comment || '').startsWith('Auto-Erkennung')
            );
            const removed = currentRules.length - cleanedRules.length;

            await this.extendForeignObjectAsync(`system.adapter.${this.namespace}`, {
                native: {
                    commandRules: cleanedRules,
                    cleanupDoneV022: true,
                },
            });

            this.log.info(
                `Einmalige Bereinigung: ${removed} alte Auto-Vorschläge entfernt, ${cleanedRules.length} eigene Regel(n) behalten. Adapter startet einmalig neu...`
            );
            return;
        }

        const rules = Array.isArray(this.config.commandRules) ? this.config.commandRules : [];
        const activeCount = rules.filter((r) => r && r.enabled === true).length;
        const inactiveCount = rules.length - activeCount;

        await this.setStateAsync(
            'discovery.summary',
            `${rules.length} Regeln gesamt (${activeCount} aktiv, ${inactiveCount} inaktiv)`,
            true
        );

        // KEIN Auto-Scan mehr beim Start!
        this.log.info(
            `VoiceControl (Manueller Scan + Strenger Filter) gestartet (${activeCount} aktiv, ${inactiveCount} inaktiv).`
        );
    }

    async ensureStates() {
        const states = [
            ['command', { name: 'Eingehender Sprachbefehl', type: 'string', role: 'text', read: true, write: true, def: '' }],
            ['lastMatched', { name: 'Zuletzt erkannter Befehl', type: 'string', role: 'text', read: true, write: false, def: '' }],
            ['status', { name: 'Status der letzten Auswertung', type: 'string', role: 'text', read: true, write: false, def: 'Bereit' }],
            ['lastError', { name: 'Letzter Fehler', type: 'string', role: 'text', read: true, write: false, def: '' }],
            ['discovery.ignored', { name: 'Ignorierte Geräte-IDs (optional)', type: 'string', role: 'json', read: true, write: true, def: '[]' }],
            ['discovery.summary', { name: 'Übersicht Geräte-Erkennung', type: 'string', role: 'text', read: true, write: false, def: '' }],
        ];

        await this.setObjectNotExistsAsync('discovery', {
            type: 'channel',
            common: { name: 'Geräte-Erkennung' },
            native: {},
        });

        for (const [id, common] of states) {
            await this.setObjectNotExistsAsync(id, { type: 'state', common, native: {} });
        }
    }

    /**
     * Manueller Scan über den Button in den Instanzeinstellungen (strenger Aktor-Filter).
     */
    async scanSwitchableDevices() {
        const prefixes =
            Array.isArray(this.config.scanPrefixes) && this.config.scanPrefixes.length > 0
                ? this.config.scanPrefixes
                : DEFAULT_SCAN_PREFIXES;

        const adapterObj = await this.getForeignObjectAsync(`system.adapter.${this.namespace}`);
        const currentRules = Array.isArray(adapterObj?.native?.commandRules)
            ? [...adapterObj.native.commandRules]
            : [];

        const ignored = safeParseArray((await this.getStateAsync('discovery.ignored'))?.val);
        const knownTargets = new Set([
            ...currentRules.map((r) => String(r?.targetId || '').trim()).filter(Boolean),
            ...ignored.map((id) => String(id || '').trim()).filter(Boolean),
        ]);

        const view = await this.getObjectViewAsync('system', 'state', {
            startkey: '',
            endkey: '\u9999',
        });

        let added = 0;

        for (const row of view.rows || []) {
            const id = row.id;
            const obj = row.value;
            if (!id || !obj) continue;
            if (!prefixes.some((p) => id.startsWith(p))) continue;
            if (knownTargets.has(id)) continue;
            if (!isStrictSwitchActuator(id, obj)) continue;

            const name = generateSpokenName(id, obj);
            if (!name || name.length < 2) continue;

            currentRules.push({
                enabled: false,
                phrases: name,
                matchType: 'contains',
                targetId: id,
                valueType: 'smart_switch',
                targetValue: 'true',
                comment: id.startsWith('alias.0.') ? 'Auto-Erkennung (Alias)' : 'Auto-Erkennung',
            });

            knownTargets.add(id);
            added++;
        }

        const activeCount = currentRules.filter((r) => r && r.enabled === true).length;
        const inactiveCount = currentRules.length - activeCount;

        if (added > 0) {
            await this.extendForeignObjectAsync(`system.adapter.${this.namespace}`, {
                native: { commandRules: currentRules },
            });
            this.log.info(
                `Manueller Scan: ${added} echte Schaltaktoren als inaktive Vorschläge hinzugefügt (gesamt: ${currentRules.length}).`
            );
        } else {
            this.log.info(
                `Manueller Scan: Keine neuen Schaltaktoren gefunden (${activeCount} aktiv, ${inactiveCount} inaktiv).`
            );
        }

        await this.setStateAsync(
            'discovery.summary',
            `${currentRules.length} Regeln gesamt (${activeCount} aktiv, ${inactiveCount} inaktiv, ${added} neu)`,
            true
        );

        return { added, total: currentRules.length, active: activeCount, inactive: inactiveCount };
    }

    /**
     * Löscht alle noch nicht angehakten (inaktiven) Auto-Vorschläge mit einem Klick.
     */
    async clearInactiveAutoRules() {
        const adapterObj = await this.getForeignObjectAsync(`system.adapter.${this.namespace}`);
        const currentRules = Array.isArray(adapterObj?.native?.commandRules)
            ? adapterObj.native.commandRules
            : [];

        const keptRules = currentRules.filter((r) => {
            if (!r) return false;
            const isAuto = String(r.comment || '').startsWith('Auto-Erkennung');
            const isActive = r.enabled === true;
            return !(isAuto && !isActive);
        });

        const removed = currentRules.length - keptRules.length;
        if (removed > 0) {
            await this.extendForeignObjectAsync(`system.adapter.${this.namespace}`, {
                native: { commandRules: keptRules },
            });
        }

        const activeCount = keptRules.filter((r) => r && r.enabled === true).length;
        const inactiveCount = keptRules.length - activeCount;

        await this.setStateAsync(
            'discovery.summary',
            `${keptRules.length} Regeln gesamt (${activeCount} aktiv, ${inactiveCount} inaktiv)`,
            true
        );

        this.log.info(`Bereinigung per Button: ${removed} inaktive Auto-Vorschläge gelöscht (${keptRules.length} behalten).`);
        return { removed, total: keptRules.length };
    }

    async onStateChange(id, state) {
        if (!state || state.ack) return;
        if (id !== `${this.namespace}.command`) return;

        const rawCmd = String(state.val || '').trim();
        if (!rawCmd) return;

        await this.handleVoiceCommand(rawCmd);
    }

    async handleVoiceCommand(rawCmd) {
        const normalized = rawCmd.toLowerCase().replace(/\s+/g, ' ').trim();
        await this.setStateAsync('lastError', '', true);

        const rules = Array.isArray(this.config.commandRules) ? this.config.commandRules : [];
        let executed = 0;

        for (const rule of rules) {
            if (!rule || rule.enabled !== true || !rule.targetId) continue;

            const phraseList = String(rule.phrases || '')
                .split(',')
                .map((p) => p.toLowerCase().replace(/\s+/g, ' ').trim())
                .filter(Boolean);

            if (phraseList.length === 0) continue;

            const isExact = rule.matchType === 'exact';
            const matched = phraseList.some((p) =>
                isExact ? normalized === p : normalized.includes(p)
            );

            if (!matched) continue;

            try {
                let valueToWrite;
                const vType = rule.valueType || 'smart_switch';

                if (vType === 'smart_switch') {
                    const intent = detectSmartIntent(normalized);
                    if (intent === 'on') {
                        valueToWrite = true;
                    } else if (intent === 'off') {
                        valueToWrite = false;
                    } else if (intent === 'toggle') {
                        const cur = await this.getForeignStateAsync(rule.targetId);
                        valueToWrite = !toBool(cur?.val, false);
                    } else {
                        valueToWrite = toBool(rule.targetValue, true);
                    }
                } else if (vType === 'boolean') {
                    valueToWrite = toBool(rule.targetValue, true);
                } else if (vType === 'number') {
                    const n = Number(String(rule.targetValue ?? '0').replace(',', '.'));
                    valueToWrite = Number.isNaN(n) ? 0 : n;
                } else {
                    valueToWrite = String(rule.targetValue ?? '');
                }

                await this.setForeignStateAsync(rule.targetId, valueToWrite, false);
                this.log.info(`Befehl "${rawCmd}" -> ${rule.targetId} = ${valueToWrite}`);
                executed++;
            } catch (err) {
                const msg = `Fehler beim Schalten von ${rule.targetId}: ${err.message}`;
                this.log.error(msg);
                await this.setStateAsync('lastError', msg, true);
            }
        }

        if (executed > 0) {
            await this.setStateAsync('lastMatched', rawCmd, true);
            await this.setStateAsync('status', `${executed} Regel(n) ausgeführt für "${rawCmd}"`, true);
        } else {
            await this.setStateAsync(
                'status',
                `Keine aktive Regel gefunden für "${rawCmd}" (Aktiv-Haken in den Instanzeinstellungen prüfen).`,
                true
            );
            this.log.info(`Sprachbefehl ignoriert (keine aktive Regel): "${rawCmd}"`);
        }
    }

    async onMessage(obj) {
        if (!obj || !obj.command) return;
        try {
            if (obj.command === 'rescan') {
                const res = await this.scanSwitchableDevices();
                const text =
                    res.added > 0
                        ? `${res.added} echte Schaltaktoren gefunden (gesamt: ${res.total}). Bitte kurz warten und F5 drücken.`
                        : `Keine neuen Schaltaktoren gefunden (${res.active} aktiv, ${res.inactive} inaktiv).`;

                if (obj.callback) {
                    this.sendTo(obj.from, obj.command, { result: text }, obj.callback);
                }
                return;
            }

            if (obj.command === 'clearInactiveAuto') {
                const res = await this.clearInactiveAutoRules();
                const text =
                    res.removed > 0
                        ? `${res.removed} inaktive Auto-Vorschläge gelöscht (${res.total} behalten). Bitte kurz warten und F5 drücken.`
                        : 'Keine inaktiven Auto-Vorschläge vorhanden.';

                if (obj.callback) {
                    this.sendTo(obj.from, obj.command, { result: text }, obj.callback);
                }
            }
        } catch (err) {
            this.log.error(`onMessage-Fehler (${obj.command}): ${err.message}`);
            if (obj.callback) {
                this.sendTo(obj.from, obj.command, { error: err.message }, obj.callback);
            }
        }
    }

    onUnload(callback) {
        try {
            callback();
        } catch {
            callback();
        }
    }
}

if (require.main !== module) {
    module.exports = (options) => new VoiceControl(options);
} else {
    new VoiceControl();
}