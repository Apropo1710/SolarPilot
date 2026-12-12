# Status SolarPilot (Übergabe, Stand 12.12.2026 nachmittags, Version 0.6.0)

Eigene Web-App als SOLECTRUS-Ersatz ohne Abo. Läuft beim Nutzer (Andreas) auf der Synology DS218+ (192.168.178.27:8090), Daten aus der InfluxDB der SOLECTRUS-Installation. Alles funktioniert nach einem schweren Zwischenfall am 12.12. (siehe Lehren).

## Aufbau
- Node.js 22+ ohne Abhängigkeiten (`node:sqlite`, `fetch`), Dateien: `src/server.js` (HTTP, API, Login), `src/calc.js` (Zeiträume, Preise, Kosten, rein), `src/influx.js` (Flux, gestreamtes CSV), `src/store.js` (Stundenwerte-Speicher und Hintergrund-Abgleich), `src/db.js` (SQLite: Preise, Verbraucher, Einstellungen), `src/auth.js`, `src/config.js`.
- Frontend ohne Build in `public/` (`app.js`, `style.css`, `index.html`, `sw.js`, Manifest). Eigene SVG-Liniendiagramme in echter Pixelbreite.
- Tests: `npm test` (20 Node-Tests, davon einer für Starter/Update mit Fake-Apps und Fake-GitHub). CI: Push auf `main` = Tests. Gibt es zur `package.json`-Version noch kein Release, legt die CI Release `vX.Y.Z` an (`solarpilot-X.Y.Z.tar.gz` + `.sha256`, Änderungsliste = Zeilen mit `- ` in der Commit-Nachricht) und baut das Image `ghcr.io/apropo1710/solarpilot:latest` und `:X.Y.Z` (öffentlich). Tags kann Claude von hier nicht pushen (Proxy 403), daher dieser Weg.
- `launcher/`: Starter (seit 0.5.0), siehe Abschnitt Selbst-Update.
- `iobroker/shelly-to-influx.js`: ioBroker-Skript, schreibt alle Shelly-Steckdosen in die InfluxDB (läuft beim Nutzer, 9 von 11 online, 2 nur im Sommer).

## Schnelles Laden (seit 0.3)
- Stundenmittel aller gebrauchten Messreihen liegen in SQLite (Tabellen `series`, `hours`, Werte in W). Die Ansichten lesen nur dort, nie mehr Jahre aus der InfluxDB.
- Abgleich im Hintergrund (`store.js`): erst die letzten 6 h, dann Historie rückwärts in Wochen-Stücken mit 300 ms Pause bis 2022-01-01. Danach alle 5 min die letzten 6 h, stündlich 48 h (verspätete Werte, z. B. Klima-Skript). Nach NAS-Pause wird die Lücke in Wochen-Stücken aufgeholt. Neuer Verbraucher: eigene Historie wird nachgeladen; entfernter Verbraucher: seine Werte werden gelöscht.
- Kosten werden weiter bei Bedarf aus den Stundenwerten gerechnet (Preise änderbar). Rechnung in Monats-Stücken mit Pausen, Server bleibt erreichbar. Gesamt/Jahr/langer Zeitraum: sofort letzter Stand, im Hintergrund neu (nacheinander, nie parallel). Gesamt nach Monaten wird aus Tageswerten zusammengefasst (ein Durchlauf). Gesamt und Rekorde werden vorab gerechnet (höchstens 1x pro Minute).
- Browser merkt sich die letzten 40 Antworten (`localStorage`) und zeigt sie sofort, frische Daten ersetzen sie. Während des Aufbaus Hinweis mit Prozent, Ansicht lädt alle 15 s nach.
- Messung lokal (Fake-InfluxDB, 5 Jahre, 20 Messreihen, `--max-old-space-size=128`): Aufbau ca. 95 s, RSS-Spitze 127 MB (vorher 190 MB), DB-Datei 22 MB, Gesamt kalt ca. 0,35 s, danach 15–20 ms, Tag ca. 10 ms, Event-Loop-Verzögerung max. 10 ms. Auf der NAS ungemessen (CPU langsamer, Aufbau abhängig von der InfluxDB).

## Funktionen (Version 0.6.0)
Übersicht (Live-Kacheln, Energiefluss, Tag/Woche/Monat/Jahr/Gesamt/eigener Zeitraum (von–bis, Auflösung automatisch: bis 3 Tage Stunden, bis 120 Tage Tage, sonst Monate), Umschalter Leistung/Energie und Kosten, Autarkie, Eigenverbrauch), Verbraucher (Kosten je Verbraucher, Rest vom Haus), Finanzen (Nutzen, Amortisation mit Anschaffungskosten), Vergleich (Jahre als Linien, Rekorde), Zeitraumwechsel lädt nur Knöpfe und Diagramm neu (Kacheln/Energiefluss bleiben, altes Diagramm abgedunkelt bis das neue da ist; Live-Timer-Leck behoben). Energiefluss nach Bilanz mit Standardregel (Erzeugung zuerst ins Haus, dann Akku, Rest ins Netz; Haus-Bedarf dann aus Akku, dann Netz), mit kW an den Linien und Hinweis, dass die Aufteilung eine Annahme ist (Messwerte allein sagen nicht, ob Akku-Ladung aus PV oder Netz kommt). Favicon neu (SVG, PNG 32/180/192/512, favicon.ico). Preise werden nach Datum sortiert (beim Ändern eines Datums und beim Speichern). Vergleich: Jahrestabelle (ganze Jahre oder gleicher Zeitraum Jan bis Vormonat; bestes Jahr grün, nur unter vollständigen Jahren; 2022 = „ab Apr“, laufendes Jahr = „bisher"). Layout bleibt bei 1000 px Breite (breiter war dem Nutzer zu unübersichtlich, 12.12. zurückgenommen), Vollbild-Knopf oben rechts (nur wo der Browser es kann). Hinweis zu "Rest auf 0" entfernt (verwirrte den Nutzer). Energiefluss: Netz-Linie läuft jetzt richtig (Bezug vom Netz zum Haus). Diagramme: Legende antippen blendet Linien aus (gespeichert im Browser, gilt für alle Diagramme), Zoom mit ＋/−/Alles, Verschieben durch Ziehen oder Laufleiste. Einstellungen (Update-Bereich seit 0.5.0, Preise brutto mit Netto-Umschalter, Einspeisevergütung als Einzelwert, Anschaffungskosten, Verbraucher inkl. Knopf "Shelly-Steckdosen automatisch hinzufügen" mit Hilfetext, "Datenquelle prüfen", Abmelden oben). Ansicht öffentlich im Netz, nur Einstellungen mit Admin-Login (`PUBLIC_VIEW=0` sperrt auch die Ansicht).
**Zugangsdaten (seit 0.6.0):** Passwort (scrypt-Hash) und InfluxDB-Adresse/Org/Bucket/Token liegen in der Tabelle `settings` (`admin_hash`, `influx_*`). Erster Start ohne Passwort → Ersteinrichtung im Browser (`POST /api/setup`, nur solange kein Hash existiert). Alte Umgebungsvariablen (`ADMIN_PASSWORD`, `INFLUX_*`) werden einmalig übernommen, danach gilt die DB. Einstellungen → Zugang und Datenquelle: Verbindung ändern + Test (Token nie angezeigt, leer = behalten), Passwort ändern (macht andere Sitzungen ungültig). Notfall: `ADMIN_PASSWORD_RESET` im Compose, danach entfernen. Backup der DB enthält den Token. Jahrestabelle: laufendes Jahr ist bei Erzeugung, Einspeisung, Vergütung, Ersparnis, Nutzen schon grün, wenn es alle ganzen Vorjahre übertrifft.

## Selbst-Update (seit 0.5.0, Watchtower entfällt)
- Image-CMD startet `launcher/launcher.js` (Heap 48 MB, RSS ca. 50 MB). Er startet die App als Kindprozess (`fork`, Heap 384 MB, IPC) aus `/data/app/<version>/` oder die Version im Image (`/app`, letzter Rückfall). Zustand in `/data/app/state.json` (auto, current, previous, bad, latest, lastError, lastUpdate). Ist die Image-Version neuer als die geladene, gewinnt das Image.
- Update: `https://api.github.com/repos/Apropo1710/SolarPilot/releases/latest` (Repo öffentlich, ohne Token, nur echte Releases), Paket + SHA-256 laden, eigener Tar-Leser (nur Dateien/Ordner, keine Pfade nach außen), nach `/data/app/<v>`, Neustart der App (Pause ca. 1 s lokal). Nur aktuelle + Vorversion bleiben liegen.
- Rückfall: App meldet sich nicht binnen 120 s (IPC `ready` + Gegenprobe `/api/me`) oder stürzt 3x in 10 min ab → Version kommt auf `bad`, zurück auf Vorversion bzw. Image. `bad`-Versionen werden nie wieder installiert (Fix = neue Versionsnummer).
- Automatik: 3 min nach Start, dann alle 6 h, wenn Schalter an (Standard an). Einstellungen → Update: Version, neueste Version mit Änderungsliste, Schalter, „Jetzt aktualisieren“ (Seite lädt nach dem Wechsel neu). API `GET/POST /api/update` (nur Admin).
- Freigabe = Version in `package.json` hochzählen und pushen, Commit-Text mit Zeilen `- …` als Änderungsliste für den Nutzer. Ohne neue Versionsnummer landet nichts auf der NAS. Achtung: neue Version muss mit dem Node im Image laufen (node:24); Datenbank-Änderungen rückfallverträglich halten (nur hinzufügen).
- Lokal geprüft (12.12., CI-unabhängig, nicht auf der NAS): Update 0.4.9→0.5.0 mitten im Historie-Aufbau, Aufbau lief danach weiter; App-RSS-Spitze 126 MB bei `--max-old-space-size=128`, 5 Jahre, 20 Messreihen; Stopp per SIGTERM beendet beide Prozesse; neueres Image gewinnt.

## Datenquelle (InfluxDB 2.7, Org/Bucket `solectrus`, Token nur als Umgebungsvariable)
Je Größe ein eigenes Measurement, Leistung in Watt: `inverter.power`, `house.power`, `grid.import_power`, `grid.export_power`, `battery.charging_power`, `battery.discharging_power`, `battery.soc`, Klima `custom_01.power` (Büro), `custom_02.power` (Schlafzimmer). Zusätzlich vorhanden, ungenutzt: `inverter_1..3.power`, `grid.export_limit`, `system.status`, `case.temperature`.
- Klima-Skript `Solectrus_Klimaverbrauch` (beim Nutzer in ioBroker): schreibt Stunden-Durchschnittsleistung als 5-Minuten-Punkte, nur abgeschlossene Stunden.
- Shelly: Measurement `shelly_<Geräte-ID>_Relay0`, Felder `power` (W) und `name` (Anzeigename), jede Minute. Übernahme in SolarPilot über "Aus Datenquelle übernehmen" (Flux-Erkennung nur mit Fake-Daten getestet, nicht gegen die echte InfluxDB).
- Anpassbar über `INFLUX_SERIES` (JSON, "Measurement.Feld").

## Preise (brutto, vom Nutzer eingetragen nach Rechnungen, Stand der Beratung)
30.04.2022: 28,72 ct / 7,59 €/Monat (eprimo, inkl. Stromsteuer); 01.07.2022: 24,29 / 7,59; 01.12.2022: 54,03 / 34,45; 01.10.2024: 33,53 / 12,05 (Yello, Stromsteuer vermutlich enthalten). Einspeisevergütung 6,5 ct. Lücke 15.04.2023 bis 30.09.2024 wird mit 54,03 weitergerechnet (Wunsch des Nutzers). Vor 30.04.2022 keine Kosten.

## Deployment (DSM Container Manager, Projekt `solarpilot`, Pfad `/volume1/docker/solarpilot`)
Ordner `/volume1/docker/solarpilot/data` muss VORHER existieren (DSM legt ihn nicht an). Compose als einzeiliges JSON, ab 0.6.0 ohne Geheimnisse (Passwort/Token werden im Browser eingerichtet; bei Update einer alten Installation werden sie aus den Variablen übernommen). Die Variablen erst entfernen, wenn 0.6.0 läuft (Rückfall auf 0.5.0 bräuchte sie noch):
```
{"services":{"solarpilot":{"image":"ghcr.io/apropo1710/solarpilot:latest","container_name":"solarpilot","restart":"unless-stopped","mem_limit":"512m","ports":["8090:8080"],"volumes":["/volume1/docker/solarpilot/data:/data"]}}}
```
Updates holt SolarPilot selbst (Einstellungen → Update), kein Watchtower mehr. Das Image muss nur bei einer Neuinstallation geholt werden. Backup = Datei `data/solarpilot.db`. PWA-Installation braucht HTTPS (DSM-Reverse-Proxy), über http nur normale Webseite.

## Lehren vom 12.12. (unbedingt beachten)
- **Speicher:** Die DS218+ hat 2 GB für alles. Ein Fehler von mir (je Stunde ein neuer `Intl.DateTimeFormat`) fraß bei "Gesamt" mehrere GB, der Container und andere Projekte stürzten ab. Jetzt: Formatter gecacht, InfluxDB-Antworten gestreamt, Heap 384 MB, Docker `mem_limit`. Vor jedem Push, der viele Daten lädt: 5 Jahre 5-Minuten-Werte, ca. 20 Messreihen, `node --max-old-space-size=128` testen (Fake-InfluxDB-Server lokal bauen, nicht im Repo; Messwerte nach Fix ca. 190 MB Spitze, "Gesamt" ca. 3,5 s).
- **Watchtower und DSM:** Beim Tausch benennt Docker Container um (`…-replacement-<id>`). Die Container-Manager-Oberfläche zeigt dann falsche Namen und Fehler "Container undefined", Stopp/Bereinigen/Löschen gehen nicht. Docker selbst ist in Ordnung (`docker ps -a`). Nicht gleichzeitig Projekt von Hand neu erstellen und Watchtower arbeiten lassen. Nach Pushes dem Nutzer Zeit lassen, nicht während seiner Tests pushen.
- **Aufräumen ohne Oberfläche:** DSM Aufgabenplaner, Benutzerdefiniertes Script, Benutzer root, volle Pfade nötig: `/usr/local/bin/docker rm -f <name> > /volume1/docker/solarpilot/aufraeumen.txt 2>&1`, Ausgabe als Datei lesen (E-Mail-Benachrichtigung ist nicht eingerichtet).
- Seit 0.5.0 baut ein Push auf `main` nur bei neuer Versionsnummer Release und Image; `[skip ci]` ist nicht mehr nötig.
- Bind-Mount-Ordner vorher anlegen; Container läuft als root (Schreibrechte auf NAS-Ordner).
- Browser-Cache: Dateien werden mit ETag ausgeliefert; Strg+F5 nach Updates, falls alt.
- Stale Async-Updates: Ansichten prüfen nach jedem `await` den `gen`-Zähler.

## Offene Fragen
- Umstellung auf 0.5.0 erledigt (12.12., Watchtower-Container per Aufgabenplaner entfernt, Projekt mit neuem Compose ohne Watchtower läuft laut Nutzer). Erstes echtes Update über den Starter auf der NAS (0.5.0→0.6.0) per Knopf „Jetzt aktualisieren“ lief laut Nutzer (12.12.) in wenigen Sekunden durch. Der automatische Weg (alle 6 h) ist noch nicht beobachtet (Release war nur 7 min alt). Compose auf der NAS läuft seit 12.12. 15:40 ohne Geheimnisse, Login nach Abmelden funktioniert (Nutzer bestätigt). Release 0.5.0 von GitHub laden/prüfen/entpacken mit echtem Release getestet (aus der Cloud, nicht von der NAS).
- Strompreisbremse (Entlastungsbetrag März/April 2023 auf der eprimo-Rechnung) nicht abgebildet, Nutzer entscheidet.
- Anschaffungskosten der Anlage noch nicht eingetragen (für Amortisation).
- Shelly-Übernahme per Knopf noch nicht vom Nutzer ausprobiert (Knopf heißt jetzt "Shelly-Steckdosen automatisch hinzufügen").
- Yello: ist die Stromsteuer im Verbrauchspreis enthalten? (Annahme ja)
- Auf der echten NAS ungemessen: Dauer des einmaligen Aufbaus, Speicherbedarf, Ladezeit. Nach dem Update im Container-Log/Speicheranzeige prüfen.
- Klimageräte-Kurven auf Plausibilität prüfen lassen.

## Sammelliste (gebündelt umsetzen, nicht einzeln pushen)
- GROSS, erst planen/vorlegen: Geräte-Erkennung für alle ioBroker-Hersteller (Datenpunkte mit Rolle value.power / Einheit W, Auswahlfenster mit Haken, nichts automatisch), Power-Datenpunkt per ioBroker-Objektbaum änderbar, ioBroker-/Influx-Adresse in Einstellungen änderbar. ENTSCHIEDEN 12.12.: Bote-Skript im ioBroker (Skript meldet Kandidaten an SolarPilot, holt die Auswahl ab, schreibt gewählte Datenpunkte nach Influx); kein REST-Adapter. Statt ioBroker-IP/Port stellt SolarPilot die Influx-Adresse in den Einstellungen ein. Nutzerwünsche 12.12.
- Scroll-Position: Beim Neuladen/Aktualisieren der Seite springt sie nach oben, soll an gleicher Stelle bleiben (Position je Ansicht merken und nach dem Aufbau wiederherstellen; 12.12. Wunsch, auch beim 15-s-Nachladen während des Historie-Aufbaus prüfen).
- Zähler-Verbraucher (kWh statt W)
- Strompreisbremse optional
- Live per Server-Push statt Abfrage alle 10 s (optional)

## Regeln des Nutzers
Eine Statusdatei, keine Altlasten, direkt auf `main`, Claude pusht selbst, keine Tokens in Git, nichts als getestet ausgeben, was nicht verifiziert ist (CI vs. Gerätetest trennen), Kleinigkeiten sammeln statt einzeln pushen, größere Umbauten erst kurz planen und vorlegen, kurze Zwischenmeldungen bei längerer Arbeit, keine Abos, HomePilot und KlimaPilot getrennt halten (HomePilot nur lesen).
