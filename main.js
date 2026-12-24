'use strict';

const utils = require('@iobroker/adapter-core');

const DEFAULT_SCAN_PREFIXES = ['alias.0.', 'shelly.', 'sonoff.', 'tuya.', 'ham.', 'hs100.'];
const SWITCH_SUFFIX_RE = /\.(switch|power|relay\d*\.switch|switch\.on|on|state)$/i;

/**
 * Erzeugt einen sauberen, sprechbaren Gerätenamen aus common.name oder Objekt-ID.
 */
function generateSpokenName(id, obj) {
    let raw = '';
    if (obj && obj.common && obj.common.name) {
        raw =
            typeof obj.common.name === 'object'
                ? obj.common.name.de || obj.common.name.en || ''
                : String(obj.common.name);
    }

    // Fallback: vorletztes Segment der ID nutzen (z. B. Wandlampe aus alias.0.Wohnzimmer.Wandlampe.Switch)
    if (!raw || /^(switch|power|on|state|relay\d*|1|20)$/i.test(raw.trim())) {
        const parts = id.split('.');
        raw = parts.length >= 2 ? parts[parts.length - 2] : id;
    }

    return raw
        .replace(/[_-]+/g, ' ')
        .replace(/#[a-f0-9]+#\d+/gi, '') // Shelly-IDs entfernen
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

/**
 * Erkennt aus einem Sprachbefehl, ob ein smart_switch ein-, aus- oder umgeschaltet werden soll.
 */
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

        this.log.info(`VoiceControl gestartet und lauscht auf ${this.namespace}.command`);

        if (this.config.autoScanOnStart !== false) {
            try {
                await this.scanSwitchableDevices();
            } catch (err) {
                const msg = `Fehler beim Geräte-Scan: ${err.message}`;
                this.log.error(msg);
                await this.setStateAsync('lastError', msg, true);
            }
        }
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
     * Scannt alle schaltbaren booleschen Datenpunkte und trägt neue Geräte als
     * DEAKTIVIERTE Zeilen (enabled: false) direkt in native.commandRules ein.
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
            if (!id || !obj || !obj.common) continue;
            if (!prefixes.some((p) => id.startsWith(p))) continue;
            if (knownTargets.has(id)) continue;

            const c = obj.common;
            const role = String(c.role || '').toLowerCase();
            const isSwitchable =
                c.type === 'boolean' &&
                c.write !== false &&
                (role.startsWith('switch') || role === 'button' || SWITCH_SUFFIX_RE.test(id));

            if (!isSwitchable) continue;

            const name = generateSpokenName(id, obj);
            if (!name || name.length < 2) continue;

            currentRules.push({
                enabled: false,             // Aktiv-Haken ist standardmäßig AUS!
                phrases: name,              // z. B. "Steckdose Heizung Mansarde"
                matchType: 'contains',      // "Enthält"
                targetId: id,               // erkannter Schalt-Datenpunkt
                valueType: 'smart_switch',  // "Smart (an/aus/Toggle)"
                targetValue: 'true',
                comment: id.startsWith('alias.0.') ? 'Auto-Erkennung (Alias)' : 'Auto-Erkennung',
            });

            knownTargets.add(id);
            added++;
        }

        const activeCount = currentRules.filter((r) => r && r.enabled === true).length;
        const inactiveCount = currentRules.length - activeCount;

        // Nur in system.adapter speichern, wenn wirklich neue Geräte dazugekommen sind (verhindert Neustart-Schleife!)
        if (added > 0) {
            await this.extendForeignObjectAsync(`system.adapter.${this.namespace}`, {
                native: {
                    commandRules: currentRules,
                },
            });
            this.log.info(
                `Voice-Discovery: ${added} neue Geräte als inaktive Zeilen in die Instanzeinstellungen übernommen (gesamt: ${currentRules.length}).`
            );
        } else {
            this.log.info(
                `Voice-Discovery: Keine neuen Geräte gefunden (${activeCount} aktiv, ${inactiveCount} inaktiv in den Instanzeinstellungen).`
            );
        }

        await this.setStateAsync(
            'discovery.summary',
            `${currentRules.length} Regeln gesamt (${activeCount} aktiv, ${inactiveCount} inaktiv, ${added} neu)`,
            true
        );

        return { added, total: currentRules.length, active: activeCount, inactive: inactiveCount };
    }

    async onStateChange(id, state) {
        if (!state || state.ack) return;
        if (id !== `${this.namespace}.command`) return;

        const rawCmd = String(state.val || '').trim();
        if (!rawCmd) return;

        await this.handleVoiceCommand(rawCmd);
    }

    /**
     * Wertet ausschließlich AKTIVE Zeilen (enabled === true) aus den Instanzeinstellungen (commandRules) aus.
     */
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
                if (obj.callback) this.sendTo(obj.from, obj.command, { ok: true, ...res }, obj.callback);
            }
        } catch (err) {
            this.log.error(`onMessage-Fehler (${obj.command}): ${err.message}`);
            if (obj.callback) this.sendTo(obj.from, obj.command, { ok: false, error: err.message }, obj.callback);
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