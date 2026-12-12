# Status

Stand: 12.12.2026. Version 0.2 gebaut, läuft auf der NAS (Watchtower aktualisiert automatisch).

## Entschieden
- Node.js ohne Abhängigkeiten (eingebautes SQLite), ein Container, Frontend ohne Build, eigene SVG-Liniendiagramme.
- Login mit Admin-Passwort aus `ADMIN_PASSWORD`. Ansicht öffentlich für alle im Netz (Wunsch des Nutzers), Einstellungen nur mit Admin-Login. `PUBLIC_VIEW=0` verlangt Login auch für die Ansicht.
- Preise: beliebig viele Zeiträume "gültig ab" (Bezug, Grundpreis, Einspeisung), jede Stunde mit dem damals gültigen Preis.
- Verbraucher frei anlegbar (Measurement, Feld, Farbe, Leistung in W; Klima = `custom_01.power`, `custom_02.power`). "Rest vom Haus" automatisch.
- Netzanteil je Stunde = Bezug / Hausverbrauch, anteilig auf Verbraucher verteilt.
- Keine falschen Werte: fehlt der Preis, werden keine Kosten gezeigt, sondern ein Hinweis.

## Offen / zu prüfen am Gerät
- Messreihen verifiziert über "Datenquelle prüfen" (12.12.): Measurement je Größe (`inverter`, `house`, `grid`, `battery`, `custom_01/02`), Feld `power` bzw. `import_power` usw. Anpassbar über `INFLUX_SERIES`.
- Klima-Werte: wie genau (Stundenwert als W oder Zähler?) steht noch nicht fest.
- Live-Aktualisierung per Abfrage alle 10 s (kein Server-Push).
- PWA-Installation braucht HTTPS (Service Worker). Über http://NAS-IP läuft die Seite nur als Webseite. Lösung: DSM-Reverse-Proxy mit Zertifikat.
- Shelly-Steckdosen: ioBroker-Skript nötig, das sie in die InfluxDB schreibt.

## Nächste Schritte
Trends, Klimageräte-Werte am Gerät prüfen, Shelly-Verbraucher, Strompreisbremse.

## Version 0.2 (12.12.)
- Diagramme in echter Pixelbreite mit Einheit, umschaltbar Leistung/Energie und Kosten (Übersicht, Verbraucher).
- Finanzen (Nutzen, Amortisation mit Anschaffungskosten), Vergleich (Jahre als Linien), Rekorde, Autarkie und Eigenverbrauch.
- Einspeisevergütung als Einzelwert, Preise brutto mit Netto-Umschalter, Hinweis "Gespeichert" verschwindet, ETag für Dateien, Abmelden oben.

## Shelly-Steckdosen (12.12.)
- `iobroker/shelly-to-influx.js`: schreibt jede Minute alle `shelly.0.*.Relay*.Power` als Measurement `shelly_<Geräte-ID>` (Feld `power` in W, Feld `name`). Läuft beim Nutzer (9 von 11 Steckdosen online, 2 nur im Sommer).
- Einstellungen → Verbraucher → "Aus Datenquelle übernehmen" legt gefundene Steckdosen an (Erkennung über Measurement `shelly_*`, Feld `name`, letztes Jahr). Flux-Abfrage nur mit Fake-Daten getestet, nicht gegen die echte InfluxDB.

- Absturz behoben (12.12.): je Stunde wurde ein neuer Intl-Datumsformatierer angelegt (nativer Speicher), bei "Gesamt" über 5 Jahre mehrere GB -> Container stürzte ab. Jetzt zwischengespeichert, InfluxDB-Antworten werden gestreamt, Heap auf 384 MB begrenzt, kein Vorwärmen mehr. Gemessen mit 5 Jahren Fake-Daten: ca. 140 MB Spitze statt über 600 MB bei 1 Jahr.
- Fehler behoben (12.12.): beim schnellen Wechseln der Reiter schrieb eine noch ladende Ansicht ihre Fehlermeldung in die neue. Lange Auswertungen (Gesamt) werden 10 Minuten gecacht und nur einmal gleichzeitig berechnet.

## Sammelliste (Kleinigkeiten, gebündelt umsetzen)
- Passwort im Admin änderbar (aktuell nur über Umgebungsvariable)
- Zähler-Verbraucher (kWh statt W)
- Strompreisbremse/Entlastungsbetrag 2023 abbilden (optional)

## Getestet
- CI: 13 Node-Tests (Zeitzonen, Preise, Kosten, Login, Einstellungen, ETag, API) lokal grün; GitHub-Lauf nach Push prüfen.
- Browser-Test (Headless Chrome, erfundene InfluxDB-Daten): Übersicht, Kosten-Modus, Finanzen, Vergleich, Einstellungen gerendert. Zahlen dort sind nicht echt.
- Gerätetest (Nutzer, 12.12.): Version 0.1 läuft auf der NAS mit echten Daten (Übersicht, Verbraucher, Preise eingetragen). Version 0.2 noch nicht auf dem Gerät gesehen.
