# Status SolarPilot (Übergabe, Stand 12.12.2026 nachmittags, Version 0.3.2)

Eigene Web-App als SOLECTRUS-Ersatz ohne Abo. Läuft beim Nutzer (Andreas) auf der Synology DS218+ (192.168.178.27:8090), Daten aus der InfluxDB der SOLECTRUS-Installation. Alles funktioniert nach einem schweren Zwischenfall am 12.12. (siehe Lehren).

## Aufbau
- Node.js 22+ ohne Abhängigkeiten (`node:sqlite`, `fetch`), Dateien: `src/server.js` (HTTP, API, Login), `src/calc.js` (Zeiträume, Preise, Kosten, rein), `src/influx.js` (Flux, gestreamtes CSV), `src/store.js` (Stundenwerte-Speicher und Hintergrund-Abgleich), `src/db.js` (SQLite: Preise, Verbraucher, Einstellungen), `src/auth.js`, `src/config.js`.
- Frontend ohne Build in `public/` (`app.js`, `style.css`, `index.html`, `sw.js`, Manifest). Eigene SVG-Liniendiagramme in echter Pixelbreite.
- Tests: `npm test` (17 Node-Tests). CI auf GitHub: Tests, dann Image `ghcr.io/apropo1710/solarpilot:latest` (öffentlich) bei jedem Push auf `main`.
- `iobroker/shelly-to-influx.js`: ioBroker-Skript, schreibt alle Shelly-Steckdosen in die InfluxDB (läuft beim Nutzer, 9 von 11 online, 2 nur im Sommer).

## Schnelles Laden (seit 0.3)
- Stundenmittel aller gebrauchten Messreihen liegen in SQLite (Tabellen `series`, `hours`, Werte in W). Die Ansichten lesen nur dort, nie mehr Jahre aus der InfluxDB.
- Abgleich im Hintergrund (`store.js`): erst die letzten 6 h, dann Historie rückwärts in Wochen-Stücken mit 300 ms Pause bis 2022-01-01. Danach alle 5 min die letzten 6 h, stündlich 48 h (verspätete Werte, z. B. Klima-Skript). Nach NAS-Pause wird die Lücke in Wochen-Stücken aufgeholt. Neuer Verbraucher: eigene Historie wird nachgeladen; entfernter Verbraucher: seine Werte werden gelöscht.
- Kosten werden weiter bei Bedarf aus den Stundenwerten gerechnet (Preise änderbar). Rechnung in Monats-Stücken mit Pausen, Server bleibt erreichbar. Gesamt/Jahr/langer Zeitraum: sofort letzter Stand, im Hintergrund neu (nacheinander, nie parallel). Gesamt nach Monaten wird aus Tageswerten zusammengefasst (ein Durchlauf). Gesamt und Rekorde werden vorab gerechnet (höchstens 1x pro Minute).
- Browser merkt sich die letzten 40 Antworten (`localStorage`) und zeigt sie sofort, frische Daten ersetzen sie. Während des Aufbaus Hinweis mit Prozent, Ansicht lädt alle 15 s nach.
- Messung lokal (Fake-InfluxDB, 5 Jahre, 20 Messreihen, `--max-old-space-size=128`): Aufbau ca. 95 s, RSS-Spitze 127 MB (vorher 190 MB), DB-Datei 22 MB, Gesamt kalt ca. 0,35 s, danach 15–20 ms, Tag ca. 10 ms, Event-Loop-Verzögerung max. 10 ms. Auf der NAS ungemessen (CPU langsamer, Aufbau abhängig von der InfluxDB).

## Funktionen (Version 0.3.2)
Übersicht (Live-Kacheln, Energiefluss, Tag/Woche/Monat/Jahr/Gesamt/eigener Zeitraum (von–bis, Auflösung automatisch: bis 3 Tage Stunden, bis 120 Tage Tage, sonst Monate), Umschalter Leistung/Energie und Kosten, Autarkie, Eigenverbrauch), Verbraucher (Kosten je Verbraucher, Rest vom Haus), Finanzen (Nutzen, Amortisation mit Anschaffungskosten), Vergleich (Jahre als Linien, Rekorde), Layout bleibt bei 1000 px Breite (breiter war dem Nutzer zu unübersichtlich, 12.12. zurückgenommen), Vollbild-Knopf oben rechts (nur wo der Browser es kann). Hinweis zu "Rest auf 0" entfernt (verwirrte den Nutzer). Energiefluss: Netz-Linie läuft jetzt richtig (Bezug vom Netz zum Haus). Diagramme: Legende antippen blendet Linien aus (gespeichert im Browser, gilt für alle Diagramme), Zoom mit ＋/−/Alles, Verschieben durch Ziehen oder Laufleiste. Einstellungen (Preise brutto mit Netto-Umschalter, Einspeisevergütung als Einzelwert, Anschaffungskosten, Verbraucher inkl. Knopf "Shelly-Steckdosen automatisch hinzufügen" mit Hilfetext, "Datenquelle prüfen", Abmelden oben). Ansicht öffentlich im Netz, nur Einstellungen mit Admin-Login (`ADMIN_PASSWORD`, `PUBLIC_VIEW=0` sperrt auch die Ansicht).

## Datenquelle (InfluxDB 2.7, Org/Bucket `solectrus`, Token nur als Umgebungsvariable)
Je Größe ein eigenes Measurement, Leistung in Watt: `inverter.power`, `house.power`, `grid.import_power`, `grid.export_power`, `battery.charging_power`, `battery.discharging_power`, `battery.soc`, Klima `custom_01.power` (Büro), `custom_02.power` (Schlafzimmer). Zusätzlich vorhanden, ungenutzt: `inverter_1..3.power`, `grid.export_limit`, `system.status`, `case.temperature`.
- Klima-Skript `Solectrus_Klimaverbrauch` (beim Nutzer in ioBroker): schreibt Stunden-Durchschnittsleistung als 5-Minuten-Punkte, nur abgeschlossene Stunden.
- Shelly: Measurement `shelly_<Geräte-ID>_Relay0`, Felder `power` (W) und `name` (Anzeigename), jede Minute. Übernahme in SolarPilot über "Aus Datenquelle übernehmen" (Flux-Erkennung nur mit Fake-Daten getestet, nicht gegen die echte InfluxDB).
- Anpassbar über `INFLUX_SERIES` (JSON, "Measurement.Feld").

## Preise (brutto, vom Nutzer eingetragen nach Rechnungen, Stand der Beratung)
30.04.2022: 28,72 ct / 7,59 €/Monat (eprimo, inkl. Stromsteuer); 01.07.2022: 24,29 / 7,59; 01.12.2022: 54,03 / 34,45; 01.10.2024: 33,53 / 12,05 (Yello, Stromsteuer vermutlich enthalten). Einspeisevergütung 6,5 ct. Lücke 15.04.2023 bis 30.09.2024 wird mit 54,03 weitergerechnet (Wunsch des Nutzers). Vor 30.04.2022 keine Kosten.

## Deployment (DSM Container Manager, Projekt `solarpilot`, Pfad `/volume1/docker/solarpilot`)
Ordner `/volume1/docker/solarpilot/data` muss VORHER existieren (DSM legt ihn nicht an). Compose als einzeiliges JSON, Token und Passwort nur dort:
```
{"services":{"solarpilot":{"image":"ghcr.io/apropo1710/solarpilot:latest","container_name":"solarpilot","restart":"unless-stopped","mem_limit":"512m","ports":["8090:8080"],"volumes":["/volume1/docker/solarpilot/data:/data"],"environment":{"INFLUX_TOKEN":"HIER_TOKEN","ADMIN_PASSWORD":"HIER_PASSWORT"}},"watchtower":{"image":"nickfedor/watchtower:latest","container_name":"solarpilot-watchtower","restart":"unless-stopped","mem_limit":"64m","command":["solarpilot"],"volumes":["/var/run/docker.sock:/var/run/docker.sock"],"environment":{"WATCHTOWER_POLL_INTERVAL":"120","WATCHTOWER_CLEANUP":"true"}}}}
```
Watchtower prüft alle 2 Minuten und aktualisiert automatisch (Nutzer verlangt automatische Updates). Backup = Datei `data/solarpilot.db`. PWA-Installation braucht HTTPS (DSM-Reverse-Proxy), über http nur normale Webseite.

## Lehren vom 12.12. (unbedingt beachten)
- **Speicher:** Die DS218+ hat 2 GB für alles. Ein Fehler von mir (je Stunde ein neuer `Intl.DateTimeFormat`) fraß bei "Gesamt" mehrere GB, der Container und andere Projekte stürzten ab. Jetzt: Formatter gecacht, InfluxDB-Antworten gestreamt, Heap 384 MB, Docker `mem_limit`. Vor jedem Push, der viele Daten lädt: 5 Jahre 5-Minuten-Werte, ca. 20 Messreihen, `node --max-old-space-size=128` testen (Fake-InfluxDB-Server lokal bauen, nicht im Repo; Messwerte nach Fix ca. 190 MB Spitze, "Gesamt" ca. 3,5 s).
- **Watchtower und DSM:** Beim Tausch benennt Docker Container um (`…-replacement-<id>`). Die Container-Manager-Oberfläche zeigt dann falsche Namen und Fehler "Container undefined", Stopp/Bereinigen/Löschen gehen nicht. Docker selbst ist in Ordnung (`docker ps -a`). Nicht gleichzeitig Projekt von Hand neu erstellen und Watchtower arbeiten lassen. Nach Pushes dem Nutzer Zeit lassen, nicht während seiner Tests pushen.
- **Aufräumen ohne Oberfläche:** DSM Aufgabenplaner, Benutzerdefiniertes Script, Benutzer root, volle Pfade nötig: `/usr/local/bin/docker rm -f <name> > /volume1/docker/solarpilot/aufraeumen.txt 2>&1`, Ausgabe als Datei lesen (E-Mail-Benachrichtigung ist nicht eingerichtet).
- Doku-Pushes mit `[skip ci]` in der Commit-Nachricht, sonst baut CI ein neues Image und Watchtower tauscht den Container.
- Bind-Mount-Ordner vorher anlegen; Container läuft als root (Schreibrechte auf NAS-Ordner).
- Browser-Cache: Dateien werden mit ETag ausgeliefert; Strg+F5 nach Updates, falls alt.
- Stale Async-Updates: Ansichten prüfen nach jedem `await` den `gen`-Zähler.

## Offene Fragen
- Strompreisbremse (Entlastungsbetrag März/April 2023 auf der eprimo-Rechnung) nicht abgebildet, Nutzer entscheidet.
- Anschaffungskosten der Anlage noch nicht eingetragen (für Amortisation).
- Shelly-Übernahme per Knopf noch nicht vom Nutzer ausprobiert (Knopf heißt jetzt "Shelly-Steckdosen automatisch hinzufügen").
- Yello: ist die Stromsteuer im Verbrauchspreis enthalten? (Annahme ja)
- Auf der echten NAS ungemessen: Dauer des einmaligen Aufbaus, Speicherbedarf, Ladezeit. Nach dem Update im Container-Log/Speicheranzeige prüfen.
- Klimageräte-Kurven auf Plausibilität prüfen lassen.

## Sammelliste (gebündelt umsetzen, nicht einzeln pushen)
- Favicon (SVG, PNG 32/180, favicon.ico für Favoriten/Passwortmanager), Nutzerwunsch 12.12.
- Preise im Admin nach Datum sortieren (beim Laden, nach neuem Eintrag, beim Speichern)
- GROSS, erst planen/vorlegen: Selbst-Update in den Einstellungen (Schalter automatisch an/aus, Knopf „Jetzt aktualisieren“). Plan: Image = kleiner Starter + Notfall-Version, App-Dateien in /data/app, Updates aus GitHub-Releases (https, Prüfsumme, Rückfall auf Vorversion), kein Docker-Zugriff, Watchtower entfällt. Pushes landen dann nicht mehr automatisch auf der NAS, nur Releases.
- GROSS, erst planen/vorlegen: Geräte-Erkennung für alle ioBroker-Hersteller (Datenpunkte mit Rolle value.power / Einheit W, Auswahlfenster mit Haken, nichts automatisch), Power-Datenpunkt per ioBroker-Objektbaum änderbar, ioBroker-/Influx-Adresse in Einstellungen änderbar. ENTSCHIEDEN 12.12.: Bote-Skript im ioBroker (Skript meldet Kandidaten an SolarPilot, holt die Auswahl ab, schreibt gewählte Datenpunkte nach Influx); kein REST-Adapter. Statt ioBroker-IP/Port stellt SolarPilot die Influx-Adresse in den Einstellungen ein. Nutzerwünsche 12.12.
- Zeitraumwechsel (Tag/Woche/Monat/Jahr …) baut die ganze Seite neu (`viewHome`/`viewConsumers` rufen sich aus dem Picker selbst auf und ersetzen `main.innerHTML`): Live-Kacheln und Energiefluss verschwinden kurz. Besser: nur Diagrammkarte und Summen neu laden, Kacheln/Fluss/Picker stehen lassen, altes Diagramm bis zur Antwort sichtbar (ggf. leicht abdunkeln). Dabei auch Fehler beheben: jeder Wechsel startet in `viewHome` einen weiteren Live-Timer (`setInterval 10 s`), ohne die alten zu stoppen (nur `route()` räumt auf) -> immer mehr Live-Abfragen an die InfluxDB. Nutzer 12.12.
- Energiefluss genauer darstellen: aktuell laufen alle Linien über einen Mittelpunkt, dadurch wirkt es, als speise PV immer das Haus. Beispiel 12.12.: PV 0,29, Haus 0,92, Netzbezug 0,92, Akku lädt 0,29 bei 0 % (Bilanz stimmt, vermutlich Akkuschutz-Ladung der SENEC): PV lädt den Akku, Netz versorgt das Haus. Besser: Linien nach Bilanz (PV→Haus, PV→Akku, PV→Netz, Netz→Haus, Netz→Akku, Akku→Haus) statt über einen Mittelpunkt. Nutzer 12.12.
- Vergleich: Jahrestabelle (2022 ist unvollständig: Anlage seit 04.2022 in Betrieb, Daten beginnen dann, im Vergleich als „ab April“ kennzeichnen)
- Vergleich: Jahrestabelle (Zeilen = Kennzahlen wie Erzeugung, Verbrauch, Netzbezug, Einspeisung, Autarkie, Eigenverbrauch, Netzkosten, Ersparnis, Einspeisevergütung, Nutzen; Spalten = Jahre), bestes Jahr je Zeile hervorheben, laufendes Jahr als „bisher“ kennzeichnet oder auf gleichen Zeitraum der Vorjahre beziehen (sonst unfairer Vergleich). Daten kommen schon aus `/api/range?range=all` (Monate je Jahr summieren). Wunsch Nutzer 12.12.
- Passwort im Admin änderbar (aktuell nur Umgebungsvariable)
- Zähler-Verbraucher (kWh statt W)
- CI: Image nur bauen, wenn sich Code ändert (`paths-ignore: ['**.md']`)
- Selbst-Update als Ersatz für Watchtower prüfen (Image fix, App-Dateien im Volume, Updater holt Releases), nur falls Watchtower wieder Probleme macht; erst planen und vorlegen
- Strompreisbremse optional
- Live per Server-Push statt Abfrage alle 10 s (optional)

## Regeln des Nutzers
Eine Statusdatei, keine Altlasten, direkt auf `main`, Claude pusht selbst, keine Tokens in Git, nichts als getestet ausgeben, was nicht verifiziert ist (CI vs. Gerätetest trennen), Kleinigkeiten sammeln statt einzeln pushen, größere Umbauten erst kurz planen und vorlegen, kurze Zwischenmeldungen bei längerer Arbeit, keine Abos, HomePilot und KlimaPilot getrennt halten (HomePilot nur lesen).
