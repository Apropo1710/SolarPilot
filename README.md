# SolarPilot

Eigene Web-App als Ersatz für SOLECTRUS, ohne Abo: PV, Akku, Netz und Verbraucher mit Statistiken und Kosten.
Läuft als ein Container auf der Synology NAS, im Browser und als installierbare App (PWA), mit mobiler Ansicht.

- Datenquelle: InfluxDB 2.x (die SOLECTRUS-Daten), nur lesend
- Backend: Node.js ohne Abhängigkeiten, Frontend ohne Build-Schritt, Liniendiagramme
- Preise, Verbraucher, Login-Sitzung und die zwischengespeicherten Stundenwerte: eine SQLite-Datei in `/data` (Backup = diese Datei kopieren; die Stundenwerte lädt SolarPilot notfalls selbst neu aus der InfluxDB)
- Stand und offene Punkte: `STATUS.md`

## Zugangsdaten und Umgebungsvariablen
Seit 0.6 stehen Admin-Passwort (nur als Hash) und InfluxDB-Zugang (Adresse, Organisation, Bucket, Token) in der Datenbank `/data/solarpilot.db`. Einrichtung beim ersten Start im Browser, später änderbar unter Einstellungen → Zugang und Datenquelle. Das Compose-Projekt braucht keine Geheimnisse. Achtung: Ein Backup der Datenbank enthält damit auch den Token.
Alte Installationen: Sind `ADMIN_PASSWORD` / `INFLUX_*` noch gesetzt, werden sie beim ersten Start einmalig übernommen; danach gilt die Datenbank (Änderungen in der Umgebung wirken nicht mehr).
| Variable | Bedeutung |
|---|---|
| `ADMIN_PASSWORD`, `INFLUX_TOKEN`, `INFLUX_URL`, `INFLUX_ORG`, `INFLUX_BUCKET` | nur für den Übergang (siehe oben); Standard für Adresse `http://192.168.178.27:8086`, Organisation/Bucket `solectrus` |
| `ADMIN_PASSWORD_RESET` | Notfall (Passwort vergessen): setzt beim Start das Passwort neu, danach wieder entfernen |
| `INFLUX_SERIES` | optional, JSON, überschreibt Messreihen als `Measurement.Feld`, z. B. `{"pv":"inverter.power"}` (Standard passt zu SOLECTRUS: `inverter.power`, `house.power`, `grid.import_power` …) |
| `PUBLIC_VIEW` | Standard: Ansicht ohne Login. `0`: auch die Ansicht verlangt Login |
| `SECURE_COOKIE` | `1` hinter HTTPS |

## Start auf der Synology (Container Manager → Projekt)
Vorher in File Station den Ordner `docker/solarpilot/data` anlegen. Die DSM legt Bind-Mount-Ordner nicht selbst an (Fehler "Bind mount failed ... does not exist").
Das Image baut GitHub Actions bei jeder neuen Versionsnummer in `package.json` (zusammen mit dem Release `vX.Y.Z`): `ghcr.io/apropo1710/solarpilot:latest`. Danach aktualisiert sich SolarPilot selbst aus den GitHub-Releases (Einstellungen → Update, abschaltbar), mit Rückfall auf die Vorversion. Watchtower wird nicht gebraucht.
Compose als einzeilige JSON (DSM-Editor): siehe `STATUS.md`, Abschnitt Deployment (mit Speichergrenze `mem_limit`).

Erreichbar unter `http://192.168.178.27:8090`. Installierbar als App (PWA) ist die Seite nur über HTTPS, z. B. mit dem Reverse-Proxy der DSM; über plain HTTP läuft sie nur als normale Webseite.

Lokal: `npm test`, `node src/server.js` (dann im Browser einrichten).
