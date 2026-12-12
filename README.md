# SolarPilot

Eigene Web-App als Ersatz für SOLECTRUS, ohne Abo: PV, Akku, Netz und Verbraucher mit Statistiken und Kosten.
Läuft als ein Container auf der Synology NAS, im Browser und als installierbare App (PWA), mit mobiler Ansicht.

- Datenquelle: InfluxDB 2.x (die SOLECTRUS-Daten), nur lesend
- Backend: Node.js ohne Abhängigkeiten, Frontend ohne Build-Schritt, Liniendiagramme
- Preise, Verbraucher und Login-Sitzung: eine SQLite-Datei in `/data` (Backup = diese Datei kopieren)
- Stand und offene Punkte: `STATUS.md`

## Umgebungsvariablen (nie ins Repo)
| Variable | Bedeutung |
|---|---|
| `INFLUX_TOKEN` | Lese-Token der InfluxDB (Pflicht) |
| `ADMIN_PASSWORD` | Passwort für den Login (Pflicht) |
| `INFLUX_URL` | Standard `http://192.168.178.27:8086` |
| `INFLUX_ORG`, `INFLUX_BUCKET` | Standard `solectrus` |
| `INFLUX_MEASUREMENT` | Standard `SENEC` (SOLECTRUS-Standard, unter Preise → „Datenquelle prüfen“ kontrollieren) |
| `INFLUX_FIELDS` | optional, JSON, überschreibt Feldnamen, z. B. `{"pv":"inverter_power"}` |
| `PUBLIC_VIEW` | Standard: Ansicht ohne Login. `0`: auch die Ansicht verlangt Login |
| `SECURE_COOKIE` | `1` hinter HTTPS |

## Start auf der Synology (Container Manager → Projekt)
Vorher in File Station den Ordner `docker/solarpilot/data` anlegen. Die DSM legt Bind-Mount-Ordner nicht selbst an (Fehler "Bind mount failed ... does not exist").
Das Image baut GitHub Actions bei jedem Push auf `main`: `ghcr.io/apropo1710/solarpilot:latest` (Paket einmalig auf „öffentlich“ stellen).
Compose als einzeilige JSON (DSM-Editor):

```
{"services":{"solarpilot":{"image":"ghcr.io/apropo1710/solarpilot:latest","container_name":"solarpilot","restart":"unless-stopped","ports":["8090:8080"],"volumes":["/volume1/docker/solarpilot/data:/data"],"environment":{"INFLUX_TOKEN":"HIER_TOKEN","ADMIN_PASSWORD":"HIER_PASSWORT"}}}}
```

Erreichbar unter `http://192.168.178.27:8090`. Passwort und Token ohne `"`, `\` und `$` wählen (Compose wertet `$` aus). Installierbar als App (PWA) ist die Seite nur über HTTPS, z. B. mit dem Reverse-Proxy der DSM; über plain HTTP läuft sie nur als normale Webseite.

Lokal: `npm test`, `INFLUX_TOKEN=… ADMIN_PASSWORD=… node src/server.js`.
