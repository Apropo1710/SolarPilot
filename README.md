# SolarPilot

Eigene Web-App als Ersatz für SOLECTRUS, ohne Abo: PV, Akku, Netz und Verbraucher mit Statistiken und Kosten.
Läuft als ein Container auf der Synology NAS, im Browser und als installierbare App (PWA), mit mobiler Ansicht.

- Datenquelle: InfluxDB 2.x (die SOLECTRUS-Daten), nur lesend
- Backend: Node.js ohne Abhängigkeiten, Frontend ohne Build-Schritt, Liniendiagramme
- Preise, Verbraucher, Login-Sitzung und die zwischengespeicherten Stundenwerte: eine SQLite-Datei in `/data` (Backup = diese Datei kopieren; die Stundenwerte lädt SolarPilot notfalls selbst neu aus der InfluxDB)
- Stand und offene Punkte: `STATUS.md`

## Umgebungsvariablen (nie ins Repo)
| Variable | Bedeutung |
|---|---|
| `INFLUX_TOKEN` | Lese-Token der InfluxDB (Pflicht) |
| `ADMIN_PASSWORD` | Passwort für den Login (Pflicht) |
| `INFLUX_URL` | Standard `http://192.168.178.27:8086` |
| `INFLUX_ORG`, `INFLUX_BUCKET` | Standard `solectrus` |
| `INFLUX_SERIES` | optional, JSON, überschreibt Messreihen als `Measurement.Feld`, z. B. `{"pv":"inverter.power"}` (Standard passt zu SOLECTRUS: `inverter.power`, `house.power`, `grid.import_power` …) |
| `PUBLIC_VIEW` | Standard: Ansicht ohne Login. `0`: auch die Ansicht verlangt Login |
| `SECURE_COOKIE` | `1` hinter HTTPS |

## Start auf der Synology (Container Manager → Projekt)
Vorher in File Station den Ordner `docker/solarpilot/data` anlegen. Die DSM legt Bind-Mount-Ordner nicht selbst an (Fehler "Bind mount failed ... does not exist").
Das Image baut GitHub Actions bei jeder neuen Versionsnummer in `package.json` (zusammen mit dem Release `vX.Y.Z`): `ghcr.io/apropo1710/solarpilot:latest`. Danach aktualisiert sich SolarPilot selbst aus den GitHub-Releases (Einstellungen → Update, abschaltbar), mit Rückfall auf die Vorversion. Watchtower wird nicht gebraucht.
Compose als einzeilige JSON (DSM-Editor): siehe `STATUS.md`, Abschnitt Deployment (mit Speichergrenze `mem_limit`).

Erreichbar unter `http://192.168.178.27:8090`. Passwort und Token ohne `"`, `\` und `$` wählen (Compose wertet `$` aus). Installierbar als App (PWA) ist die Seite nur über HTTPS, z. B. mit dem Reverse-Proxy der DSM; über plain HTTP läuft sie nur als normale Webseite.

Lokal: `npm test`, `INFLUX_TOKEN=… ADMIN_PASSWORD=… node src/server.js`.
