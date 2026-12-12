# SolarPilot

Eigene Web-App als Ersatz für SOLECTRUS, ohne Abo: PV, Akku, Netz und Verbraucher mit Statistiken und Kosten.
Läuft als Container auf der Synology NAS, im Browser und als installierbare App (PWA), mit mobiler Ansicht.

- Datenquelle: InfluxDB 2.7 (Org und Bucket `solectrus`), bestehende SOLECTRUS-Daten
- Backend: Node.js + Fastify, ein Container
- Frontend: schlichtes JavaScript ohne Build-Schritt, Liniendiagramme
- Einstellungen, Preise, Login: SQLite-Datei im Volume `/data` (Backup = diese eine Datei kopieren)
- Zugriffe: Login, Einstellungen nur für den Admin

Konfiguration über Umgebungsvariablen (nie im Repo): `INFLUX_URL`, `INFLUX_TOKEN`, `INFLUX_ORG`, `INFLUX_BUCKET`.

Der aktuelle Stand steht in `STATUS.md`.
