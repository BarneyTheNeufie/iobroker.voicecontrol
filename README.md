# ioBroker.voicecontrol

Lokaler ioBroker-Adapter für Sprachbefehle von Android und Wear OS. Befehle werden über `voicecontrol.0.command` ausgewertet und mit den freigegebenen Regeln verknüpft.

## Funktionen

- Grafische Regel-Tabelle im ioBroker-Admin mit Objekt-Picker.
- Mehrere Synonyme pro Regel; Abgleich mit `contains` oder `exact`.
- Unterstützt `boolean`, `number` und `string`.
- Kein automatischer Geräte-Scan beim Start oder Neustart.
- Der Geräte-Scan wird ausschließlich über den Admin-Button ausgelöst.
- Ein Scan-Vorschlag wird nur für einen beschreibbaren Boolean-Datenpunkt mit expliziter Rolle `switch` oder `switch.*` angelegt.
- Unklare Rollen, reine Statuswerte und erkannte Service-/Konfigurationspunkte werden ausgelassen.
- Neue Scan-Vorschläge sind zunächst deaktiviert und müssen manuell geprüft und freigegeben werden.

## Bereinigung alter Auto-Regeln

Beim ersten Start nach diesem Update werden alte automatisch erkannte Regeln mit dem Kommentar `Auto-Erkennung` entfernt – auch wenn sie zuvor aktiviert wurden. Manuell angelegte Regeln bleiben erhalten. Die Bereinigung aktualisiert die laufende Adapterkonfiguration; ein zusätzlicher Neustart ist nicht nötig. Der Start löst keinen Gerätescan aus.

## Datenpunkte

| Datenpunkt | Beschreibung |
| :--- | :--- |
| `voicecontrol.0.command` | Eingehender Sprachbefehl (`string`, beschreibbar) |
| `voicecontrol.0.lastMatched` | Zuletzt erfolgreich erkannter Befehl |
| `voicecontrol.0.status` | Status der letzten Auswertung |
| `voicecontrol.0.lastError` | Letzte Fehlermeldung |

## Installation und Update

Im ioBroker-Admin unter **Adapter** über das GitHub-Icon die Repository-URL `https://github.com/BarneyTheNeufie/iobroker.voicecontrol` installieren. Nach dem Update wird die einmalige Bereinigung beim nächsten Start der Instanz ausgeführt. Danach werden Geräte ausschließlich auf ausdrücklichen Klick auf **Geräte jetzt scannen** geprüft.

