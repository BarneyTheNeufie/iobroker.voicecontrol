// Erlaubte Adapter-Präfixe (alias.0.* hat Vorrang vor nativen Hardware-Adaptern)
const SCAN_PREFIXES = ['alias.0.', 'shelly.', 'sonoff.', 'tuya.', 'ham.', 'hs100.'];
const SWITCH_SUFFIX_RE = /\.(switch|power|relay0\.switch|switch\.on|on|state)$/i;

/**
 * Erzeugt einen sauberen, sprechbaren Gerätenamen aus common.name oder Objekt-ID.
 */
function generateSpokenName(id, obj) {
    let raw = '';
    if (obj && obj.common && obj.common.name) {
        raw = typeof obj.common.name === 'object'
            ? (obj.common.name.de || obj.common.name.en || '')
            : String(obj.common.name);
    }

    // Fallback: vorletztes Segment der ID nutzen (z. B. Wandlampe aus alias.0.Wohnzimmer.Wandlampe.Switch)
    if (!raw || /^(switch|power|on|state|relay|1|20)$/i.test(raw.trim())) {
        const parts = id.split('.');
        raw = parts.length >= 2 ? parts[parts.length - 2] : id;
    }

    return raw
        .replace(/[_-]+/g, ' ')
        .replace(/#[a-f0-9]+#\d+/gi, '')   // Shelly-IDs entfernen
        .replace(/\b(power|switch|relay\d*|on|state)\b/gi, '')
        .replace(/\s+/g, ' ')
        .trim();
}

/**
 * Scannt alle schaltbaren booleschen Datenpunkte und legt sie als INAKTIVE Vorschläge an.
 */
async function scanSwitchableDevices(adapter) {
    const approved = JSON.parse((await adapter.getStateAsync('discovery.approved'))?.val || '[]');
    const ignored = JSON.parse((await adapter.getStateAsync('discovery.ignored'))?.val || '[]');
    const existingSuggestions = JSON.parse((await adapter.getStateAsync('discovery.suggestions'))?.val || '[]');

    const knownIds = new Set([
        ...approved.map(r => r.targetId),
        ...ignored,
        ...existingSuggestions.map(r => r.targetId),
    ]);

    const view = await adapter.getObjectViewAsync('system', 'state', {
        startkey: '',
        endkey: '\u9999',
    });

    let added = 0;

    for (const row of view.rows || []) {
        const id = row.id;
        const obj = row.value;
        if (!id || !obj || !obj.common) continue;
        if (!SCAN_PREFIXES.some(p => id.startsWith(p))) continue;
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
            status: 'pending',      // NICHT aktiv!
            enabled: false,         // Sicherheits-Sperre bis zur manuellen Übernahme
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

    await adapter.setStateAsync('discovery.suggestions', JSON.stringify(existingSuggestions, null, 2), true);
    await adapter.setStateAsync(
        'discovery.summary',
        `${existingSuggestions.length} Vorschläge offen (${added} neu), ${approved.length} übernommen, ${ignored.length} ignoriert`,
        true
    );

    adapter.log.info(`Voice-Discovery: ${added} neue Geräte-Vorschläge gefunden (warten auf manuelle Übernahme).`);
}