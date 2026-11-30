# Cutterio

Lokales Gewichtstagebuch für eine Person. Cutterio verbindet tägliche Messungen, eine geglättete Gewichtskurve und einen individuell einstellbaren Kalorienplan.

## Starten

Mit Docker Compose im Projektordner:

```sh
docker compose up -d --build
```

Danach [Cutterio öffnen](http://localhost:2445). Die SQLite-Daten liegen im Docker-Volume `cutterio-data` und überstehen Container-Neustarts. `docker compose down` stoppt Cutterio und lässt das Volume bestehen.

Wenn du Cutterio auf einem Handy im selben vertrauenswürdigen WLAN nutzen willst, setze `CUTTERIO_BIND_IP` in einer lokalen `.env` auf die WLAN-IP deines Rechners, etwa `192.168.1.25`. Starte Compose erneut und öffne auf dem Handy `http://<WLAN-IP>:2445`. Geräte mit Zugriff auf diese Adresse können Daten lesen und ändern. Standardmäßig ist der Port nur auf dem Rechner selbst erreichbar.

Alternativ läuft Cutterio mit Node.js 24 oder neuer:

```sh
npm ci
npm run build
npm start
```

Dabei liegt die Datenbank unter `data/cutterio.sqlite`. `CUTTERIO_DB` überschreibt den Datenbankpfad.

## Benutzung

1. **Gewicht eintragen.** Pro Kalendertag gibt es einen Messwert. Im Protokoll lassen sich Messungen korrigieren oder löschen.
2. **Kalorienplan anlegen.** Zielgewicht, optionales Zieldatum, Prognosedauer und Bedarf einstellen. Zur Auswahl stehen konstante Kalorien, frei wählbare Refeed-Tage und sieben individuelle Wochenwerte. Ein vollständiger Entwurf erscheint sofort in der Vorschau.
3. **Verlauf vergleichen.** Das Diagramm zeigt Messungen, Trend, Prognose und Ziel. Mit Zeiger, Tippen oder Pfeiltasten lassen sich einzelne Punkte ablesen. Der Wochenplan zeigt die nächsten sieben Tage. Bei Messungen in beiden Wochen zeigt der Trend die Veränderung gegenüber den sieben Tagen davor. Unter „Strategien vergleichen“ stehen Tageskalorien, geschätzter Zieltermin und prognostiziertes Gewicht für alle drei Strategien nebeneinander.
4. **Daten exportieren.** Über „Export“ erhältst du Messungen und Einstellungen als JSON. Im Protokoll kannst du diese Sicherung wieder importieren. Cutterio ergänzt fehlende Messungen und übernimmt den Kalorienplan, falls noch keiner gespeichert ist.

## Berechnung

Der 7-Tage-Trend mittelt vorhandene Messungen in einem rollierenden Fenster von sieben Kalendertagen. Die Prognose startet heute beim jüngsten Trendwert. Für die Bedarfsberechnung nutzt Cutterio die Mifflin-St.-Jeor-Formel mal Aktivitätsfaktor oder den eingegebenen eigenen Gesamtbedarf als Startwert. Der Bedarf ändert sich im Modell mit dem prognostizierten Gewicht. Die Kalorienbilanz eines Tages verändert das Folgegewicht anhand eines pauschalen Umrechnungswerts von 7.700 kcal pro kg. [Mifflin et al., 1990](https://pubmed.ncbi.nlm.nih.gov/2305711/)

Der Zieltermin und das Gewicht am Zieldatum sind Modellschätzungen. Reale Gewichtsverläufe hängen zusätzlich von Wasserhaushalt, Körperzusammensetzung und Stoffwechselanpassungen ab. [NIDDK zum dynamischen Gewichtsmodell](https://www.niddk.nih.gov/health-information/professionals/diabetes-discoveries-practice/nih-body-weight-planner)

## Entwickeln

TypeScript im Browser und auf dem Server, HTML, CSS, Canvas und Node.js. Die App hat keine npm-Laufzeitabhängigkeiten. Die SQLite-Datenbank verwendet eine versionierte Initialisierung. Kalorienstrategien und Prognose sind in `src/model.ts` als reine Funktionen vom Server und der Oberfläche getrennt.

```sh
npm ci
npm run typecheck
npm run lint
npm test
```
