# Cutterio

Lokales Gewichts- und Kalorientagebuch für eine Person. Cutterio schätzt aus deinen Einträgen den tatsächlichen Kalorienbedarf, prognostiziert den Gewichtsverlauf und zeigt, ab wann du die Kalorien senken solltest, weil der Bedarf mit dem Gewicht sinkt.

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

Dabei liegen die Daten standardmäßig in `data/cutterio.sqlite` (änderbar über `CUTTERIO_DB`).

## Benutzung

1. **Übersicht.** Gewicht mit 7-Tage-Trend, heutige Kalorien, geschätzter Erhaltungsbedarf und Ziel stehen in eigenen Karten. Die Oberfläche folgt dem hellen oder dunklen Systemdesign. Unten wechselst du zwischen Übersicht, Auswertung und Plan.
2. **Daten hinzufügen.** Über **+** Gewicht oder Kalorien auswählen, Wert und optional eine Notiz eintragen. Datum und Uhrzeit stehen auf jetzt; Gewicht akzeptiert Dezimalkommas. Jeder neue Eintrag ist eine eigene Messung, auch zur gleichen Minute.
3. **Details ansehen.** Gewicht- oder Kalorienkarte öffnen. T / W / M / 6M / J wechseln zwischen Tag, Woche, Monat, sechs Monaten und Jahr; die Fenster umfassen rollend 7 / 30 / 182 / 365 Tage und enden zunächst heute. Ziehen oder Wischen verschiebt den Chart, ein schneller Wisch einen ganzen Zeitraum. Pfeile und Pfeiltasten bewegen einen Tag, eine Woche (6M), einen Monat (J) oder eine Stunde (T); Bild auf/ab bewegt einen Zeitraum. Tippen oder Gedrückthalten zeigt Werte, Pos1/Ende den ersten/letzten Wert. Gewicht lässt sich in die Zukunft verschieben; **Ziel** zeigt bis zum prognostizierten Zieldatum (mit höchstens 90 Tagen Vorgeschichte). Ohne erreichbare Prognose bleibt Ziel deaktiviert. Tagesdiagramme verwenden genaue Uhrzeiten, Wochen/Monate tägliche Aggregate, längere Ansichten Wochen-/Monatsaggregate. Gewicht zeigt Minimum, Maximum und Tagesmittel; dazu Trend, Ziel und gegebenenfalls Prognose mit Schwankungsfläche. Kaloriendurchschnitte beziehen sich auf erfasste Tage, fehlende Tage gelten nicht als null.
4. **Messungen bearbeiten.** Unter „Alle Daten anzeigen“ eine Zeile antippen. Wert, Datum/Uhrzeit und Notiz lassen sich ändern; Löschen verlangt eine Bestätigung. Alte Messungen mit „Uhrzeit unbekannt“ erscheinen nicht als erfundene Uhrzeiten im Tagesdiagramm. Ohne Zeitänderung bleibt ihre Uhrzeit unbekannt.
5. **Auswertung.** Tageszeitfenster zeigen Gewichtsabweichung vom Trend, Standardabweichung und Anzahl. Für einen Morgen-Abend-Vergleich braucht jedes der beiden Fenster mindestens drei zeitlich bekannte Messungen. Weitere Karten zeigen Tagesspanne, typische Extremzeiten, Schwankung und die Bestandteile der Bedarfsschätzung.
6. **Plan.** Zielgewicht, Tageskalorien und Profil ausfüllen. Gültige Änderungen liefern eine Vorschau; „Plan speichern“ übernimmt sie dauerhaft. „Kalorien anpassen“ zeigt die Anpassungen, Zielprognose und Erhaltungsbedarf am Ziel. Die optionale Schwankung steuert die Prognosefläche.
7. **Daten sichern.** In „Auswertung“ CSV oder JSON exportieren und JSON-Backups importieren. Der Import akzeptiert aktuelle und alte Tagesexporte, überspringt Messungen mit identischer Art, Wert und Uhrzeit und lässt einen vorhandenen Plan bestehen.

Die Ansichten sind über `#uebersicht`, `#gewicht`, `#kalorien`, `#auswertung` und `#plan` erreichbar. Der Zurück-Button des Browsers funktioniert zwischen den Ansichten.

## Berechnung

- **Tageswerte:** Gewicht = arithmetisches Mittel aller Gewichtsmessungen des lokalen Tages; Kalorien = Summe aller Mahlzeiten/Snacks. Ohne Werte bleibt die jeweilige Größe leer (nicht 0 kcal). Jeder Tag zählt im Modell gleich viel, unabhängig von der Anzahl der Messungen.
- **Trend:** Mittel der Tagesgewichte der letzten sieben Kalendertage einschließlich des jeweiligen Tages. Bedarf, Prognose und Schwankung verwenden diese Tagesaggregate; ihre Formeln bleiben unverändert.
- **Tageszeitanalyse:** Abweichung jeder zeitlich bekannten Gewichtsmessung vom 7-Tage-Trend, nach Stunde und Zeitfenster (04–08, 08–11, 11–14, 14–17, 17–21, 21–04). Grenzen sind links einschließlich, rechts ausschließlich. Mittelwert und Stichproben-Standardabweichung gibt es ab drei Messungen. Die Tagesspanne ist der durchschnittliche Unterschied zwischen Maximum und Minimum an Tagen mit mindestens zwei zeitlich bekannten Gewichten. Extremzeiten werden als dezimale Stunden gemittelt, bei Gleichstand zunächst innerhalb des Tages.
- **Bedarf aus deinen Daten:** In den letzten 28 Tagen Ø eingetragene Kalorien minus Gewichtsänderung (Regressionsgerade) × 7.700 kcal/kg. Nötig sind mindestens 7 Tage mit Kalorien und 4 Messungen über 10 Tage. Bis 21 Kalorientage über 21 Tage Messungen vorliegen, wird anteilig mit Mifflin-St.-Jeor × Aktivitätsfaktor gemischt. [Mifflin et al., 1990](https://pubmed.ncbi.nlm.nih.gov/2305711/)
- **Sinkender Bedarf:** pro kg Gewichtsverlust ca. 22 kcal/Tag weniger. [Hall et al., 2011](https://pubmed.ncbi.nlm.nih.gov/21872751/)
- **Anpassungen:** Die Prognose simuliert Tag für Tag. Hat sich die Bilanz um 100 kcal vom Plan entfernt, wird die Zufuhr in 50er-Schritten nachgezogen, nie unter 1.200 kcal. Zum Vergleich wird der Verlauf ohne Anpassung berechnet; dort pendelt sich das Gewicht ein.

Alles sind Modellschätzungen. Wasserhaushalt und Stoffwechselanpassung werden nicht abgebildet; neue Einträge korrigieren die Schätzung laufend.

## Daten

Version **0.3.0** speichert einzelne Messungen in SQLite (Schema `user_version = 3`): ID, Art (`weight`/`calories`), Wert, lokale Uhrzeit mit Minutenauflösung, optionaler UTC-Offset in Minuten östlich von UTC, Kennzeichen für bekannte Uhrzeit, Server-Erstellzeit und optionale Notiz (max. 200 Zeichen). Lokale Uhrzeiten werden nicht in UTC umgerechnet. Neue Messungen werden immer angehängt.

Die Migration läuft vollständig in einer Transaktion und wandelt alte Tageswerte in bis zu zwei Messungen um. Sie erhalten 12:00 als Platzhalter und `timeKnown = false`; sie zählen für Tageswerte, aber nicht für Tageszeitstatistiken. Wiederholte Starts migrieren nicht erneut. Einstellungen bleiben erhalten.

`GET /api/state` liefert `{settings, measurements}`, nach Uhrzeit und ID sortiert. Anlegen erfolgt über `POST /api/measurements` (ein Objekt oder `{measurements: [...]}` mit bis zu zwei Messungen atomar), Bearbeiten/Löschen über `PUT`/`DELETE /api/measurements/:id`. Die alten `/api/entries`-Routen entfallen. Beim Bearbeiten bleiben Erstellzeit und eine unbekannte Uhrzeit erhalten; eine geänderte Uhrzeit gilt als bekannt.

`GET /api/export` liefert `{version: 3, settings, measurements}`; `GET /api/export.csv` die Spalten `id,kind,value,at,tz_offset,time_known,note`. `POST /api/import` validiert die gesamte Sicherung vor dem atomaren Import und liefert `{state, addedMeasurements, addedPlan}`. Importierte IDs werden neu vergeben. Identische Art/Wert/Uhrzeit werden nur beim Import übersprungen; andere Werte am selben Zeitpunkt bleiben getrennt.

## Entwickeln

TypeScript im Browser und auf dem Server, HTML, CSS, Canvas und Node.js. Die App hat keine npm-Laufzeitabhängigkeiten. Die SQLite-Datenbank ist versioniert und migriert ältere Datenbanken beim Start automatisch. Bedarfsschätzung und Prognose sind in `src/model.ts` als reine Funktionen vom Server und der Oberfläche getrennt.

```sh
npm ci
npm run typecheck
npm run lint
npm test
```
