# Status

Stand: 12.12.2026. Architektur festgelegt, noch kein Code.

## Entschieden
- Node.js + Fastify, ein Container, Frontend ohne Build, uPlot für Linien, SQLite in `/data`.
- Login mit Admin-Bereich. Preise: beliebig viele Einträge mit "gültig ab" (Bezug, Grundpreis, Einspeisevergütung).
- Kosten stündlich mit dem damals gültigen Preis, Netzanteil anteilig auf Verbraucher verteilt.
- Keine falschen Werte: lieber "keine Daten".
- Anforderung: flüssig und schnell. Auswertungen in der Datenbank vorberechnen (Stunden-Aggregate), serverseitig cachen, Live-Ansicht per Server-Sent Events, Service Worker für sofortigen Start.
- Verbraucher frei anlegbar im Admin (Name, Messreihe in der InfluxDB, Einheit W oder kWh-Zähler). Beliebig viele, erweiterbar. Messsteckdosen müssen ihre Werte vorher in die InfluxDB schreiben (z. B. über ioBroker-Skript wie bei den Klimageräten).

## Offen
- Schreibintervall des Adapters (aus den Daten ermitteln).
- Erreicht der Entwicklungs-Thread die InfluxDB? Sonst nur Gerätetest durch den Nutzer.

## Version 1
1. Energiefluss live und Tag/Woche/Monat/Jahr/Gesamt
2. Verbraucher mit Kosten
3. Preis-Zeiträume im Admin

## Sammelliste (Kleinigkeiten, gebündelt umsetzen)
- (leer)

## Getestet
- CI: nichts
- Gerätetest: nichts
