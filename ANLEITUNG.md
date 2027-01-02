# OpenAthlete Side Tools – Installation auf Unraid

Masseneditor, Garmin-Import und Plan-Sync (OpenAthlete-Plan → Garmin) für eine selbst gehostete OpenAthlete-Instanz.

Der Editor läuft als zusätzlicher Container im bestehenden OpenAthlete-Stack.
Er meldet sich mit deinem OpenAthlete-Konto an und ändert Aktivitäten über die
offizielle Schnittstelle der App (wie beim Bearbeiten in der App selbst).
Nach einer Sportart-Änderung berechnet OpenAthlete Rekorde und Belastung daher
selbst neu. In die Datenbank schreibt der Editor nicht direkt.

## Was er kann

- **Filtern** nach Name (Kürzel, auf Wunsch als ganzes Wort oder Regex), Sportart, Ausrüstung, Zeitraum
- **Massenänderung** der ausgewählten Aktivitäten:
  - Sportart setzen
  - Ausrüstung (Rad/Schuh) zuordnen oder entfernen
  - Name: Suchen & Ersetzen oder neuer Name nach Vorlage mit Platzhaltern
    `{name} {nr} {datum} {tag} {monat} {jahr} {km} {rad} {sport}`
    (fortlaufende Nummer mit Startwert, Stellenzahl und Reihenfolge)
- **Regeln** nach Kürzel, z. B. `M9` → Velomobil + „Velomobil M9“. Sie werden
  gespeichert und lassen sich nach jedem Garmin-Sync mit einem Klick erneut anwenden.
- **Vorschau** jeder Änderung in der Tabelle (alt → neu), bevor etwas passiert
- **Rückgängig** für die letzte Änderung
- **Protokoll** aller Änderungen in `data/aenderungen.log`
- **Garmin-Verlauf importieren** (Reiter „Garmin-Import“): beliebig langer Zeitraum,
  automatisch in 28-Tage-Abschnitte geteilt, läuft im Container weiter (siehe unten)
- **Neue Aktivitäten holen** mit einem Klick (oben rechts): holt alles seit dem letzten
  Import und wendet danach automatisch deine Regeln an
- **Namen aus Garmin übernehmen**: in Garmin umbenannt, in OpenAthlete automatisch mitgeändert
- **Ausrüstung aus dem Garmin-Export**: Schuhe und Räder anlegen und den Aktivitäten zuordnen
- **Garmin-Export importieren**: die große ZIP aus „Daten exportieren“ von Garmin Connect,
  inklusive **Multisport** (Triathlon wird in Schwimmen, Wechsel, Rad, Laufen geteilt)

## 1. Dateien auf den Server kopieren

Auf dem Unraid-Server soll diese Struktur entstehen:

```
/mnt/user/appdata/openathlete-editor/
├── app/
│   ├── server.js
│   ├── garmin-import.js
│   ├── export-import.js
│   ├── garmin-names.js
│   ├── gear-import.js
│   ├── fit.js
│   ├── zip.js
│   └── public/
│       ├── index.html
│       └── rules.js
└── data/            (leer, wird vom Editor befüllt)
```

**Variante A – über die Netzwerkfreigabe (am einfachsten):**
Ist die Freigabe `appdata` per SMB erreichbar (`\\TOWER\appdata`, „TOWER“ = Name
deines Servers), kopierst du den Ordner `app` nach
`\\TOWER\appdata\openathlete-editor\app` und legst daneben einen leeren Ordner `data` an.

Ist `appdata` nicht freigegeben: Unraid → *Shares* → `appdata` → *SMB Security
Settings* → Export auf „Yes“ (oder „Yes (hidden)“) stellen.
Oder du kopierst die Dateien in eine andere Freigabe und passt die zwei Pfade
beim Service `editor` in der Compose-Datei an.

## 2. Compose-Datei ersetzen

Im Docker Compose Manager beim Stack `openathlete` → *Edit Stack* → *Compose File*
den kompletten Inhalt durch [`examples/docker-compose.unraid.yml`](examples/docker-compose.unraid.yml) ersetzen.
Gegenüber deiner bisherigen Datei sind der Block `editor:` (mit Gateway-Variablen und dem Netz `garmin-net`) und das externe Netz `garmin-net` dazugekommen. Prüf vorher, ob die Pfade bei `postgres` und `redis` zu deinen bisherigen passen.

### Alternative: fertiges Image von GitHub (ohne Dateien kopieren)

GitHub baut automatisch ein fertiges Image. Damit entfällt Schritt 1, und der
Block `editor:` sieht so aus:

```yaml
  editor:
    image: ghcr.io/schwaxi/openathlete-side-tools:latest
    environment:
      OA_API_URL: http://api:3000
      GARMIN_GATEWAY_URL: http://garmin-gateway:8080
      GARMIN_GATEWAY_TOKEN: ${GARMIN_GATEWAY_TOKEN:?}
      GARMIN_ACCOUNT: ${GARMIN_ACCOUNT:-default}
    volumes:
      - /mnt/user/appdata/openathlete-editor/data:/data
    ports:
      - "${EDITOR_PORT:-8096}:8080"
    depends_on:
      api:
        condition: service_healthy
    restart: unless-stopped
    networks:
      - openathlete-network
      - garmin-net
```

Dazu am Ende der Compose-Datei das externe Netz ergänzen (einmalig auf dem Server `docker network create garmin-net`):

```yaml
networks:
  openathlete-network:
    driver: bridge
  garmin-net:
    external: true
```

Und in der `.env` des Stacks dasselbe `GARMIN_GATEWAY_TOKEN` wie im [Garmin Gateway](https://github.com/schwaxi/garmin-gateway) setzen:

```env
GARMIN_GATEWAY_TOKEN=dasselbe-token-wie-im-gateway
```

Updates holt dann „Update Stack“ automatisch mit, wie bei OpenAthlete selbst.

Optional in der Env-Datei einen anderen Port setzen (Standard 8096):

```env
EDITOR_PORT=8096
```

Prüfen, ob der Port frei ist: `ss -tln | grep :8096` (keine Ausgabe = frei).

## 3. Starten

*Compose Up* klicken. Danach `http://<unraid-ip>:8096` öffnen und mit deinen
OpenAthlete-Zugangsdaten anmelden.

## Benutzung (Kurzfassung)

1. **Aktivitäten laden** (Zeitraum leer = alle).
2. Links filtern, z. B. Name enthält `M9`.
3. **Alle gefilterten auswählen** oder einzelne anhaken.
4. Rechts Sportart, Ausrüstung und/oder Name einstellen. Die Tabelle zeigt sofort,
   was sich ändern würde (gelb markiert).
5. **Änderungen anwenden** → bestätigen → Fortschritt abwarten.
6. Falls etwas nicht passt: **Letzte Änderung rückgängig machen**.

**Regeln** (Reiter rechts oben): Kürzel eintragen, Sportart und Ausrüstung wählen,
*Regeln speichern*. Nach jedem neuen Import einfach *Regeln anwenden* klicken.
Beim Holen über den Editor (siehe unten) passiert das automatisch.

## Neue Aktivitäten holen

Der Button **⟳ Neue Aktivitäten holen** oben rechts holt alle Garmin-Aktivitäten
seit dem letzten Import bis heute (beim allerersten Mal die letzten 7 Tage).
Danach wendet der Editor deine **Regeln** auf diesen Zeitraum an, also Sportart und
Ausrüstung nach Kürzel. Oben rechts steht anschließend z. B. „✓ 3 neu · 2 per Regel angepasst“.

- Unter *Garmin-Import* kannst du **„Beim Öffnen des Editors automatisch holen“**
  einschalten. Dann startet das Holen bei jedem Öffnen bzw. Anmelden von selbst
  (höchstens alle 30 Minuten). Die Einstellung gilt pro Browser.
- Damit nur noch der Editor importiert, in OpenAthlete unter *Settings → Connectors →
  Garmin* das Häkchen **„Jede Stunde automatisch die letzten sieben Tage prüfen“**
  ausschalten. **„Import meiner Garmin-Aktivitäten erlauben“** muss an bleiben.
- Die Regeln gelten für alle Aktivitäten im geholten Zeitraum. Hast du dort eine
  Fahrt mit Kürzel von Hand anders eingestellt, setzt die Regel sie wieder zurück.

## Namen aus Garmin übernehmen

OpenAthlete übernimmt den Namen einer Garmin-Aktivität nur beim ersten Import.
Benennst du sie danach in Garmin Connect um, bleibt in OpenAthlete der alte Name.
Mit dieser Funktion reicht es, Namen **nur in Garmin** zu ändern.

1. Unter *Garmin-Import → Namen aus Garmin übernehmen* den **Garmin Personal API Key**
   eintragen, also denselben wie in OpenAthlete unter *Settings → Connectors → Garmin*.
   Der Key wird im [Garmin Gateway](https://github.com/schwaxi/garmin-gateway) gespeichert und dort sofort
   bei Garmin geprüft. Der Editor selbst speichert keinen Key mehr (`data/garmin-key.json` wird nicht mehr
   verwendet und kann gelöscht werden).
2. Einmal **Unterschiede suchen** (ohne „Von“ = ganzer Bestand). Der Editor zeigt eine
   Liste „Jetzt in OpenAthlete → Name in Garmin“. Was du anhakst, wird übernommen.
3. Ab dann gleicht **Neue Aktivitäten holen** jedes Mal auch die Namen der letzten 30 Tage
   ab. Die Tage kannst du einstellen, das Häkchen kann auch aus.

- Die Zuordnung läuft über die Startzeit, denn die Garmin-ID gibt OpenAthlete nicht heraus.
- **Übernommen wird nur, was in Garmin geändert wurde.** Der Editor merkt sich bei jedem
  Abgleich den Garmin-Namen. Hast du eine Aktivität in OpenAthlete umbenannt, in Garmin
  aber nicht, bleibt dein Name stehen, bis du sie in Garmin umbenennst. Beim allerersten
  Abgleich gewinnt Garmin, außer der Editor hat die Aktivität laut Protokoll selbst umbenannt.
- Geteilte Triathlons bekommen den neuen Namen vorne, die Endung bleibt:
  „Neuer Name – Rad“.
- Die Namen werden vor den Regeln gesetzt. Steht im neuen Namen ein Kürzel wie „M9“,
  setzt die Regel danach gleich die passende Ausrüstung.
- Jede Änderung steht im Protokoll (`data/aenderungen.log`, Konto „Name aus Garmin“).

## Garmin-Export importieren (inkl. Triathlon)

Für deinen kompletten Verlauf ist das der beste Weg. Hier fehlt nichts, auch keine
Multisport-Aktivitäten. Über die Garmin-Schnittstelle lehnt OpenAthlete Triathlons
und Duathlons nämlich ab.

1. In Garmin Connect den Datenexport anfordern (Konto → Datenverwaltung → Daten
   exportieren). Garmin schickt nach einiger Zeit einen Download-Link per E-Mail.
2. Im Editor unter **Garmin-Import → Garmin-Export importieren** bei „ZIP von deinem
   Rechner“ die ZIP **unverändert** auswählen und **Hochladen** klicken. Entpacken ist
   nicht nötig. Lass das Fenster offen, bis der Fortschrittsbalken fertig ist.
   Alternativ die ZIP selbst in den Ordner `data/import` legen. Auf Unraid gehört
   dieser Ordner aber root, über die Netzwerkfreigabe darfst du dort meist nichts ablegen.
3. Die hochgeladene Datei ist dann unter „Datei im Import-Ordner“ ausgewählt.
   **Prüfen** klicken. Der Editor zeigt, wie viele Aktivitäten im Export sind, aus
   welchem Zeitraum, wie viele davon Multisport sind und wie viele einen Namen aus
   Garmin haben.
4. **Import starten.**

- Jede Aktivität wird einzeln über den Datei-Import von OpenAthlete hochgeladen,
  wie beim Hochladen in der App. Das ist deutlich schneller als der Garmin-Import.
- **Namen** kommen aus der Aktivitätsliste im Export, zugeordnet über die Startzeit.
  Deine Kürzel wie „M9“ sind also dabei. Mit „Danach Regeln anwenden“ setzt der
  Editor am Ende Sportart und Ausrüstung nach deinen Regeln.
- **Multisport** wird geteilt: Aus „Ironman Zell“ werden „Ironman Zell – Schwimmen“,
  „– Wechsel 1“, „– Rad“, „– Wechsel 2“ und „– Laufen“. Jede Teil-Aktivität hat ihre
  eigenen Messwerte (GPS, Herzfrequenz, Leistung, Runden), und die Distanz beginnt
  jeweils bei 0. Die Wechselzonen landen in OpenAthlete als „Sonstiges“.
- **Schon vorhandene** Aktivitäten (z. B. vom Garmin-Import) lehnt OpenAthlete über
  die Startzeit ab. Sie zählen als „schon vorhanden“. Du kannst den Export also
  bedenkenlos über deinen Bestand laufen lassen.
- Abbrechen, Fortsetzen (auch nach einem Neustart) und „Fehlgeschlagene wiederholen“
  funktionieren wie beim Garmin-Import. Fehlgeschlagene stehen mit Grund in einer Liste.
- Für das Entpacken braucht der Editor vorübergehend so viel freien Platz im
  `data`-Ordner, wie die größte innere ZIP groß ist. Nach dem Import kannst du die
  Export-ZIP mit **Löschen** neben der Dateiauswahl entfernen.

### Ausrüstung aus dem Export

Der Export enthält auch deine Ausrüstung und bei welchen Aktivitäten du sie verwendet
hast. Nach **Prüfen** erscheint darunter die Karte **Ausrüstung aus dem Garmin-Export**.
Am besten nutzt du sie nach dem Import, damit die Aktivitäten schon in OpenAthlete sind.

1. **Ausrüstung prüfen.** Du siehst jedes Teil aus Garmin, bei wie vielen Aktivitäten in
   OpenAthlete es gefunden wurde, und was damit passieren soll:
   „Neu als Schuh“, „Neu als Rad“, „Vorhanden: …“ (ein Teil, das es in OpenAthlete schon
   gibt) oder „Nicht übernehmen“. Gleich benannte Teile sind schon zugeordnet.
   Tipp: Heißt dein Rad in OpenAthlete anders als in Garmin (z. B. „Velomobil M9“ und
   „Alpha M9“), wähle „Vorhanden: …“. So bleibt es ein Teil, und deine Regeln passen weiter.
2. Optionen: Standard-Ausrüstung übernehmen, Ausrüstung bei den Aktivitäten setzen,
   und ob eine schon gesetzte andere Ausrüstung ersetzt wird.
3. **Übernehmen.**

- OpenAthlete kennt nur **Schuh** und **Rad** und hat keinen Status „ausgemustert“.
  Ausgemusterte Teile bekommen deshalb „(ausgemustert)“ an den Namen. „Sonstiges“ und
  Ski aus Garmin werden standardmäßig nicht übernommen. Du kannst sie aber z. B. als
  Schuh anlegen, etwa ein Laufband.
- Die Sportarten eines neuen Teils kommen aus den Aktivitäten, bei denen du es in Garmin
  verwendet hast.
- **Standard:** Ein Standard gilt in OpenAthlete für alle Sportarten eines Teils, und
  OpenAthlete hängt ihn an neue Aktivitäten ohne Ausrüstung. Garmin-Standards für
  Unterarten wie Laufband oder Liegerad wären in OpenAthlete Standard für *alle* Läufe
  bzw. Fahrten. Sie sind deshalb nicht vorausgewählt. Einen Standard, den du in
  OpenAthlete schon gesetzt hast, ersetzt der Editor nie.
- Wechselzonen bekommen keine Ausrüstung. Jede Änderung steht im Protokoll.
- Ein zweiter Durchlauf legt nichts doppelt an. Er erkennt die Teile am Namen.

## Garmin-Verlauf importieren

Voraussetzung: In OpenAthlete ist die Garmin Personal API eingerichtet
(`GARMIN_PERSONAL_API_ENABLED=true`, Schlüssel unter Settings → Connectors
eingetragen, Aktivitäten-Import eingeschaltet). Der Reiter zeigt oben an, ob das passt.

1. Reiter **Garmin-Import** öffnen.
2. Zeitraum wählen, z. B. ab deiner ersten Garmin-Uhr bis heute.
3. **Import starten.**

Der Editor teilt den Zeitraum in Abschnitte von 28 Tagen und lässt OpenAthlete sie
nacheinander importieren. Dabei hält er die Grenzen von OpenAthlete ein: höchstens
3 Importe pro 15 Minuten und nur einer gleichzeitig. Daraus ergeben sich etwa
**20 Minuten pro Jahr** Garmin-Daten.

- Der Import läuft **im Container**. Du kannst das Browserfenster schließen und
  später wieder reinschauen.
- **Abbrechen** und **Fortsetzen** gehen jederzeit, es geht beim nächsten offenen
  Abschnitt weiter.
- Nach einem **Neustart des Containers** hält der Import an. Neu anmelden und
  „Fortsetzen“ klicken.
- Hat ein Abschnitt mehr als 1000 Aktivitäten (das Maximum von OpenAthlete pro
  Import), holt der Editor ihn automatisch in zwei Hälften nach.
- Schon vorhandene Aktivitäten überspringt OpenAthlete selbst. Ein doppelter
  Import schadet also nicht.
- Die Namen kommen aus Garmin Connect. Deine Kürzel wie „M9“ sind also dabei.
  Mit **„Danach Regeln anwenden“** (Standard) setzt der Editor am Ende Sportart und
  Ausrüstung nach deinen Regeln.
- Spätere Änderungen in Garmin Connect (z. B. ein neuer Name) übernimmt OpenAthlete
  bei einem erneuten Import **nicht**. Bereits importierte Aktivitäten bleiben, wie sie sind.

## Plan-Sync (OpenAthlete → Garmin)

Im Tab **Plan-Sync** überträgt das Tool geplante OpenAthlete-Einheiten als Garmin-Workouts und Rennen als Garmin-Kalender-Events – über den Garmin Gateway.

- **Übertragung**: *strukturiert* (Einlaufen, Wiederholungen, Intervalle, Auslaufen mit Pace-/Watt-/HF-/Trittfrequenz-Zielen) oder *als Text* (ein Block über die geplante Dauer, der Plan steht in der Beschreibung).
- **Vorlaufzeit**: wie viele Tage ab heute übertragen werden (Standard 14).
- **Rennen**: als Kalender-Events (Garmin nimmt Rennen erst ein Jahr im Voraus an).
- **Namenszusatz**: wird hinten an jeden Workout-/Event-Namen gehängt, Standard `OA` → z. B. „Pendeln morgens (Z2) [OA]“. Leer lassen = kein Zusatz.
- **Automatik**: prüft alle N Minuten (Standard 15) und macht einmal täglich (Standard 03:00) einen vollen Abgleich. Aktiv nur mit Haken bei *Plan-Sync aktiv*.
- **Vorschau** zeigt alle Aktionen, ohne etwas zu senden; **Jetzt synchronisieren** führt sie sofort aus.
- In Garmin wird nur geändert oder entfernt, was dieses Tool selbst angelegt hat, und nur, wenn es aus dem Plan oder dem Zeitfenster fällt.
- Der Refresh-Token für die OpenAthlete-Anmeldung wird beim Anmelden in `/data/plan-sync-auth.json` gespeichert (Rechte 600); das Passwort wird nie gespeichert. Läuft die Anmeldung ab (30 Tage ohne Nutzung), einfach im Tool neu anmelden.
- **Angemeldet bleiben:** Die Browser-Sitzung liegt in `/data/session.json` (nur der SHA-256-Hash des Cookies, Rechte 600) und ist 90 Tage gültig – Container-Neustarts und Updates melden dich also nicht mehr aus. Die gespeicherte Anmeldung wird automatisch erneuert, solange der Container läuft.
## Gut zu wissen

- **Erst ausprobieren:** Teste die erste Änderung an ein, zwei Aktivitäten und
  schau sie dir in OpenAthlete an, bevor du hunderte änderst.
- **Ausrüstung anlegen:** Räder legst du in OpenAthlete selbst an (Ausrüstung).
  Danach im Editor *Aktivitäten laden* klicken, dann erscheinen sie in der Auswahl.
- **Namen** dürfen höchstens 100 Zeichen lang sein (Vorgabe von OpenAthlete).
- **Rückgängig** gilt für den letzten Lauf und wird im Browser gespeichert.
  Aus einem anderen Browser geht es nicht.
- **Angemeldet bleiben:** Nach dem ersten Anmelden musst du dich nicht noch einmal anmelden – auch nicht nach einem Neustart oder Update des Containers. Abmelden im Tool beendet nur die Browser-Sitzung; die gespeicherte Anmeldung für den Plan-Sync bleibt bestehen, bis die Anmeldung in OpenAthlete abläuft (dann einmal neu anmelden).
- **Updates:** Mit kopierten Dateien nutzt der Editor das offizielle Node.js-Image.
  Neue Editor-Versionen kopierst du dann selbst. Mit dem fertigen Image von GitHub
  kommen sie beim „Update Stack“ automatisch. Baut OpenAthlete seine Schnittstelle bei einem
  großen Update um, kann der Editor eine Anpassung brauchen. Die App selbst ist
  davon nicht betroffen.
- **Sicherheit:** Der Editor ist nur im Heimnetz über den Port erreichbar und
  braucht deine OpenAthlete-Anmeldung. Gib den Port nicht nach außen frei.

