# Metallnotiz

Die tagesaktuelle Sonepar-Notierung für Kupfer und Aluminium (EUR/100 kg) als kleine Datei, damit sie nicht jeden Tag von Hand abgelesen werden muss.

- **Quelle:** die öffentliche Seite [Sonepar Metallnotiz](https://www.sonepar.de/c/services-loesungen/beschaffung-lager/metallnotiz), Block „Tagesaktuelle Notierung“ (SME/SAN). Die Werte gehören Sonepar; maßgeblich ist immer die Sonepar-Seite.
- **`metallnotiz.json`:** die zuletzt gelesene Notierung mit ihrem Datum (`date`), den Werten wie angezeigt (`cuText`, `alText`) und als Zahl (`cu`, `al`) sowie dem Zeitpunkt der letzten Prüfung (`checkedAt`, UTC).
- **`verlauf.csv`:** eine Zeile je neuer oder korrigierter Notierung.

## So entsteht die Datei

Ein Zeitplan (`.github/workflows/metallnotiz.yml`) öffnet die Sonepar-Seite nachts und einige Male am Tag in einem normalen Browser und liest die angezeigten Werte (`.github/scripts/sonepar-metallnotiz.cjs`). Sonepar stellt die Tagesnotierung kurz nach Mitternacht ein. Ist die heutige Notierung schon erfasst, wird die Seite nur noch alle paar Stunden zur Bestätigung besucht.

Geschrieben wird nur, wenn die Anzeige eindeutig ist: Anzeige und geladene Daten müssen übereinstimmen, die Werte müssen plausibel sein, und ein Sprung von mehr als 25 % gegenüber der letzten Notierung gilt als Lesefehler. Im Zweifel bricht der Lauf ab und die Datei bleibt, wie sie ist.

## Bedienung

- **Sofort lesen:** Reiter *Actions* → *Sonepar-Metallnotiz* → *Run workflow*.
- **Anhalten:** Reiter *Actions* → *Sonepar-Metallnotiz* → *…* → *Disable workflow*.
- **Fehlgeschlagener Lauf:** GitHub schickt eine E-Mail. Die Ursache steht im Protokoll des Laufs; bis zur Behebung bleibt die letzte Notierung stehen.
