# Status

Stand: 12.12.2026. Version 0.1 geschrieben. Gerätetest steht aus.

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
Preisauswertung Amortisation, Jahresvergleiche, Rekorde, Trends.

## Sammelliste (Kleinigkeiten, gebündelt umsetzen)
- Passwort im Admin änderbar (aktuell nur über Umgebungsvariable)
- Zähler-Verbraucher (kWh statt W)
- Preiseingabe mit Umschalter Netto/Brutto (Rechnungswerte direkt übernehmen, App rechnet mit 1,19 um)
- "Gespeichert"-Hinweis nach ca. 3 Sekunden ausblenden; bei erneutem Speichern wieder anzeigen (Preise und Verbraucher)
- Einspeisevergütung als einzelner fester Wert in den Einstellungen statt je Preis-Zeitraum (Nutzerwunsch). Migration: bisherigen Wert des neuesten Zeitraums übernehmen.
- Diagramme in echter Pixelbreite zeichnen (viewBox = Containerbreite), damit Schrift überall gleich groß ist; Linien-Tooltip und Achsenbeschriftung dabei prüfen
- Statische Dateien mit ETag oder Versionsnummer ausliefern, damit Browser nach Updates nicht alte app.js zeigen
- Abmelden-Button zusätzlich oben neben den Reitern (offen, Nutzer fragen)

## Behoben nach Gerätetest
- Energiefluss auf breiten Bildschirmen abgeschnitten, "NaN" bei fehlendem Netzwert.

## Getestet
- CI (Node-Tests, 10 Stück): lokal bestanden (Zeitzonen, Preise, Kostenverteilung, Login, API). GitHub-Lauf (Tests + Docker-Image bauen und nach ghcr pushen): grün.
- Browser-Test mit Fake-InfluxDB: Übersicht und Verbraucher gerendert (Handybreite).
- Gerätetest mit echter InfluxDB auf der NAS: nichts.
