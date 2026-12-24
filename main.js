'use strict';

const utils = require('@iobroker/adapter-core');

const DEFAULT_SCAN_PREFIXES = ['alias.0.', 'shelly.', 'sonoff.', 'tuya.', 'ham.', 'hs100.'];
const SWITCH_SUFFIX_RE = /\.(switch|power|relay0\.switch|switch\.on|on|state)$/i;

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
    if (!raw || /^(switch|power|on|state|relay|1|20)$/i.test(raw.trim())) {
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

/**
 * Parst einen JSON-String aus einem Datenpunkt sicher zu einem Array.
 */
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

        this.log.info(`VoiceControl v0.2.1 gestartet und lauscht auf ${this.namespace}.command`);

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
            ['discovery.suggestions', { name: 'Unbestätigte Geräte-Vorschläge (INAKTIV)', type: 'string', role: 'json', read: true, write: true, def: '[]' }],
            ['discovery.approved', { name: 'Manuell übernommene Schaltregeln (AKTIV)', type: 'string', role: 'json', read: true, write: true, def: '[]' }],
            ['discovery.ignored', { name: 'Ignorierte Geräte-IDs', type: 'string', role: 'json', read: true, write: true, def: '[]' }],
            ['discovery.summary', { name: 'Übersicht Geräte-Erkennung', type: 'string', role: 'text', read: true, write: false, def: '' }],
        ];

        await this.setObjectNotExistsAsync('discovery', {
            type: 'channel',
            common: { name: 'Geräte-Erkennung (Vorschläge & Freigaben)' },
            native: {},
        });

        for (const [id, common] of states) {
            await this.setObjectNotExistsAsync(id, { type: 'state', common, native: {} });
        }
    }

    /**
     * Scannt alle schaltbaren booleschen Datenpunkte und legt neue als INAKTIVE Vorschläge an.
     */
    async scanSwitchableDevices() {
        const prefixes =
            Array.isArray(this.config.scanPrefixes) && this.config.scanPrefixes.length > 0
                ? this.config.scanPrefixes
                : DEFAULT_SCAN_PREFIXES;

        const approved = safeParseArray((await this.getStateAsync('discovery.approved'))?.val);
        const ignored = safeParseArray((await this.getStateAsync('discovery.ignored'))?.val);
        const existingSuggestions = safeParseArray((await this.getStateAsync('discovery.suggestions'))?.val);

        const knownIds = new Set([
            ...approved.map((r) => r.targetId),
            ...ignored,
            ...existingSuggestions.map((r) => r.targetId),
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
            if (knownIds.has(id)) continue;

            const c = obj.common;
            const role = String(c.role || '').toLowerCase();
            const isSwitchable =
                c.type === 'boolean' &&
                c.write !== false &&
                (role.startsWith('switch') || role === 'button' || SWITCH_SUFFIX_RE.test(id));

            if (!isSwitchable) continue;

            const name = generateSpokenName(id, obj);
            if (!name || name.length < 2) continue;

            const lowerName = name.toLowerCase();
            existingSuggestions.push({
                targetId: id,
                name,
                source: id.startsWith('alias.0.') ? 'alias' : 'native',
                status: 'pending', // NICHT aktiv!
                enabled: false,    // Sicherheits-Sperre bis zur manuellen Übernahme
                actions: [
                    {
                        intent: 'on',
                        value: true,
                        phrases: [`${lowerName} an`, `${lowerName} ein`],
                    },
                    {
                        intent: 'off',
                        value: false,
                        phrases: [`${lowerName} aus`],
                    },
                ],
                detectedAt: new Date().toISOString(),
            });

            knownIds.add(id);
            added++;
        }

        await this.setStateAsync('discovery.suggestions', JSON.stringify(existingSuggestions, null, 2), true);
        await this.setStateAsync(
            'discovery.summary',
            `${existingSuggestions.length} Vorschläge offen (${added} neu), ${approved.length} übernommen, ${ignored.length} ignoriert`,
            true
        );

        this.log.info(
            `Voice-Discovery: ${added} neue Geräte-Vorschläge gefunden (gesamt offen: ${existingSuggestions.length}, übernommen: ${approved.length}, ignoriert: ${ignored.length}).`
        );

        return { added, totalSuggestions: existingSuggestions.length, approved: approved.length, ignored: ignored.length };
    }

    async onStateChange(id, state) {
        if (!state || state.ack) return;
        if (id !== `${this.namespace}.command`) return;

        const rawCmd = String(state.val || '').trim();
        if (!rawCmd) return;

        await this.handleVoiceCommand(rawCmd);
    }

    /**
     * Führt einen Sprachbefehl aus – nutzt AUSSCHLIESSLICH manuell übernommene Regeln (discovery.approved mit enabled: true).
     */
    async handleVoiceCommand(rawCmd) {
        const normalized = rawCmd.toLowerCase().replace(/\s+/g, ' ').trim();
        await this.setStateAsync('lastError', '', true);

        const approved = safeParseArray((await this.getStateAsync('discovery.approved'))?.val);
        let executed = 0;

        for (const rule of approved) {
            if (!rule || rule.enabled !== true || !rule.targetId || !Array.isArray(rule.actions)) continue;

            for (const action of rule.actions) {
                if (!action || !Array.isArray(action.phrases)) continue;

                const matched = action.phrases.some((phrase) => {
                    const p = String(phrase || '').toLowerCase().replace(/\s+/g, ' ').trim();
                    return p && (normalized === p || normalized.includes(p));
                });

                if (matched) {
                    try {
                        await this.setForeignStateAsync(rule.targetId, action.value, false);
                        this.log.info(`Befehl "${rawCmd}" -> ${rule.targetId} = ${action.value}`);
                        executed++;
                    } catch (err) {
                        const msg = `Fehler beim Schalten von ${rule.targetId}: ${err.message}`;
                        this.log.error(msg);
                        await this.setStateAsync('lastError', msg, true);
                    }
                    break;
                }
            }
        }

        if (executed > 0) {
            await this.setStateAsync('lastMatched', rawCmd, true);
            await this.setStateAsync('status', `${executed} Regel(n) ausgeführt für "${rawCmd}"`, true);
        } else {
            await this.setStateAsync(
                'status',
                `Keine freigegebene Regel gefunden für "${rawCmd}" (Vorschläge müssen erst manuell übernommen werden).`,
                true
            );
            this.log.info(`Sprachbefehl ignoriert (keine freigegebene Regel): "${rawCmd}"`);
        }
    }

    /**
     * Schnittstelle für spätere Admin-UI / Buttons (rescan, approve, ignore).
     */
    async onMessage(obj) {
        if (!obj || !obj.command) return;

        try {
            if (obj.command === 'rescan') {
                const res = await this.scanSwitchableDevices();
                if (obj.callback) this.sendTo(obj.from, obj.command, { ok: true, ...res }, obj.callback);
                return;
            }

            if (obj.command === 'approve') {
                const targetId = obj.message?.targetId;
                const customName = obj.message?.name;
                const suggestions = safeParseArray((await this.getStateAsync('discovery.suggestions'))?.val);
                const approved = safeParseArray((await this.getStateAsync('discovery.approved'))?.val);
                const ignored = safeParseArray((await this.getStateAsync('discovery.ignored'))?.val);

                const idx = suggestions.findIndex((s) => s.targetId === targetId);
                if (idx === -1) {
                    if (obj.callback) this.sendTo(obj.from, obj.command, { ok: false, error: 'Vorschlag nicht gefunden' }, obj.callback);
                    return;
                }

                const [item] = suggestions.splice(idx, 1);
                if (customName && String(customName).trim()) {
                    const n = String(customName).trim();
                    const ln = n.toLowerCase();
                    item.name = n;
                    item.actions = [
                        { intent: 'on', value: true, phrases: [`${ln} an`, `${ln} ein`] },
                        { intent: 'off', value: false, phrases: [`${ln} aus`] },
                    ];
                }
                item.status = 'approved';
                item.enabled = true;
                item.approvedAt = new Date().toISOString();

                approved.push(item);

                await this.setStateAsync('discovery.suggestions', JSON.stringify(suggestions, null, 2), true);
                await this.setStateAsync('discovery.approved', JSON.stringify(approved, null, 2), true);
                await this.setStateAsync(
                    'discovery.summary',
                    `${suggestions.length} Vorschläge offen, ${approved.length} übernommen, ${ignored.length} ignoriert`,
                    true
                );

                if (obj.callback) this.sendTo(obj.from, obj.command, { ok: true }, obj.callback);
                return;
            }

            if (obj.command === 'ignore') {
                const targetId = obj.message?.targetId;
                const suggestions = safeParseArray((await this.getStateAsync('discovery.suggestions'))?.val);
                const approved = safeParseArray((await this.getStateAsync('discovery.approved'))?.val);
                const ignored = safeParseArray((await this.getStateAsync('discovery.ignored'))?.val);

                const nextSuggestions = suggestions.filter((s) => s.targetId !== targetId);
                if (targetId && !ignored.includes(targetId)) {
                    ignored.push(targetId);
                }

                await this.setStateAsync('discovery.suggestions', JSON.stringify(nextSuggestions, null, 2), true);
                await this.setStateAsync('discovery.ignored', JSON.stringify(ignored, null, 2), true);
                await this.setStateAsync(
                    'discovery.summary',
                    `${nextSuggestions.length} Vorschläge offen, ${approved.length} übernommen, ${ignored.length} ignoriert`,
                    true
                );

                if (obj.callback) this.sendTo(obj.from, obj.command, { ok: true }, obj.callback);
                return;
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