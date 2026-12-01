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

1. **Messung eintragen.** Datum und Uhrzeit sind auf jetzt voreingestellt. Gewicht und/oder Kalorien einer Mahlzeit bzw. eines Snacks speichern. Jeder Wert wird ein eigener Datensatz, auch bei gleicher Minute. Im Protokoll lassen sich einzelne Messungen bearbeiten und löschen.
2. **Plan anlegen.** Zielgewicht, Tageskalorien und Profil (Alter, Größe, Formelvariante, Aktivität). Das Profil liefert nur die Startschätzung, bis genug Kalorien eingetragen sind.
3. **Bedarf und Anpassungen ablesen.** „Kalorien anpassen“ listet, ab welchem Datum und Gewicht du die Kalorien um wie viel senken solltest, und den Erhaltungsbedarf am Ziel. Das Diagramm zeigt Messungen, Trend, Prognose und Ziel.
4. **Daten sichern.** JSON enthält alle Messungen und den Plan. CSV exportiert einzelne Messungen für Excel/Python. Der Import akzeptiert Version 0.3 sowie alte Tagesexporte aus 0.1/0.2 und überspringt Messungen mit identischer Art, Wert und Uhrzeit. Ein vorhandener Plan bleibt erhalten.

## Berechnung

- **Tageswerte:** Gewicht = arithmetisches Mittel aller Gewichtsmessungen des lokalen Tages; Kalorien = Summe aller Mahlzeiten/Snacks. Ohne Werte bleibt die jeweilige Größe leer (nicht 0 kcal). Jeder Tag zählt im Modell gleich viel, unabhängig von der Anzahl der Messungen.
- **Trend:** Mittel der Tagesgewichte der letzten sieben Kalendertage einschließlich des jeweiligen Tages. Bedarf, Prognose und Schwankung verwenden diese Tagesaggregate; ihre Formeln bleiben unverändert.
- **Tageszeitanalyse (Modell, Oberfläche folgt):** Abweichung jeder zeitlich bekannten Gewichtsmessung vom 7-Tage-Trend, nach Stunde und Zeitfenster (04–08, 08–11, 11–14, 14–17, 17–21, 21–04). Grenzen sind links einschließlich, rechts ausschließlich. Mittelwert und Stichproben-Standardabweichung gibt es ab drei Messungen. Die Tagesspanne ist der durchschnittliche Unterschied zwischen Maximum und Minimum an Tagen mit mindestens zwei zeitlich bekannten Gewichten. Extremzeiten werden als dezimale Stunden gemittelt, bei Gleichstand zunächst innerhalb des Tages. Kalorienanteile werden pro Tag berechnet und dann über Tage gleich gewichtet; Tage mit unbekannten Mahlzeiten-Uhrzeiten oder Gesamtsumme 0 werden ausgeschlossen.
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
