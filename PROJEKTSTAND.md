# VAM09 · Projektstand und Übergabe

Stand 13.12.2026. Für neue Chats zuerst diese Datei lesen. Danach nur die verlinkten Dateien und betroffenen Code-Stellen öffnen. Bestätigte Entscheidungen und offene Aufgaben hier kurz aktualisieren. Vor Änderungen an App, Betrieb oder offenen Audit-Punkten Jans konkrete Freigabe einholen.

## Betrieb und Code

- Repository `borschti87-create/vam09`. Nodion deployt `codex/webseite-kuh-relaunch` automatisch. Die Website-Änderungen werden in [PR #1](https://github.com/borschti87-create/vam09/pull/1) gesammelt. Diese Übergabe liegt auf `docs/projektstand`, getrennt vom Deploy-Branch.
- Live [VAM09](https://vam09.euc.nodionapp.net/) · [KuH-Kalender](https://vam09.euc.nodionapp.net/buchung.html) · [Admin](https://vam09.euc.nodionapp.net/admin.html). Die Vereinsdomain und die Stilllegung des früheren Render-Dienstes bei Bedarf separat abgleichen.
- Node.js 24, Express, PostgreSQL bei Nodion, PGlite lokal. Einstieg in `server.js`, Einrichtung in `README.md`, Tests mit `npm test`. Mail über Resend, Zahlung per PayPal.Me oder nach Absprache vor Ort. Der Vorstand gleicht Zahlungen im Dashboard ab.
- Gestaltung: Lachs für VAM09, Senfgelb für KuH. Handyansicht kompakt halten. Vereinsvideo lokal, stumm, automatisch und in Schleife. Logo, Raumfotos und KlangRaum-Flyer gehören zur Seite. Die Flyer-Vorschau öffnet die vollständige PDF. Im Admin-Dashboard sind Jahresübersicht sowie Zahlung und E-Mail standardmäßig zugeklappt.

## Bestätigte Abläufe

- Gäste fragen im KuH-Kalender an. Die Zusage des Vorstands per E-Mail macht die Buchung verbindlich. Der Gast muss danach nicht erneut bestätigen. Bis zur Entscheidung bleibt die Zeit vorgemerkt. Der Vorstand kann im Dashboard entscheiden und Absagen oder Stornos begründen.
- Gäste zahlen 5 € für die erste Stunde und 3 € je weitere Stunde. Vereinsmitglieder nutzen die Räume kostenlos und vereinbaren ihren Termin mit dem KuH-Team. Kostenlose Stornierung per E-Mail bis 24 Stunden vor Beginn. Buchungsbestätigungen enthalten einen PDF-Beleg, gesetzlicher Widerruf hat ein separates Formular.
- Der Kalender entfernt Kontaktdaten einen Kalendermonat nach dem Termin. Der Verein löscht erledigte Buchungsmails im Postfach und bewahrt erforderliche Abrechnungsunterlagen separat auf. Impressum führt VR 1926.
- Die Tageserinnerung für offene Anfragen ist seit `7d754dd` auf Nodion ausgerollt. Versand frühestens alle 24 Stunden an die hinterlegte Vereinsadresse, mit Anzahl und Link zum Dashboard. Der Schalter `BOOKING_REMINDERS_ENABLED` wurde im Nodion-Dashboard angelegt. Übernahme durch den anschließenden Deploy und erster Versand sind hier noch nicht bestätigt.

## Offen

- Follow-up zum Sicherheits-Audit vom 13.12.2026. Die 15 Punkte der Reihe nach einzeln mit Jan besprechen und erst nach Freigabe bearbeiten. AUD-01 erhielt als beschlossene Maßnahme die Tageserinnerung. AUD-02 erhielt als beschlossene Maßnahme Versandlimits und eine Warteschlange für automatische E-Mails. Commit `26e82f8` ist auf Nodion ausgerollt. AUD-03 erhielt als beschlossene Maßnahme Limits für öffentliche Kalenderabfragen. Commit `94684e7` liegt auf dem Nodion-Deploy-Branch. AUD-04 erhielt neue Sitzungsregeln bei weiterhin gemeinsamem Login. Vier Stunden ohne Zugriff auf die Verwaltung, maximal acht Stunden ab Anmeldung und sofortige Abmeldung pro Sitzung. Commit `4b93b70` ist auf Nodion ausgerollt. AUD-05 ist bis zur gemeinsamen Prüfung in Nodion zurückgestellt. Die SQL-Migration und lesende Bestandsprüfung für AUD-06 sind in `e57d93e` vorbereitet. Anwendung erst nach Prüfung bei Nodion und Freigabe. AUD-07 erhielt ein minimiertes Anwendungsprotokoll für Anmeldefehler und Buchungsaktionen. Es ist mit Commit `2b97b22` auf Nodion ausgerollt. AUD-08 erhielt seitenweise Admin-Listen mit Gesamtzahl. Commit `63b9925` ist auf Nodion ausgerollt. AUD-09 erhielt eine dauerhafte Warteschlange und eine Versandanzeige für Mails zu Buchungsentscheidungen und Zahlungen. Commit `6679b4e` ist auf Nodion ausgerollt. AUD-10 erhielt eine Markierung nach sieben Tagen und eine tägliche Sammelerinnerung für überfällige Widerrufe. Commit `b12c7bf` ist auf Nodion ausgerollt. Mit AUD-11 weitermachen, sobald Jan danach fragt. Der ausführliche Bericht `SECURITY_AUDIT.md` wurde lokal gehalten.
- Nodion zeigte Hinweise zu `tar`, `glob` und `minimatch`. Diese drei Pakete fehlen im App-Lockfile und werden von npm selbst mitgeliefert. Falls die Meldungen bleiben, Stand des Nodion-Images mit dem Anbieter klären.
- Online-Mitgliedsantrag ist ein Vorschlag an den Vorstand. Satzung § 5.6 verlangt einen schriftlichen Antrag und die Aufnahmeentscheidung des Vorstands. § 5.2 verlangt bei Minderjährigen schriftliche Zustimmung der gesetzlichen Vertretung. Digitales SEPA separat mit der Bank klären. Der bestehende PDF-Antrag ist der aktuelle Weg.

Keine Passwörter, Tokens, Zugriffsdaten oder ausführlichen Sicherheitsbefunde in diese öffentliche Datei aufnehmen.
