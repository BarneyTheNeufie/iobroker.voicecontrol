'use strict';

const utils = require('@iobroker/adapter-core');

const LEGACY_AUTO_RULE_COMMENT = 'Auto-Erkennung';
const MANUAL_SCAN_RULE_COMMENT = 'Manueller Scan';
const SWITCH_ROLE_RE = /^switch(?:\.|$)/i;
const UNSAFE_SWITCH_ID_RE = /(accessory-information|\.identify$|\.info\.|downloadscripts|\.update$|cloud|timer|reset|reboot|ota|led_enable|button|autooff|autoon|overtemp|overpower)/i;

function isGeneratedScanRule(rule) {
        const comment = String(rule?.comment || '');
        return comment.startsWith(LEGACY_AUTO_RULE_COMMENT) || comment.startsWith(MANUAL_SCAN_RULE_COMMENT);
}

/**
 * Nur beschreibbare Boolean-Datenpunkte mit expliziter ioBroker-Schalterrolle gelten als Aktoren.
  * Unklare Rollen, reine Statuswerte und Konfigurations-/Servicepunkte werden ausgelassen.
   */
function isStrictSwitchActuator(id, obj) {
        const c = obj?.common;
        if (!c || c.type !== 'boolean' || c.write !== true) return false;

        const role = String(c.role || '').trim();
        if (!SWITCH_ROLE_RE.test(role)) return false;

        return !UNSAFE_SWITCH_ID_RE.test(id);
}

function generateSpokenName(id, obj) {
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

                    const adapterId = `system.adapter.${this.namespace}`;
                    const adapterObj = await this.getForeignObjectAsync(adapterId);
                    if (!adapterObj || !adapterObj.native) {
                                    throw new Error(`Instanzkonfiguration ${adapterId} konnte nicht gelesen werden; Altregeln wurden nicht bereinigt.`);
                    }

                    if (adapterObj.native.legacyAutoRulesCleanedV022 !== true) {
                                    const currentRules = Array.isArray(adapterObj.native.commandRules)
                                        ? adapterObj.native.commandRules
                                                        : [];
                                    const cleanedRules = currentRules.filter(
                                                        (r) => r && !String(r.comment || '').startsWith(LEGACY_AUTO_RULE_COMMENT)
                                                    );
                                    const removed = currentRules.length - cleanedRules.length;

                                    await this.extendForeignObjectAsync(adapterId, {
                                                        native: {
                                                                                commandRules: cleanedRules,
                                                                                legacyAutoRulesCleanedV022: true,
                                                                                autoScanOnStart: false,
                                                        },
                                    });

                                    this.config.commandRules = cleanedRules;
                                    this.config.autoScanOnStart = false;
                                    this.log.info(
                                                        `Einmalige Bereinigung: ${removed} alte automatisch erkannte Regeln entfernt, ${cleanedRules.length} manuelle Regel(n) behalten; kein Neustart erforderlich.`
                                                    );
                    }

                    const rules = Array.isArray(this.config.commandRules) ? this.config.commandRules : [];
                    const activeCount = rules.filter((r) => r && r.enabled === true).length;
                    const inactiveCount = rules.length - activeCount;

                    await this.setStateAsync(
                                    'discovery.summary',
                                    `${rules.length} Regeln gesamt (${activeCount} aktiv, ${inactiveCount} inaktiv)`,
                                    true
                                );

                    this.log.info(
                                    `VoiceControl gestartet (${activeCount} aktiv, ${inactiveCount} inaktiv). Gerätescan nur manuell.`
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
             * Manueller Scan: Es werden nur beschreibbare Boolean-Datenpunkte mit expliziter Switch-Rolle übernommen.
                  */
        async scanSwitchableDevices() {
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
                                    if (!id || !obj || knownTargets.has(id)) continue;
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
                                                        comment: MANUAL_SCAN_RULE_COMMENT,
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
                                                        `Manueller Scan: ${added} eindeutige Schaltpunkte als inaktive Vorschläge hinzugefügt (gesamt: ${currentRules.length}).`
                                                    );
                    } else {
                                    this.log.info(
                                                        `Manueller Scan: Keine eindeutigen Schaltpunkte gefunden (${activeCount} aktiv, ${inactiveCount} inaktiv).`
                                                    );
                    }

                    await this.setStateAsync(
                                    'discovery.summary',
                                    `${currentRules.length} Regeln gesamt (${activeCount} aktiv, ${inactiveCount} inaktiv, ${added} neu)`,
                                    true
                                );

                    return { added, total: currentRules.length, active: activeCount, inactive: inactiveCount };
        }

        async clearInactiveAutoRules() {
                    const adapterObj = await this.getForeignObjectAsync(`system.adapter.${this.namespace}`);
                    const currentRules = Array.isArray(adapterObj?.native?.commandRules)
                        ? adapterObj.native.commandRules
                                    : [];

                    const keptRules = currentRules.filter((r) => {
                                    if (!r) return false;
                                    return !(isGeneratedScanRule(r) && r.enabled !== true);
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

                    this.log.info(`Bereinigung per Button: ${removed} inaktive Scan-Vorschläge gelöscht (${keptRules.length} behalten).`);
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
                                                                ? `${res.added} eindeutige Schaltpunkte gefunden (gesamt: ${res.total}). Bitte kurz warten und F5 drücken.`
                                                                                    : `Keine neuen eindeutigen Schaltpunkte gefunden (${res.active} aktiv, ${res.inactive} inaktiv).`;

                                                        if (obj.callback) {
                                                                                this.sendTo(obj.from, obj.command, { result: text }, obj.callback);
                                                        }
                                                        return;
                                    }

                                    if (obj.command === 'clearInactiveAuto') {
                                                        const res = await this.clearInactiveAutoRules();
                                                        const text =
                                                                                res.removed > 0
                                                                ? `${res.removed} inaktive Scan-Vorschläge gelöscht (${res.total} behalten). Bitte kurz warten und F5 drücken.`
                                                                                    : 'Keine inaktiven Scan-Vorschläge vorhanden.';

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
