# ioBroker.voicecontrol

Schlanker ioBroker-Adapter, um eingehende Sprachbefehle (z. B. von einer Wear-OS-Uhr / Galaxy Watch8) über eine grafische `jsonConfig`-Tabelle mit ioBroker-Datenpunkten zu verknüpfen.

## Funktionen

- Lauscht auf unbestätigte Änderungen (`ack: false`) im Datenpunkt `voicecontrol.0.command`.
- Grafische Regel-Tabelle im ioBroker-Admin (`jsonConfig`) inkl. Objekt-Picker.
- Mehrere Synonyme pro Regel (kommagetrennt).
- Abgleich über **Enthält** (`contains`) oder **Exakt** (`exact`).
- Unterstützt die Werttypen `boolean`, `number` und `string`.

## Datenpunkte

| Datenpunkt | Beschreibung |
| :--- | :--- |
| `voicecontrol.0.command` | Eingehender Sprachbefehl (`string`, beschreibbar) |
| `voicecontrol.0.lastMatched` | Zuletzt erfolgreich erkannter Befehl |
| `voicecontrol.0.status` | Status der letzten Auswertung |
| `voicecontrol.0.lastError` | Letzte Fehlermeldung |

## Installation

### Über GitHub (bei öffentlichem Repository)
1. Im ioBroker-Admin zu **Adapter** wechseln.
2. Oben auf das **GitHub-Icon** (*Aus eigener URL installieren*) klicken.
3. Im Tab **Benutzerdefiniert** die Repository-URL eintragen und installieren.
4. Instanz `voicecontrol.0` anlegen.

### Lokal über SSH (z. B. bei privatem Repository)
```bash
cd /opt/iobroker
npm install /pfad/zu/iobroker.voicecontrol
iobroker add voicecontrol