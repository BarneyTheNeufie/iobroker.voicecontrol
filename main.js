'use strict';

const utils = require('@iobroker/adapter-core');

class VoiceControl extends utils.Adapter {
    constructor(options) {
        super({
            ...options,
            name: 'voicecontrol',
        });
        this.on('ready', this.onReady.bind(this));
        this.on('stateChange', this.onStateChange.bind(this));
        this.on('unload', this.onUnload.bind(this));
    }

    async onReady() {
        await this.subscribeStatesAsync('command');
        await this.setStateAsync('status', { val: 'Bereit', ack: true });
        this.log.info('VoiceControl v0.2.0 gestartet und lauscht auf voicecontrol.0.command');
    }

    async onStateChange(id, state) {
        if (!state || state.ack) {
            return;
        }
        if (!id.endsWith('.command')) {
            return;
        }

        const rawText = String(state.val || '').trim();
        if (!rawText) {
            return;
        }

        const cmd = rawText.toLowerCase();
        const rules = Array.isArray(this.config.commandRules) ? this.config.commandRules : [];
        let matchedCount = 0;

        for (const rule of rules) {
            if (!rule.enabled || !rule.phrases || !rule.targetId) {
                continue;
            }

            const phraseList = String(rule.phrases)
                .split(',')
                .map((p) => p.trim().toLowerCase())
                .filter(Boolean);

            const isMatch = phraseList.some((phrase) =>
                rule.matchType === 'exact' ? cmd === phrase : cmd.includes(phrase)
            );

            if (!isMatch) {
                continue;
            }

            try {
                let targetValue;

                if (rule.valueType === 'smart_switch') {
                    targetValue = await this.resolveSmartSwitchValue(cmd, rule.targetId);
                } else {
                    targetValue = this.convertValue(rule.targetValue, rule.valueType);
                }

                await this.setForeignStateAsync(rule.targetId, { val: targetValue, ack: false });
                matchedCount++;
                this.log.info(`Befehl "${rawText}" -> ${rule.targetId} = ${JSON.stringify(targetValue)}`);
            } catch (err) {
                const msg = `Fehler bei ${rule.targetId}: ${err.message}`;
                this.log.error(msg);
                await this.setStateAsync('lastError', { val: msg, ack: true });
            }
        }

        if (matchedCount > 0) {
            await this.setStateAsync('lastMatched', { val: rawText, ack: true });
            await this.setStateAsync('status', {
                val: `${matchedCount} Regel(n) ausgeführt`,
                ack: true,
            });
            await this.setStateAsync('lastError', { val: '', ack: true });
        } else {
            this.log.warn(`Kein passender Befehl gefunden für: "${rawText}"`);
            await this.setStateAsync('status', {
                val: `Unbekannt: ${rawText}`,
                ack: true,
            });
        }
    }

    async resolveSmartSwitchValue(cmd, targetId) {
        if (/\b(aus|off|ausschalten|ausmachen)\b/.test(cmd)) {
            return false;
        }
        if (/\b(an|ein|on|einschalten|anmachen)\b/.test(cmd)) {
            return true;
        }
        const current = await this.getForeignStateAsync(targetId);
        return !Boolean(current && current.val);
    }

    convertValue(rawValue, valueType) {
        if (valueType === 'boolean') {
            return String(rawValue).toLowerCase() === 'true' || String(rawValue) === '1';
        }
        if (valueType === 'number') {
            const num = Number(String(rawValue).replace(',', '.'));
            return Number.isNaN(num) ? 0 : num;
        }
        return String(rawValue ?? '');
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