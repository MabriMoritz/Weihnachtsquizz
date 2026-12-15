# 🎉 Beamer-Quiz – Live-Voting für Veranstaltungen

Eine Web-App für Live-Votings bei Events (50–150 Gäste): Auf dem Beamer läuft die
Präsentationsansicht, Gäste stimmen mit dem Handy ab, Ergebnisse erscheinen live als
animiertes Diagramm. Am Ende wird der Sieger mit Podium und Konfetti gekürt.

**Bewusst minimal:** ein Node.js-Server, kein Build-Schritt, keine Datenbank –
der komplette Spielzustand lebt im RAM (ein Event pro Serverlauf).

## Die drei Ansichten

| URL | Wer | Was |
|---|---|---|
| `/` | Gäste (Handy) | Name eingeben, abstimmen, eigenes Ergebnis sehen |
| `/beamer` | Beamer/Leinwand | QR-Code, Fragen, Live-Diagramme, Leaderboard, Podium |
| `/admin` | Moderator (Handy) | Quiz steuern: Frage starten/schließen, Zwischenstand, Sieger küren |

## Lokal starten

```bash
npm install
node server.js
```

Dann öffnen:
- Gäste: http://localhost:3000/
- Beamer: http://localhost:3000/beamer
- Admin: http://localhost:3000/admin (Passwort: `quiz2026`, sofern `ADMIN_PASSWORD` nicht gesetzt)

## Fragen anpassen

Alle Fragen stehen in [`questions.json`](questions.json) und werden beim Serverstart geladen.
Zwei Fragetypen:

```json
[
  {
    "type": "choice",
    "question": "Wer hat 2026 die WM gewonnen?",
    "answers": ["Deutschland", "Brasilien", "Frankreich", "Argentinien"],
    "correct": 2
  },
  {
    "type": "estimate",
    "question": "Wie viele Liter Bier wurden ausgeschenkt?",
    "unit": "Liter",
    "correct": 6500000
  }
]
```

- **choice**: 3 oder 4 Antworten, `correct` ist der Index (0-basiert) der richtigen Antwort.
- **estimate**: Schätzfrage, Gäste tippen eine Zahl, `unit` wird im Eingabefeld angezeigt.

**Punkte:** choice → richtig = 100, falsch = 0. estimate → rangbasiert: bester Tipp 100 Punkte,
linear absteigend bis 10 für den schlechtesten; gleiche Abweichung = gleiche Punkte;
nicht abgestimmt = 0.

## Deployment auf Render.com (Free Tier)

1. Repo auf GitHub pushen.
2. Auf [render.com](https://render.com): **New → Web Service** → Repo verbinden.
3. Einstellungen:
   - **Build Command:** `npm install`
   - **Start Command:** `node server.js`
   - **Environment Variable:** `ADMIN_PASSWORD` auf ein eigenes Passwort setzen!
4. Der Server nutzt automatisch den Port aus `process.env.PORT`.

⚠️ **Free-Tier-Hinweise:**
- Der Dienst **schläft nach ~15 Minuten Inaktivität ein**. Am Eventtag ca. 10 Minuten
  vor Beginn einmal die URL aufrufen, damit er aufwacht.
- Der Spielzustand liegt **im RAM** – bei einem Server-Neustart oder Re-Deploy sind alle
  Punkte weg. **Während des Events nicht deployen!**

## Ablauf am Abend

1. **Beamer**: `https://<deine-app>.onrender.com/beamer` im Vollbild (F11) öffnen.
2. **Moderator-Handy**: `/admin` öffnen, Admin-Passwort eingeben.
3. **Gäste** scannen den QR-Code auf der Leinwand (Mobilfunk reicht, kein WLAN nötig),
   geben ihren Namen ein – die Teilnehmerzahl auf dem Beamer zählt live hoch.
4. Moderator steuert alles über **einen** Haupt-Button:
   *Frage starten → Frage schließen & auflösen → Zwischenstand zeigen → Nächste Frage → … → Sieger küren* 🏆
5. Vor dem Event kann mit **„Alles zurücksetzen"** ein Testlauf gelöscht werden.

## Robustheit

- **Reconnect-sicher:** Die Spieler-ID liegt im `localStorage` – Seiten-Reload oder
  Funkloch kostet keine Punkte, ein schon abgegebener Vote bleibt erhalten.
- Die richtige Antwort wird während einer offenen Frage **nie** an Gäste/Beamer gesendet
  (erst bei der Auflösung); der Admin sieht sie nur nach Passwort-Prüfung.
- Doppel-Votes und Votes außerhalb der Fragephase werden serverseitig ignoriert.
- Gäste, die mitten in einer offenen Frage dazukommen, dürfen sofort mitstimmen.
