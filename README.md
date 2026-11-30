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

Dabei lieg## Benutzung

1. **Tag eintragen.** Pro Kalendertag Gewicht, Kalorien oder beides. Wählst du einen bereits erfassten Tag, stehen dessen Werte im Formular, so kannst du morgens das Gewicht und abends die Kalorien ergänzen.
2. **Plan anlegen.** Zielgewicht, Tageskalorien und Profil (Alter, Größe, Formelvariante, Aktivität). Das Profil liefert nur die Startschätzung, bis genug Kalorien eingetragen sind.
3. **Bedarf und Anpassungen ablesen.** „Kalorien anpassen“ listet, ab welchem Datum und Gewicht du die Kalorien um wie viel senken solltest, und den Erhaltungsbedarf am Ziel. Das Diagramm zeigt Messungen, Trend, Prognose und Ziel.
4. **Daten sichern.** „Export“ liefert alles als JSON. Der Import im Protokoll ergänzt nur fehlende Tage und Werte und akzeptiert auch Exporte der Version 0.1.

## Berechnung

- **Trend:** Mittel der Messungen der letzten sieben Kalendertage.
- **Bedarf aus deinen Daten:** In den letzten 28 Tagen Ø eingetragene Kalorien minus Gewichtsänderung (Regressionsgerade) × 7.700 kcal/kg. Nötig sind mindestens 7 Tage mit Kalorien und 4 Messungen über 10 Tage. Bis 21 Kalorientage über 21 Tage Messungen vorliegen, wird anteilig mit Mifflin-St.-Jeor × Aktivitätsfaktor gemischt. [Mifflin et al., 1990](https://pubmed.ncbi.nlm.nih.gov/2305711/)
- **Sinkender Bedarf:** pro kg Gewichtsverlust ca. 22 kcal/Tag weniger. [Hall et al., 2011](https://pubmed.ncbi.nlm.nih.gov/21872751/)
- **Anpassungen:** Die Prognose simuliert Tag für Tag. Hat sich die Bilanz um 100 kcal vom Plan entfernt, wird die Zufuhr in 50er-Schritten nachgezogen, nie unter 1.200 kcal. Zum Vergleich wird der Verlauf ohne Anpassung berechnet; dort pendelt sich das Gewicht ein.

Alles sind Modellschätzungen. Wasserhaushalt und Stoffwechselanpassung werden nicht abgebildet; neue Einträge korrigieren die Schätzung laufend.

gov/health-information/professionals/diabetes-discoveries-practice/nih-body-weight-planner)

## Entwickeln

TypeScript im Browser und auf dem Server, HTML, CSS, Canvas und Node.js. Die App hat keine npm-Laufzeitabhängigkeiten. Die SQLite-Datenbank ist versioniert und migriert Daten der Version 0.1 beim Start automatisch. Bedarfsschätzung und Prognose sind in `src/model.ts` als reine Funktionen vom Server und der Oberfläche getrennt.

```sh
npm ci
npm run typecheck
npm run lint
npm test
```
